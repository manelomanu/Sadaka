// ============================================================================
//  PROOF OF LOCATION — Tier-A, on-device (STEP 5).
//  Replaces the old mockLocation. Pipeline:
//    1. get the event's geofence polygon (from the backend in real mode, or
//       from the embedded demo polygon in mock-adjudicator mode);
//    2. get the browser's position (Geolocation API, high accuracy);
//    3. best-effort mock/spoofing signals (weak in a PWA — see below);
//    4. point-in-polygon ON-DEVICE → inside/outside boolean;
//    5. derive a COARSE CELL (~2 km) for the per-zone caps.
//
//  MINIMIZATION (data principle): this function NEVER returns the
//  raw lat/lng. Only a boolean (inside/outside) and the coarse cell leave
//  here. The raw coordinates live and die inside proveLocation(). The
//  limit on what is sent to the adjudicator is further enforced in adjudicator.js
//  (certifyClaim only forwards insideGeofence + coarseCell).
//
//  HONESTY (keystone, NOT spoof-proof — verification
//  doctrine): what really is weak is not "GPS can be faked", it is that
//  the inside/outside boolean is ASSERTED by the client and the adjudicator trusts it. A
//  perfect GPS does not help: a modified client simply sends `true`. What
//  backs that assertion is NATIVE attestation (Play Integrity vouching for the
//  app binary) + the OS's mock detection (Android
//  LocationManager.isFromMockProvider / iOS). None of that exists in a PWA →
//  this is BEST-EFFORT. Do not oversell it in any copy.
// ============================================================================
import { USE_MOCK_ADJUDICATOR, getVerifiedAuthorization, AuthError } from './adjudicator.js';

// Embedded demo polygon (mock-adjudicator mode, no backend to query).
// It MUST match the geofence.polygon seeded in adjudicator/src/seed.ts.
// GeoJSON-style ring: [lng, lat] pairs, closed. Box covering La Guaira +
// Caracas (canonical Venezuela 2026 scenario).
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

// Size of the coarse cell in degrees (~2.2 km lat). The cell is a SANCTIONED
// location LEAK (the adjudicator needs it for the per-zone caps); it is
// kept coarse on purpose so as not to re-reveal the exact position.
const GRID_DEG = 0.02;

// Coordinate injection for the demo (OPT-IN). If configured, a SIMULATED
// position is used instead of the real GPS — so the demo passes Tier-A from outside
// the zone WITHOUT faking the verdict: the coordinate goes through the same
// point-in-polygon and the same cell derivation. It is equivalent to DevTools →
// Sensors → Location, but without touching the browser. Empty by default → real GPS.
const DEMO_LAT = import.meta.env?.VITE_DEMO_LAT;
const DEMO_LNG = import.meta.env?.VITE_DEMO_LNG;

// --- Point in polygon (ray-casting), GeoJSON ring [lng, lat] -----------------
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

// Deterministic coarse cell from lat/lng. It stays INSIDE this module
// as a derivative; only the cell string leaves (never lat/lng).
function coarseCellOf(lat, lng) {
  return `cell_${Math.floor(lat / GRID_DEG)}_${Math.floor(lng / GRID_DEG)}`;
}

// --- Source of the geofence polygon ------------------------------------------
// Mock-adjudicator mode: embedded polygon (the demo starts without a backend).
// Real mode: it is read from an m-of-n VERIFIED authorization (the same gate the
// adjudicator uses — getVerifiedAuthorization). The geofence is NEVER read from an
// unverified event: an attacker could widen the zone. Fails closed (CENSORSHIP.md §2).
async function getGeofence() {
  if (USE_MOCK_ADJUDICATOR) return DEMO_GEOFENCE;
  let auth;
  try {
    auth = await getVerifiedAuthorization();
  } catch (e) {
    // authorization unverified (bad signature / non-guardian / < threshold) or not
    // available → we do not read the geofence. "Unverifiable" ≠ "outside the zone".
    throw new LocationError(e instanceof AuthError ? 'authorization_unverified' : 'geofence_unavailable');
  }
  const gf = auth?.geofence;
  if (!gf || !Array.isArray(gf.polygon) || gf.polygon.length < 4) {
    // The verified authorization carries no real polygon → we cannot check on-device.
    throw new LocationError('geofence_unavailable');
  }
  return gf;
}

// --- Browser position (or injected coordinate for the demo) -------------------
class LocationError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function getPosition() {
  // Demo injection (opt-in): simulated position, same real path downstream.
  const injLat = Number(DEMO_LAT), injLng = Number(DEMO_LNG);
  if (Number.isFinite(injLat) && Number.isFinite(injLng) && DEMO_LAT !== '' && DEMO_LNG !== '') {
    return Promise.resolve({ lat: injLat, lng: injLng, accuracy: 20, injected: true });
  }

  return new Promise((resolve, reject) => {
    // Geolocation needs a secure context (localhost or HTTPS). If the API does not
    // exist, it is an insecure context or an unsupported browser → clear error, not a silent failure.
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new LocationError('unsupported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,   // meters (68% radius)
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

// --- Best-effort mock/spoofing signals (WEAK in a PWA) ------------------------
// NOT authoritative. The OS does NOT expose the mock-location flag to web JS. This
// only rules out obviously degenerate readings (no accuracy / absurd
// accuracy). Real detection (isFromMockProvider + Play Integrity) is NATIVE.
function assessConfidence({ accuracy, injected }) {
  if (injected) return { lowConfidence: false, note: 'injected' };
  const a = Number(accuracy);
  // No accuracy, or a huge radius (> 5 km) → unreliable, not blocking.
  const lowConfidence = !Number.isFinite(a) || a <= 0 || a > 5000;
  return { lowConfidence, note: lowConfidence ? 'low_accuracy' : 'ok' };
}

// --- Orchestrator ------------------------------------------------------------
// Returns:
//   { ok:true,  insideGeofence, coarseCell, accuracyM, lowConfidence, injected }
//   { ok:false, error }   error ∈ permission_denied | position_unavailable |
//                         timeout | unsupported | geofence_unavailable
// It never includes lat/lng (minimization). insideGeofence=false is ok:true (the
// check ran; the result is "outside").
export async function proveLocation() {
  try {
    const geofence = await getGeofence();
    const pos = await getPosition();                 // raw lat/lng: local only
    const { lowConfidence } = assessConfidence(pos);
    const insideGeofence = pointInPolygon(pos.lng, pos.lat, geofence.polygon);
    const coarseCell = coarseCellOf(pos.lat, pos.lng);
    if (pos.injected) console.warn('[location] posición INYECTADA (VITE_DEMO_LAT/LNG) — demo, no es GPS real.');
    // Best-effort signal, NOT authoritative (see assessConfidence): degenerate reading
    // (no accuracy / huge radius). It does not block — acceptable-fraud doctrine.
    if (lowConfidence) console.warn('[location] precisión baja/ausente — señal débil, no bloqueante (la detección real es nativa).');
    // Only the boolean, the cell and NON-positional diagnostics leave.
    return { ok: true, insideGeofence, coarseCell, accuracyM: Math.round(pos.accuracy) || null, lowConfidence, injected: pos.injected };
  } catch (e) {
    if (e instanceof LocationError) return { ok: false, error: e.code };
    console.error('[location] fallo inesperado:', e);
    return { ok: false, error: 'position_unavailable' };
  }
}
