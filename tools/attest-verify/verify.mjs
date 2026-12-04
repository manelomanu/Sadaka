// Sadaka — Android key attestation verifier (prototype).
// No dependencies: only node:crypto. Anyone can run it (donor, auditor).
//
// Given the certificate chain a phone's chip issues when creating a key,
// it checks WITHOUT trusting any server:
//   1. that the chain is properly signed and ends in a Google attestation root;
//   2. that no certificate is on the revocation list (if one is passed in);
//   3. what the chip says: security level, verified boot, locked bootloader,
//      which app (package + signature) created the key, and the bound challenge (nonce).
// Then it applies Sadaka's policy to that data.

import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const KEY_DESCRIPTION_OID = Buffer.from([0x2b, 0x06, 0x01, 0x04, 0x01, 0xd6, 0x79, 0x02, 0x01, 0x11]); // 1.3.6.1.4.1.11129.2.1.17
const SECURITY_LEVEL = ['SOFTWARE', 'TRUSTED_ENVIRONMENT', 'STRONG_BOX'];
const BOOT_STATE = ['VERIFIED', 'SELF_SIGNED', 'UNVERIFIED', 'FAILED'];

// AuthorizationList tags we care about (KeyMint).
const TAG = {
  purpose: 1, algorithm: 2, keySize: 3, digest: 5, ecCurve: 10,
  noAuthRequired: 503, userAuthType: 504, authTimeout: 505,
  trustedUserPresenceRequired: 507, trustedConfirmationRequired: 508,
  origin: 702, rootOfTrust: 704, osVersion: 705, osPatchLevel: 706,
  attestationApplicationId: 709, vendorPatchLevel: 718, bootPatchLevel: 719,
};

// ---------- minimal DER ----------
function tlv(buf, off) {
  if (off >= buf.length) throw new Error('DER: out of range');
  const first = buf[off];
  const cls = first >> 6, constructed = !!(first & 0x20);
  let tag = first & 0x1f, p = off + 1;
  if (tag === 0x1f) {
    tag = 0;
    let b;
    do {
      if (p >= buf.length) throw new Error('DER: truncated tag');
      b = buf[p++];
      tag = tag * 128 + (b & 0x7f);
      if (tag > 0xffffffff) throw new Error('DER: tag too large');
    } while (b & 0x80);
  }
  if (p >= buf.length) throw new Error('DER: truncated length');
  let len = buf[p++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error('DER: length form not handled');
    len = 0;
    for (let i = 0; i < n; i++) {
      if (p >= buf.length) throw new Error('DER: truncated length');
      len = len * 256 + buf[p++];
    }
  }
  const start = p, end = p + len;
  if (end > buf.length) throw new Error('DER: truncated content');
  return { cls, constructed, tag, start, end, value: buf.subarray(start, end) };
}
function children(buf) {
  const out = [];
  let off = 0;
  while (off < buf.length) { const t = tlv(buf, off); out.push(t); off = t.end; }
  return out;
}
function intOf(t) {
  if (t.value.length === 0) throw new Error('DER: empty integer');
  let v = 0n;
  for (const b of t.value) v = (v << 8n) | BigInt(b);
  if (t.value[0] & 0x80) v -= 1n << BigInt(8 * t.value.length);
  return v;
}
const small = (t) => Number(intOf(t));

// ---------- attestation extension ----------
function findKeyDescription(certDer) {
  const cert = tlv(certDer, 0);
  const tbs = children(cert.value)[0];
  const ext3 = children(tbs.value).find((c) => c.cls === 2 && c.tag === 3);
  if (!ext3) return null;
  const extSeq = tlv(ext3.value, 0);
  for (const e of children(extSeq.value)) {
    const parts = children(e.value);
    if (parts[0].value.equals(KEY_DESCRIPTION_OID)) return parts[parts.length - 1].value; // OCTET STRING
  }
  return null;
}

