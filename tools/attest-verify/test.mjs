// Tests the verifier against the real test chains from the android/keyattestation repo.
// usage: node test.mjs <path to the keyattestation repo>
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { splitPem, verifyChain, verifyAttestation, parseKeyDescription } from './verify.mjs';

const repo = process.argv[2];
const roots = JSON.parse(readFileSync(join(repo, 'roots.json'), 'utf8'));
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const pems = walk(join(repo, 'testdata')).filter((p) => p.endsWith('.pem'));

let pass = 0, fail = 0, skipped = 0;
const note = (ok, name, msg) => { ok ? pass++ : fail++; if (!ok) console.log(`FAIL   ${name}: ${msg}`); };

for (const pem of pems) {
  const name = pem.slice(repo.length + 1);
  const jsonPath = pem.replace(/\.pem$/, '.json');
  const text = readFileSync(pem, 'utf8');
  const chain = splitPem(text);
  if (name.includes('/invalid/') || !existsSync(jsonPath)) {
    // Deliberately malformed cases: they must be rejected (or at least not return OK).
    if (name.includes('/invalid/')) {
      const r = verifyAttestation(text, { roots, at: null });
      note(!r.ok, name, 'an invalid certificate passed as good');
    } else skipped++;
    continue;
  }
  const expected = JSON.parse(readFileSync(jsonPath, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  // 1) chain: signatures up to a Google root (no dates: the test ones may have expired)
  const c = verifyChain(chain, { roots, at: null });
  if (c.problems.some((p) => p.includes('unsupported signature algorithm'))) { skipped++; console.log(`skipped ${name}: ${c.problems[0]}`); continue; }
  // SOFTWARE attestation chains (no chip): their root is not the hardware one and they must be rejected.
  const softwareRoot = chain.some((x) => x.subject.includes('Software Attestation'));
  if (softwareRoot) { note(!c.ok && c.problems.some((p) => p.includes('attestation root')), name + ' [software root rejected]', 'accepted an attestation without a chip'); continue; }
  note(c.ok, name + ' [chain]', c.problems.join('; '));
  // 2) content: what we read matches what Google says it contains
  const r = verifyAttestation(text, { roots, at: null });
  const kd = r.keyDescription;
  if (!kd) { note(false, name + ' [parseo]', r.problems.join('; ')); continue; }
  const exRot = expected.hardwareEnforced?.rootOfTrust || expected.softwareEnforced?.rootOfTrust;
  const gotRot = kd.hardwareEnforced.rootOfTrust || kd.softwareEnforced.rootOfTrust;
  const exApp = expected.softwareEnforced?.attestationApplicationId || expected.hardwareEnforced?.attestationApplicationId;
  const gotApp = kd.softwareEnforced.attestationApplicationId || kd.hardwareEnforced.attestationApplicationId;
  const checks = [
    ['challenge', kd.attestationChallenge, expected.attestationChallenge],
    ['attestationSecurityLevel', kd.attestationSecurityLevel, expected.attestationSecurityLevel],
    ['keyMintSecurityLevel', kd.keyMintSecurityLevel, expected.keyMintSecurityLevel],
    ['deviceLocked', gotRot?.deviceLocked, exRot?.deviceLocked],
    ['verifiedBootState', gotRot?.verifiedBootState, exRot?.verifiedBootState],
    ['verifiedBootKey', gotRot?.verifiedBootKey, exRot?.verifiedBootKey],
    ['package', gotApp?.packages?.[0]?.name, exApp?.packages?.[0]?.name],
    ['signature', gotApp?.signatures?.[0], exApp?.signatures?.[0]],
    ['osPatchLevel', String(kd.hardwareEnforced.osPatchLevel ?? kd.softwareEnforced.osPatchLevel ?? ''), String(expected.hardwareEnforced?.osPatchLevel ?? expected.softwareEnforced?.osPatchLevel ?? '')],
    ['userAuthType', String(kd.hardwareEnforced.userAuthType ?? ''), String(expected.hardwareEnforced?.userAuthType ?? '')],
    ['noAuthRequired', !!kd.hardwareEnforced.noAuthRequired, !!expected.hardwareEnforced?.noAuthRequired],
  ];
  const bad = checks.filter(([, a, b]) => a !== b);
  note(bad.length === 0, name + ' [content]', bad.map(([k, a, b]) => `${k}: read ${a} ≠ expected ${b}`).join('; '));
}

// 3) tampering: changing one byte of the leaf must break the signature
{
  const text = readFileSync(join(repo, 'testdata/caiman/sdk36/TEE_EC_RKP.pem'), 'utf8');
  const chain = splitPem(text);
  const raw = Buffer.from(chain[0].raw);
  raw[Math.floor(raw.length / 2)] ^= 0x01;
  let ok;
  try { ok = verifyChain([new X509Certificate(raw), ...chain.slice(1)], { roots, at: null }).ok; } catch { ok = false; }
  note(!ok, 'tampered leaf', 'an altered certificate passed');
}
// 4) foreign root: without Google's roots it must fail
{
  const text = readFileSync(join(repo, 'testdata/caiman/sdk36/TEE_EC_RKP.pem'), 'utf8');
  const chain = splitPem(text);
  const other = splitPem(readFileSync(join(repo, 'testdata/marlin/sdk29/TEE_EC_NONE.pem'), 'utf8'));
  const r = verifyChain(chain, { roots: [other[0].toString()], at: null });
  note(!r.ok && r.problems.some((p) => p.includes('attestation root')), 'foreign root', 'accepted a root that is not from Google');
}
// 5) policy on a real locked Pixel: it must pass with its app and its challenge, and fail with others
{
  const base = join(repo, 'testdata/caiman/sdk36/TEE_EC_RKP');
  const text = readFileSync(base + '.pem', 'utf8');
  const ex = JSON.parse(readFileSync(base + '.json', 'utf8'));
  const app = ex.softwareEnforced.attestationApplicationId;
  const good = { packageName: app.packages[0].name, signatureDigestB64: app.signatures[0], challengeB64: ex.attestationChallenge };
  note(verifyAttestation(text, { roots, at: null, policy: good }).ok, 'policy: locked Pixel + correct app and challenge', 'should pass');
  note(!verifyAttestation(text, { roots, at: null, policy: { ...good, packageName: 'org.sadaka.falsa' } }).ok, 'policy: another app', 'should fail');
  note(!verifyAttestation(text, { roots, at: null, policy: { ...good, challengeB64: 'AAAA' } }).ok, 'policy: another challenge', 'should fail');
  note(!verifyAttestation(text, { roots, at: null, policy: { ...good, requireBiometric: true } }).ok, 'policy: requires biometrics and the key does not ask for them', 'should fail');
  const rev = { entries: { [splitPem(text)[1].serialNumber.toLowerCase().replace(/^0+(?=.)/, '')]: { status: 'REVOKED', reason: 'KEY_COMPROMISE' } } };
  note(!verifyAttestation(text, { roots, at: null, revoked: rev, policy: good }).ok, 'revocation of an intermediate', 'should fail');
}
// 6) unlocked phone: the policy must reject it even though the chain is authentic
{
  const text = readFileSync(join(repo, 'testdata/akita/sdk34/TEE_RSA_NONE_USERAUTH.pem'), 'utf8');
  const r = verifyAttestation(text, { roots, at: null });
  note(!r.ok && r.problems.some((p) => p.includes('bootloader')), 'policy: unlocked bootloader', 'should reject: ' + r.problems.join('; '));
}

console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped (of ${pems.length} chains)`);
process.exit(fail ? 1 : 0);
