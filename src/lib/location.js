// ============================================================================
//  PROOF OF LOCATION — Tier-A, on-device (PASO 5).
//  Reemplaza el antiguo mockLocation. Pipeline:
//    1. obtener el polígono de geocerca del evento (del backend en modo real, o
//       del polígono demo embebido en modo mock-adjudicador);
//    2. obtener la posición del navegador (Geolocation API, alta precisión);
//    3. señales best-effort de mock/spoofing (débiles en PWA — ver abajo);
//    4. punto-en-polígono ON-DEVICE → booleano dentro/fuera;
//    5. derivar una CELDA GRUESA (~2 km) para los caps por zona.
//
//  MINIMIZACIÓN (CLAUDE.md, principio de datos): esta función NUNCA devuelve la
//  lat/lng cruda. Solo salen de aquí un booleano (dentro/fuera) y la celda
//  gruesa. Las coordenadas crudas viven y mueren dentro de proveLocation(). El
//  límite de envío al adjudicador está además reforzado en adjudicator.js
//  (certifyClaim solo reenvía insideGeofence + coarseCell).
//
//  HONESTIDAD (keystone, NO a prueba de spoofing — CLAUDE.md doctrina de
//  verificación): lo que de verdad flojea no es "el GPS se puede falsear", es que
//  el booleano dentro/fuera lo AFIRMA el cliente y el adjudicador se fía. Un GPS
//  perfecto no ayuda: un cliente modificado simplemente envía `true`. Lo que
//  respalda esa afirmación es atestación NATIVA (Play Integrity avalando el
//  binario de la app) + detección de mock del SO (Android
//  LocationManager.isFromMockProvider / iOS). Nada de eso existe en una PWA →
//  esto es BEST-EFFORT. No lo sobrevendas en ningún texto.
// ============================================================================
import { USE_MOCK_ADJUDICATOR, getVerifiedAuthorization, AuthError } from './adjudicator.js';

// Polígono demo embebido (modo mock-adjudicador, sin backend que consultar).
// DEBE coincidir con el geofence.polygon sembrado en adjudicator/src/seed.ts.
// Anillo estilo GeoJSON: pares [lng, lat], cerrado. Caja que cubre La Guaira +
// Caracas (escenario canónico Venezuela 2026).
export const DEMO_GEOFENCE = {
  kind: 'polygon',
  label: 'La Guaira / Caracas',
  polygon: [
    [-67.10, 10.40],
    [-66.75, 10.40],
    [-66.75, 10.66],
    [-67.10, 10.66],
    [-67.10, 10.40],
  ],
};

// Tamaño de la celda gruesa en grados (~2.2 km lat). La celda es una FUGA de
// ubicación SANCIONADA (el adjudicador la necesita para los caps por zona); se
// mantiene gruesa a propósito para no re-revelar la posición exacta.
const GRID_DEG = 0.02;

// Inyección de coordenada para demo (OPT-IN). Si se configuran, se usa una
// posición SIMULADA en vez del GPS real — así el demo pasa el Tier-A desde fuera
// de la zona SIN falsear el veredicto: la coordenada atraviesa el mismo
// punto-en-polígono y la misma derivación de celda. Equivale a DevTools →
// Sensors → Location, pero sin tocar el navegador. Vacías por defecto → GPS real.
const DEMO_LAT = import.meta.env?.VITE_DEMO_LAT;
const DEMO_LNG = import.meta.env?.VITE_DEMO_LNG;

