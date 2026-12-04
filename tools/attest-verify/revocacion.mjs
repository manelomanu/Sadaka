// Prueba en vivo de la lista de revocaciones de Google contra un certificado real.
// uso: node revocacion.mjs <carpeta con chain.pem>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyAttestation, splitPem } from './verify.mjs';
import { BOOT_KEYS_B64 } from '../registro/common.mjs';

const dir = process.argv[2] || 'r1';
const roots = JSON.parse(readFileSync(new URL('./roots.json', import.meta.url), 'utf8'));
const pem = readFileSync(join(dir, 'chain.pem'), 'utf8');
const policy = { packageName: 'org.sadaka.probe', requireBiometric: true, allowedBootKeysB64: BOOT_KEYS_B64 };

const res = await fetch('https://android.googleapis.com/attestation/status', { cache: 'no-store' });
const list = await res.json();
const n = Object.keys(list.entries || {}).length;
console.log(`Lista de Google descargada: ${n} certificados revocados o suspendidos`);

// 1) con la lista real: tu móvil debe seguir siendo válido
const real = verifyAttestation(pem, { roots, revoked: list, policy });
console.log(`Tu móvil con la lista real: ${real.ok ? 'VÁLIDO ✅' : 'RECHAZADO ❌ ' + real.problems.join('; ')}`);

// 2) simulación: si Google revocara el certificado intermedio de tu chip, debe caer
const serial = splitPem(pem)[1].serialNumber.toLowerCase().replace(/^0+(?=.)/, '');
const fake = { entries: { ...list.entries, [serial]: { status: 'REVOKED', reason: 'KEY_COMPROMISE' } } };
const sim = verifyAttestation(pem, { roots, revoked: fake, policy });
console.log(`Simulando que Google revoca tu chip: ${sim.ok ? 'VÁLIDO (¡mal!) ❌' : 'RECHAZADO ✅ (' + sim.problems.find((p) => /revoc/i.test(p)) + ')'}`);
