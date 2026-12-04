// Informe de los resultados de voluntarios (app "Sadaka · prueba del chip").
// uso: node informe-chips.mjs <carpeta con los .json recibidos>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { verifyAttestation } from './verify.mjs';
import { BOOT_KEYS_B64 } from '../registro/common.mjs';

const dir = process.argv[2];
if (!dir) { console.error('uso: node informe-chips.mjs <carpeta>'); process.exit(2); }
const roots = JSON.parse(readFileSync(new URL('./roots.json', import.meta.url), 'utf8'));
let revoked = null;
try { revoked = await (await fetch('https://android.googleapis.com/attestation/status')).json(); }
catch { console.log('(sin lista de revocaciones: no se pudo descargar)'); }

const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
let ok = 0;
for (const f of files) {
  let r;
  try { r = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { console.log(`❓ ${f}: ilegible`); continue; }
  if (r.app !== 'sadaka-chiptest') { console.log(`❓ ${f}: no es un resultado de la prueba del chip`); continue; }
  const head = `${r.fabricante} ${r.modelo} · Android ${r.android} (parche ${r.parche})`;
  if (!r.cadena_pem) { console.log(`❌ ${head}\n     - no pudo crear la clave: ${(r.errores || '').trim()}`); continue; }
  const a = verifyAttestation(r.cadena_pem, { roots, revoked, policy: {
    packageName: 'org.sadaka.chiptest', challengeB64: r.reto_b64, allowedBootKeysB64: BOOT_KEYS_B64,
    requireBiometric: !!r.clave_con_huella } });
  const kd = a.keyDescription;
  const rot = kd?.hardwareEnforced?.rootOfTrust || kd?.softwareEnforced?.rootOfTrust;
  const nivel = kd?.attestationSecurityLevel || '?';
  const apto = a.ok && r.huella_fuerte === 'SI';
  if (apto) ok++;
  console.log(`${apto ? '✅' : '❌'} ${head}`);
  console.log(`     chip: ${nivel} · clave en ${r.clave_en} · arranque ${rot?.verifiedBootState || '?'} · bootloader ${rot?.deviceLocked ? 'bloqueado' : 'DESBLOQUEADO'} · huella ${r.huella_fuerte}`);
  a.problems.forEach((p) => console.log('     - ' + p));
  if (r.huella_fuerte !== 'SI') console.log('     - sin huella fuerte utilizable (necesaria para Sadaka)');
}
console.log(`\nAptos para Sadaka: ${ok} de ${files.length}`);
