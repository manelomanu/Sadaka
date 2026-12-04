// Sadaka — verificador de atestación de clave de Android (prototipo).
// Sin dependencias: solo node:crypto. Lo puede ejecutar cualquiera (donante, auditor).
//
// Dada la cadena de certificados que emite el chip de un móvil al crear una clave,
// comprueba SIN confiar en ningún servidor:
//   1. que la cadena está bien firmada y termina en una raíz de atestación de Google;
//   2. que ningún certificado está en la lista de revocación (si se le pasa);
//   3. qué dice el chip: nivel de seguridad, arranque verificado, bootloader bloqueado,
//      qué app (paquete + firma) creó la clave, y el reto (nonce) ligado.
// Luego aplica la política de Sadaka sobre esos datos.

import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const KEY_DESCRIPTION_OID = Buffer.from([0x2b, 0x06, 0x01, 0x04, 0x01, 0xd6, 0x79, 0x02, 0x01, 0x11]); // 1.3.6.1.4.1.11129.2.1.17
const SECURITY_LEVEL = ['SOFTWARE', 'TRUSTED_ENVIRONMENT', 'STRONG_BOX'];
const BOOT_STATE = ['VERIFIED', 'SELF_SIGNED', 'UNVERIFIED', 'FAILED'];

// Etiquetas de AuthorizationList que nos importan (KeyMint).
const TAG = {
  purpose: 1, algorithm: 2, keySize: 3, digest: 5, ecCurve: 10,
  noAuthRequired: 503, userAuthType: 504, authTimeout: 505,
  trustedUserPresenceRequired: 507, trustedConfirmationRequired: 508,
  origin: 702, rootOfTrust: 704, osVersion: 705, osPatchLevel: 706,
  attestationApplicationId: 709, vendorPatchLevel: 718, bootPatchLevel: 719,
};

// ---------- DER mínimo ----------
function tlv(buf, off) {
  if (off >= buf.length) throw new Error('DER: fuera de rango');
  const first = buf[off];
  const cls = first >> 6, constructed = !!(first & 0x20);
  let tag = first & 0x1f, p = off + 1;
  if (tag === 0x1f) {
    tag = 0;
    let b;
    do {
      if (p >= buf.length) throw new Error('DER: etiqueta truncada');
      b = buf[p++];
      tag = tag * 128 + (b & 0x7f);
      if (tag > 0xffffffff) throw new Error('DER: etiqueta demasiado grande');
    } while (b & 0x80);
  }
  if (p >= buf.length) throw new Error('DER: longitud truncada');
  let len = buf[p++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error('DER: longitud no soportada');
    len = 0;
    for (let i = 0; i < n; i++) {
      if (p >= buf.length) throw new Error('DER: longitud truncada');
      len = len * 256 + buf[p++];
    }
  }
  const start = p, end = p + len;
  if (end > buf.length) throw new Error('DER: contenido truncado');
  return { cls, constructed, tag, start, end, value: buf.subarray(start, end) };
}
function children(buf) {
  const out = [];
  let off = 0;
  while (off < buf.length) { const t = tlv(buf, off); out.push(t); off = t.end; }
  return out;
}
function intOf(t) {
  if (t.value.length === 0) throw new Error('DER: entero vacío');
  let v = 0n;
  for (const b of t.value) v = (v << 8n) | BigInt(b);
  if (t.value[0] & 0x80) v -= 1n << BigInt(8 * t.value.length);
  return v;
}
const small = (t) => Number(intOf(t));

// ---------- extensión de atestación ----------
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
    if (f.cls !== 2) throw new Error('AuthorizationList: campo sin etiqueta de contexto');
    if (f.tag <= last) throw new Error('AuthorizationList: etiquetas fuera de orden');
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
        if (r.length < 3) throw new Error('RootOfTrust incompleto');
        if (r[1].tag !== 1 || r[1].value.length !== 1 || (r[1].value[0] !== 0x00 && r[1].value[0] !== 0xff)) throw new Error('RootOfTrust: deviceLocked mal formado');
        const state = small(r[2]);
        if (!(state in BOOT_STATE)) throw new Error('RootOfTrust: estado de arranque desconocido');
        out.rootOfTrust = {
          verifiedBootKey: Buffer.from(r[0].value).toString('base64'),
          deviceLocked: r[1].value[0] !== 0,
          verifiedBootState: BOOT_STATE[state],
          verifiedBootHash: r[3] ? Buffer.from(r[3].value).toString('base64') : null,
        };
        break;
      }
      case TAG.attestationApplicationId: {
        const app = tlv(inner.value, 0); // el OCTET STRING contiene un SEQUENCE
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
      default: break; // campos que no usamos
    }
  }
  return out;
}