// --- Punto en polígono (ray-casting), anillo GeoJSON [lng, lat] --------------
function pointInPolygon(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > lat) !== (yj > lat)) &&
      (lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

// Celda gruesa determinista a partir de lat/lng. Se queda DENTRO de este módulo
// como derivada; solo el string de celda sale (nunca lat/lng).
function coarseCellOf(lat, lng) {
  return `cell_${Math.floor(lat / GRID_DEG)}_${Math.floor(lng / GRID_DEG)}`;
}

// --- Fuente del polígono de geocerca -----------------------------------------
// Modo mock-adjudicador: polígono embebido (el demo arranca sin backend).
// Modo real: se lee de un authorization VERIFICADO m-de-n (misma puerta que usa el
// adjudicador — getVerifiedAuthorization). La geocerca NUNCA se lee de un evento sin
// verificar: un atacante podría ampliar la zona. Falla en cerrado (CENSORSHIP.md §2).
async function getGeofence() {
  if (USE_MOCK_ADJUDICATOR) return DEMO_GEOFENCE;
  let auth;
  try {
    auth = await getVerifiedAuthorization();
  } catch (e) {
    // authorization no verificado (firma mala / no-guardián / < umbral) o no
    // disponible → no leemos geocerca. "No verificable" ≠ "fuera de zona".
    throw new LocationError(e instanceof AuthError ? 'authorization_unverified' : 'geofence_unavailable');
  }
  const gf = auth?.geofence;
  if (!gf || !Array.isArray(gf.polygon) || gf.polygon.length < 4) {
    // El authorization verificado no trae polígono real → no podemos comprobar on-device.
    throw new LocationError('geofence_unavailable');
  }
  return gf;
}

// --- Posición del navegador (o coordenada inyectada para demo) ----------------
class LocationError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function getPosition() {
  // Inyección de demo (opt-in): posición simulada, misma ruta real aguas abajo.
  const injLat = Number(DEMO_LAT), injLng = Number(DEMO_LNG);
  if (Number.isFinite(injLat) && Number.isFinite(injLng) && DEMO_LAT !== '' && DEMO_LNG !== '') {
    return Promise.resolve({ lat: injLat, lng: injLng, accuracy: 20, injected: true });
  }

  return new Promise((resolve, reject) => {
    // Geolocation necesita contexto seguro (localhost o HTTPS). Si no existe la
    // API, es contexto inseguro o navegador sin soporte → error claro, no fallo mudo.
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new LocationError('unsupported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,   // metros (radio 68%)
        injected: false,
      }),
      (err) => {
        // 1 PERMISSION_DENIED · 2 POSITION_UNAVAILABLE · 3 TIMEOUT
        const code = err.code === 1 ? 'permission_denied'
          : err.code === 2 ? 'position_unavailable'
          : err.code === 3 ? 'timeout' : 'position_unavailable';
        reject(new LocationError(code));
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  });
}

// --- Señales best-effort de mock/spoofing (DÉBILES en PWA) --------------------
// NO autoritativo. El SO NO expone a JS web el flag de ubicación simulada. Esto
// solo descarta lecturas obviamente degeneradas (sin precisión / precisión
// absurda). La detección real (isFromMockProvider + Play Integrity) es NATIVA.
function assessConfidence({ accuracy, injected }) {
  if (injected) return { lowConfidence: false, note: 'injected' };
  const a = Number(accuracy);
  // Sin precisión, o un radio enorme (> 5 km) → poco fiable, no bloqueante.
  const lowConfidence = !Number.isFinite(a) || a <= 0 || a > 5000;
  return { lowConfidence, note: lowConfidence ? 'low_accuracy' : 'ok' };
}

// --- Orquestador -------------------------------------------------------------
// Devuelve:
//   { ok:true,  insideGeofence, coarseCell, accuracyM, lowConfidence, injected }
//   { ok:false, error }   error ∈ permission_denied | position_unavailable |
//                         timeout | unsupported | geofence_unavailable
// Nunca incluye lat/lng (minimización). insideGeofence=false es ok:true (la
// comprobación corrió; el resultado es "fuera").
export async function proveLocation() {
  try {
    const geofence = await getGeofence();
    const pos = await getPosition();                 // lat/lng crudas: solo locales
    const { lowConfidence } = assessConfidence(pos);
    const insideGeofence = pointInPolygon(pos.lng, pos.lat, geofence.polygon);
    const coarseCell = coarseCellOf(pos.lat, pos.lng);
    if (pos.injected) console.warn('[location] posición INYECTADA (VITE_DEMO_LAT/LNG) — demo, no es GPS real.');
    // Señal best-effort, NO autoritativa (ver assessConfidence): lectura degenerada
    // (sin precisión / radio enorme). No bloquea — doctrina de fraude aceptable.
    if (lowConfidence) console.warn('[location] precisión baja/ausente — señal débil, no bloqueante (la detección real es nativa).');
    // Solo salen el booleano, la celda y diagnósticos NO posicionales.
    return { ok: true, insideGeofence, coarseCell, accuracyM: Math.round(pos.accuracy) || null, lowConfidence, injected: pos.injected };
  } catch (e) {
    if (e instanceof LocationError) return { ok: false, error: e.code };
    console.error('[location] fallo inesperado:', e);
    return { ok: false, error: 'position_unavailable' };
  }
}