function parseAuthList(seq) {
  const out = {};
  let last = -1;
  for (const f of children(seq.value)) {
    if (f.cls !== 2) throw new Error('AuthorizationList: field without a context tag');
    if (f.tag <= last) throw new Error('AuthorizationList: tags out of order');
    last = f.tag;
    const inner = tlv(f.value, 0);
    switch (f.tag) {
      case TAG.purpose: out.purposes = children(inner.value).map(small); break;
      case TAG.algorithm: out.algorithm = small(inner); break;
      case TAG.keySize: out.keySize = small(inner); break;
      case TAG.ecCurve: out.ecCurve = small(inner); break;
      case TAG.noAuthRequired: out.noAuthRequired = true; break;
      case TAG.userAuthType: out.userAuthType = small(inner); break;
      case TAG.authTimeout: out.authTimeout = small(inner); break;
      case TAG.trustedUserPresenceRequired: out.trustedUserPresenceRequired = true; break;
      case TAG.trustedConfirmationRequired: out.trustedConfirmationRequired = true; break;
      case TAG.origin: out.origin = small(inner); break;
      case TAG.osVersion: out.osVersion = small(inner); break;
      case TAG.osPatchLevel: out.osPatchLevel = small(inner); break;
      case TAG.vendorPatchLevel: out.vendorPatchLevel = small(inner); break;
      case TAG.bootPatchLevel: out.bootPatchLevel = small(inner); break;
      case TAG.rootOfTrust: {
        const r = children(inner.value);
        if (r.length < 3) throw new Error('RootOfTrust incomplete');
        if (r[1].tag !== 1 || r[1].value.length !== 1 || (r[1].value[0] !== 0x00 && r[1].value[0] !== 0xff)) throw new Error('RootOfTrust: malformed deviceLocked');
        const state = small(r[2]);
        if (!(state in BOOT_STATE)) throw new Error('RootOfTrust: unknown boot state');
        out.rootOfTrust = {
          verifiedBootKey: Buffer.from(r[0].value).toString('base64'),
          deviceLocked: r[1].value[0] !== 0,
          verifiedBootState: BOOT_STATE[state],
          verifiedBootHash: r[3] ? Buffer.from(r[3].value).toString('base64') : null,
        };
        break;
      }
      case TAG.attestationApplicationId: {
        const app = tlv(inner.value, 0); // the OCTET STRING contains a SEQUENCE
        const [pkgSet, sigSet] = children(app.value);
        out.attestationApplicationId = {
          packages: children(pkgSet.value).map((p) => {
            const [name, version] = children(p.value);
            return { name: Buffer.from(name.value).toString('utf8'), version: intOf(version).toString() };
          }),
          signatures: sigSet ? children(sigSet.value).map((s) => Buffer.from(s.value).toString('base64')) : [],
        };
        break;
      }
      default: break; // fields we do not use
    }
  }
  return out;
}

export function parseKeyDescription(der) {
  const seq = tlv(der, 0);
  const f = children(seq.value);
  if (f.length < 8) throw new Error('KeyDescription incomplete');
  const lvl = (t) => { const v = small(t); if (!(v in SECURITY_LEVEL)) throw new Error('unknown security level'); return SECURITY_LEVEL[v]; };
  return {
    attestationVersion: small(f[0]),
    attestationSecurityLevel: lvl(f[1]),
    keyMintVersion: small(f[2]),
    keyMintSecurityLevel: lvl(f[3]),
    attestationChallenge: Buffer.from(f[4].value).toString('base64'),
    softwareEnforced: parseAuthList(f[6]),
    hardwareEnforced: parseAuthList(f[7]),
  };
}

// ---------- chain ----------
export function splitPem(text) {
  return (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).map((p) => new X509Certificate(p));
}
const spki = (c) => c.publicKey.export({ type: 'spki', format: 'der' });

/**
 * @param {X509Certificate[]} chain  leaf first, root last
 * @param {object} opts
 *   roots: string[] PEM of Google's roots
 *   revoked: object {entries:{serialHex:{status}}} (Google's list) or null
 *   at: Date to check validity (default, now); null = do not check
 */
export function verifyChain(chain, { roots, revoked = null, at = new Date() } = {}) {
  const problems = [];
  if (chain.length < 2) return { ok: false, problems: ['chain too short'] };
  const rootKeys = roots.map((p) => spki(new X509Certificate(p)));

  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    const issuer = i + 1 < chain.length ? chain[i + 1] : c; // the root signs itself
    let sigOk = false;
    try { sigOk = c.verify(issuer.publicKey); } catch (e) { problems.push(`cert ${i}: unsupported signature algorithm (${e.message})`); continue; }
    if (!sigOk) problems.push(`cert ${i}: invalid signature`);
    // Note: there are real phones (e.g. Sony) whose intermediate lacks the CA flag, so it is not
    // required. Chain extension is blocked further down: the extension may only be in the leaf.
    if (at) {
      if (at < new Date(c.validFrom) || at > new Date(c.validTo)) problems.push(`cert ${i}: outside its validity period at ${at.toISOString()}`);
    }
    if (revoked) {
      const serial = c.serialNumber.toLowerCase().replace(/^0+(?=.)/, '');
      const hit = revoked.entries?.[serial];
      if (hit) problems.push(`cert ${i}: REVOKED (${hit.status}${hit.reason ? ', ' + hit.reason : ''})`);
    }
  }
  const last = chain[chain.length - 1];
  if (!rootKeys.some((k) => k.equals(spki(last)))) problems.push('the root is not a Google attestation root');

  // The extension is only trustworthy in the key's certificate (the leaf). If it appears
  // in another certificate of the chain, someone has extended the chain with an attested key.
  for (let i = 1; i < chain.length; i++) {
    if (findKeyDescription(chain[i].raw)) problems.push(`cert ${i}: carries the attestation extension and is not the leaf`);
  }
  return { ok: problems.length === 0, problems };
}

// ---------- Sadaka's policy ----------
const AUTH_FINGERPRINT = 2; // HardwareAuthenticatorType.FINGERPRINT (biometric)

