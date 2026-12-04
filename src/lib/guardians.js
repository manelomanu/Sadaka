// ============================================================================
//  RAÍZ DE CONFIANZA DEL CLIENTE (bootstrap) — CENSORSHIP.md §2.1.
//
//  Pubkeys de guardianes + umbral m-de-n que el cliente usa para VERIFICAR el
//  event_authorization antes de confiar en nada de él (adjudicador, geocerca,
//  caps). La verificación en sí vive en src/lib/adjudicator.js (verifyAuthorization);
//  aquí solo se decide DE DÓNDE sale el conjunto de guardianes.
//
//  FUENTE (precedencia): fichero autogenerado por el seed > env > vacío.
//   1. src/lib/guardians.generated.js — lo ESCRIBE `npm run seed` con las pubkeys
//      de los guardianes actuales del backend. Mata el footgun de desincronía:
//      re-sembrar actualiza esta raíz sin editar nada a mano.
//   2. VITE_GUARDIAN_PUBKEYS / VITE_GUARDIAN_THRESHOLD (env) — FALLBACK, solo si no
//      hay fichero generado (p.ej. clon fresco sin sembrar, o para apuntar a otra red).
//   3. Si no hay ni fichero ni env → conjunto vacío → la verificación falla EN
//      CERRADO (no se alcanza el umbral). Correcto, no es un bug.
//
//  DEMO: el fichero generado SIMULA la distribución de la raíz CON la app (IPFS/APK,
//  CENSORSHIP.md §2.1 y §5). En producción las pubkeys de guardianes se EMPAQUETAN
//  en el build (no se descargan de un servidor, que podría mentir).
//
//  RESILIENCIA DE BUILD: el fichero generado está gitignored y puede NO existir
//  (clon fresco). Se carga con import.meta.glob (no un import estático): si falta,
//  el mapa es {} y el build NO rompe (verificado). `vite build` sí peta con un
//  import() dinámico de un fichero ausente, por eso NO se usa esa vía.
// ============================================================================

const lc = (s) => String(s).trim().toLowerCase();

// Precedencia PURA y testeable: generado > env > vacío (falla en cerrado).
// Separada de la carga (glob/env) para poder probar la lógica sin tocar disco.
//   generatedMod: exports de guardians.generated.js (o null si no existe).
//   env:          import.meta.env (VITE_GUARDIAN_PUBKEYS / VITE_GUARDIAN_THRESHOLD).
export function resolveGuardianRoot(generatedMod, env) {
  const genPks = Array.isArray(generatedMod?.GUARDIAN_PUBKEYS)
    ? generatedMod.GUARDIAN_PUBKEYS.map(lc).filter(Boolean)
    : [];
  if (genPks.length) {
    return { pubkeys: genPks, threshold: Number(generatedMod.GUARDIAN_THRESHOLD) || 2, source: 'generated' };
  }
  const envPks = (env?.VITE_GUARDIAN_PUBKEYS || '').split(',').map(lc).filter(Boolean);
  if (envPks.length) {
    return { pubkeys: envPks, threshold: Number(env?.VITE_GUARDIAN_THRESHOLD) || 2, source: 'env' };
  }
  return { pubkeys: [], threshold: Number(env?.VITE_GUARDIAN_THRESHOLD) || 2, source: 'none' };
}

// Carga del fichero generado (si existe). import.meta.glob es build-safe ante
// ausencia: {} si no está. Interceptable por vi.mock en tests (verificado).
const _genMod =
  import.meta.glob('./guardians.generated.js', { eager: true })['./guardians.generated.js'] || null;

const _root = resolveGuardianRoot(_genMod, import.meta.env);

// De dónde salió la raíz (diagnóstico; útil para logs y para los tests).
export const GUARDIAN_ROOT_SOURCE = _root.source;

// Conjunto de guardianes de confianza (hex, minúsculas). Vacío ⇒ sin raíz ⇒
// la verificación falla en cerrado (no se puede alcanzar el umbral).
export const GUARDIAN_PUBKEYS = _root.pubkeys;

// Umbral m-de-n. Debe coincidir con GUARDIAN_THRESHOLD del backend (demo: 2).
export const GUARDIAN_THRESHOLD = _root.threshold;

// Kind del event_authorization. Debe coincidir con KIND.EVENT_AUTHORIZATION en
// adjudicator/src/protocol.ts (31111). Provisional (PROTOCOL.md §8).
export const KIND_EVENT_AUTHORIZATION = 31111;

// --- PISTA DE RED (NO raíz de confianza) — PASO B, CENSORSHIP.md §3.2 ----------
// Relays donde DESCUBRIR el event_authorization. OJO: esto NO es confianza. Una
// lista de relays maliciosa solo puede DEGRADAR a fallo-en-cerrado (el cliente
// verifica las firmas contra GUARDIAN_PUBKEYS pase lo que pase); NUNCA puede forjar
// un evento. Por eso va separada de la raíz. Precedencia generado > env, igual que
// las pubkeys (la escribe el seed en guardians.generated.js; fallback env).
export function resolveDiscoveryRelays(generatedMod, env) {
  const gen = Array.isArray(generatedMod?.discoveryRelays)
    ? generatedMod.discoveryRelays.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (gen.length) return gen;
  return (env?.VITE_DISCOVERY_RELAYS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export const DISCOVERY_RELAYS = resolveDiscoveryRelays(_genMod, import.meta.env);