export function parseKeyDescription(der) {
  const seq = tlv(der, 0);
  const f = children(seq.value);
  if (f.length < 8) throw new Error('KeyDescription incompleto');
  const lvl = (t) => { const v = small(t); if (!(v in SECURITY_LEVEL)) throw new Error('nivel de seguridad desconocido'); return SECURITY_LEVEL[v]; };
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

// ---------- cadena ----------
export function splitPem(text) {
  return (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).map((p) => new X509Certificate(p));
}
const spki = (c) => c.publicKey.export({ type: 'spki', format: 'der' });

/**
 * @param {X509Certificate[]} chain  hoja primero, raíz al final
 * @param {object} opts
 *   roots: string[] PEM de las raíces de Google
 *   revoked: objeto {entries:{serieHex:{status}}} (lista de Google) o null
 *   at: Date para comprobar vigencia (por defecto, ahora); null = no comprobar
 */
export function verifyChain(chain, { roots, revoked = null, at = new Date() } = {}) {
  const problems = [];
  if (chain.length < 2) return { ok: false, problems: ['cadena demasiado corta'] };
  const rootKeys = roots.map((p) => spki(new X509Certificate(p)));

  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    const issuer = i + 1 < chain.length ? chain[i + 1] : c; // la raíz se firma a sí misma
    let sigOk = false;
    try { sigOk = c.verify(issuer.publicKey); } catch (e) { problems.push(`cert ${i}: algoritmo de firma no soportado (${e.message})`); continue; }
    if (!sigOk) problems.push(`cert ${i}: firma inválida`);
    // Nota: hay móviles reales (p. ej. Sony) cuyo intermedio no lleva la marca de CA, así que no se
    // exige. El alargamiento de cadena se bloquea más abajo: la extensión solo puede ir en la hoja.
    if (at) {
      if (at < new Date(c.validFrom) || at > new Date(c.validTo)) problems.push(`cert ${i}: fuera de vigencia en ${at.toISOString()}`);
    }
    if (revoked) {
      const serial = c.serialNumber.toLowerCase().replace(/^0+(?=.)/, '');
      const hit = revoked.entries?.[serial];
      if (hit) problems.push(`cert ${i}: REVOCADO (${hit.status}${hit.reason ? ', ' + hit.reason : ''})`);
    }
  }
  const last = chain[chain.length - 1];
  if (!rootKeys.some((k) => k.equals(spki(last)))) problems.push('la raíz no es una raíz de atestación de Google');

  // La extensión solo es de fiar en el certificado de la clave (la hoja). Si aparece
  // en otro certificado de la cadena, alguien ha alargado la cadena con una clave atestada.
  for (let i = 1; i < chain.length; i++) {
    if (findKeyDescription(chain[i].raw)) problems.push(`cert ${i}: lleva extensión de atestación y no es la hoja`);
  }
  return { ok: problems.length === 0, problems };
}

// ---------- política de Sadaka ----------
const AUTH_FINGERPRINT = 2; // HardwareAuthenticatorType.FINGERPRINT (biométrico)

export function checkPolicy(kd, policy) {
  const problems = [];
  const hw = kd.hardwareEnforced, sw = kd.softwareEnforced;
  const strong = (l) => l === 'TRUSTED_ENVIRONMENT' || l === 'STRONG_BOX';
  if (!strong(kd.attestationSecurityLevel)) problems.push('la atestación no la hizo hardware seguro');
  if (!strong(kd.keyMintSecurityLevel)) problems.push('la clave no vive en hardware seguro');
  const rot = hw.rootOfTrust;
  if (!rot) problems.push('sin datos de arranque firmados por el hardware');
  else {
    // VERIFIED = sistema de fábrica. SELF_SIGNED = sistema alternativo firmado con otra clave
    // (p. ej. GrapheneOS): solo vale si esa clave está en la lista de sistemas admitidos.
    const okSelfSigned = rot.verifiedBootState === 'SELF_SIGNED' && (policy.allowedBootKeysB64 || []).includes(rot.verifiedBootKey);
    if (rot.verifiedBootState !== 'VERIFIED' && !okSelfSigned) problems.push(`arranque no verificado (${rot.verifiedBootState}${rot.verifiedBootState === 'SELF_SIGNED' ? ', clave de arranque no admitida: ' + rot.verifiedBootKey : ''})`);
    if (!rot.deviceLocked) problems.push('bootloader desbloqueado');
  }
  if (hw.origin !== 0) problems.push('la clave no se generó dentro del hardware');
  if (policy.challengeB64 && kd.attestationChallenge !== policy.challengeB64) problems.push('el reto (nonce) no coincide');
  const app = sw.attestationApplicationId || hw.attestationApplicationId;
  if (!app) problems.push('no consta qué app creó la clave');
  else {
    if (policy.packageName && !(app.packages.length === 1 && app.packages[0].name === policy.packageName)) problems.push(`app inesperada: ${app.packages.map((p) => p.name).join(', ')}`);
    if (policy.signatureDigestB64 && !(app.signatures.length === 1 && app.signatures[0] === policy.signatureDigestB64)) problems.push('la firma de la app no es la de Sadaka');
  }
  if (policy.requireBiometric) {
    if (hw.noAuthRequired) problems.push('la clave se puede usar sin autenticación');
    else if (!((hw.userAuthType ?? 0) & AUTH_FINGERPRINT)) problems.push('la clave no exige biometría');
    if (policy.requireAuthPerUse && (hw.authTimeout ?? 0) > 0) problems.push('la clave no exige biometría en cada uso');
  }
  if (policy.minOsPatchLevel && (hw.osPatchLevel ?? 0) < policy.minOsPatchLevel) problems.push(`parche de seguridad antiguo (${hw.osPatchLevel})`);
  return { ok: problems.length === 0, problems };
}

/** Verificación completa: cadena + lo que dice el chip + política. */
export function verifyAttestation(pemText, { roots, revoked, at, policy = {} }) {
  const chain = splitPem(pemText);
  const chainRes = verifyChain(chain, { roots, revoked, at });
  let kd = null, parseError = null, policyRes = { ok: false, problems: [] };
  try {
    const ext = chain.length ? findKeyDescription(chain[0].raw) : null;
    if (!ext) throw new Error('la hoja no lleva extensión de atestación');
    kd = parseKeyDescription(ext);
    policyRes = checkPolicy(kd, policy);
  } catch (e) { parseError = e.message; }
  const problems = [...chainRes.problems, ...(parseError ? [`extensión ilegible: ${parseError}`] : policyRes.problems)];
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
    console.error('uso: node verify.mjs --chain=cadena.pem --roots=roots.json [--revoked=status.json] [--package=...] [--signature=base64] [--challenge=base64] [--biometric] [--boot-keys=base64,base64] [--no-dates]');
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