export function checkPolicy(kd, policy) {
  const problems = [];
  const hw = kd.hardwareEnforced, sw = kd.softwareEnforced;
  const strong = (l) => l === 'TRUSTED_ENVIRONMENT' || l === 'STRONG_BOX';
  if (!strong(kd.attestationSecurityLevel)) problems.push('the attestation was not made by secure hardware');
  if (!strong(kd.keyMintSecurityLevel)) problems.push('the key does not live in secure hardware');
  const rot = hw.rootOfTrust;
  if (!rot) problems.push('no boot data signed by the hardware');
  else {
    // VERIFIED = factory system. SELF_SIGNED = alternative system signed with another key
    // (e.g. GrapheneOS): it only counts if that key is on the list of accepted systems.
    const okSelfSigned = rot.verifiedBootState === 'SELF_SIGNED' && (policy.allowedBootKeysB64 || []).includes(rot.verifiedBootKey);
    if (rot.verifiedBootState !== 'VERIFIED' && !okSelfSigned) problems.push(`boot not verified (${rot.verifiedBootState}${rot.verifiedBootState === 'SELF_SIGNED' ? ', boot key not accepted: ' + rot.verifiedBootKey : ''})`);
    if (!rot.deviceLocked) problems.push('bootloader unlocked');
  }
  if (hw.origin !== 0) problems.push('the key was not generated inside the hardware');
  if (policy.challengeB64 && kd.attestationChallenge !== policy.challengeB64) problems.push('the challenge (nonce) does not match');
  const app = sw.attestationApplicationId || hw.attestationApplicationId;
  if (!app) problems.push('there is no record of which app created the key');
  else {
    if (policy.packageName && !(app.packages.length === 1 && app.packages[0].name === policy.packageName)) problems.push(`unexpected app: ${app.packages.map((p) => p.name).join(', ')}`);
    // Package names are not reserved on Android: anyone can build an app with ours. What
    // identifies the app is the digest of its signing certificate. Exactly one signer, and
    // it must be one of the accepted digests.
    const digests = [...(policy.signatureDigestsB64 || []), ...(policy.signatureDigestB64 ? [policy.signatureDigestB64] : [])];
    if (digests.length && !(app.signatures.length === 1 && digests.includes(app.signatures[0]))) problems.push('the app signature is not the Sadaka one');
    if (policy.minAppVersion != null) {
      let v = null;
      try { v = app.packages.length === 1 ? BigInt(app.packages[0].version) : null; } catch { v = null; }
      if (v === null || v < BigInt(policy.minAppVersion)) problems.push(`app version too old (${app.packages.map((p) => p.version).join(', ')})`);
    }
  }
  if (policy.requireBiometric) {
    if (hw.noAuthRequired) problems.push('the key can be used without authentication');
    else if (!((hw.userAuthType ?? 0) & AUTH_FINGERPRINT)) problems.push('the key does not require biometrics');
    // biometricOnly: no PIN/password fallback (userAuthType must be exactly "biometric").
    else if (policy.biometricOnly && hw.userAuthType !== AUTH_FINGERPRINT) problems.push('the key also accepts PIN/password, not only biometrics');
    if (policy.requireAuthPerUse && (hw.authTimeout ?? 0) > 0) problems.push('the key does not require biometrics on every use');
  }
  if (policy.minOsPatchLevel && (hw.osPatchLevel ?? 0) < policy.minOsPatchLevel) problems.push(`old security patch (${hw.osPatchLevel})`);
  return { ok: problems.length === 0, problems };
}

/** Full verification: chain + what the chip says + policy. */
export function verifyAttestation(pemText, { roots, revoked, at, policy = {} }) {
  const chain = splitPem(pemText);
  const chainRes = verifyChain(chain, { roots, revoked, at });
  let kd = null, parseError = null, policyRes = { ok: false, problems: [] };
  try {
    const ext = chain.length ? findKeyDescription(chain[0].raw) : null;
    if (!ext) throw new Error('the leaf does not carry the attestation extension');
    kd = parseKeyDescription(ext);
    policyRes = checkPolicy(kd, policy);
  } catch (e) { parseError = e.message; }
  const problems = [...chainRes.problems, ...(parseError ? [`unreadable extension: ${parseError}`] : policyRes.problems)];
  return {
    ok: problems.length === 0,
    problems,
    keyFingerprint: chain.length ? createHash('sha256').update(spki(chain[0])).digest('hex') : null,
    keyDescription: kd,
  };
}

// ---------- CLI ----------
if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || true]; }));
  if (!args.chain || !args.roots) {
    console.error('usage: node verify.mjs --chain=chain.pem --roots=roots.json [--revoked=status.json] [--package=...] [--signature=base64] [--challenge=base64] [--biometric] [--boot-keys=base64,base64] [--no-dates]');
    process.exit(2);
  }
  const res = verifyAttestation(readFileSync(args.chain, 'utf8'), {
    roots: JSON.parse(readFileSync(args.roots, 'utf8')),
    revoked: args.revoked ? JSON.parse(readFileSync(args.revoked, 'utf8')) : null,
    at: args['no-dates'] ? null : new Date(),
    policy: { packageName: args.package, signatureDigestB64: args.signature, challengeB64: args.challenge, requireBiometric: !!args.biometric, allowedBootKeysB64: args['boot-keys'] ? String(args['boot-keys']).split(',') : [] },
  });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
