// ============================================================================
//  PASO A.2 — Raíz de confianza del cliente: precedencia de fuentes.
//
//  La raíz (pubkeys de guardianes + umbral) sale del fichero AUTOGENERADO por el
//  seed (guardians.generated.js) y, como fallback, del env. Precedencia:
//    generado  >  env  >  vacío (falla en cerrado)
//  Se prueba la lógica PURA (resolveGuardianRoot) con entradas inyectadas → sin
//  tocar disco, glob ni mocks; determinista y hermético.
// ============================================================================
import { describe, it, expect } from 'vitest';
import { resolveGuardianRoot, resolveDiscoveryRelays } from './guardians.js';

const GEN = { GUARDIAN_PUBKEYS: ['AA', 'BB'], GUARDIAN_THRESHOLD: 3 };
const ENV = { VITE_GUARDIAN_PUBKEYS: 'cc,dd,ee', VITE_GUARDIAN_THRESHOLD: '2' };

describe('resolveGuardianRoot — precedencia generado > env > vacío', () => {
  it('prefiere el fichero generado sobre el env', () => {
    const r = resolveGuardianRoot(GEN, ENV);
    expect(r.source).toBe('generated');
    expect(r.pubkeys).toEqual(['aa', 'bb']); // normalizado a minúsculas
    expect(r.threshold).toBe(3);             // umbral del fichero generado, no del env
  });

  it('cae al env si NO hay fichero generado (null)', () => {
    const r = resolveGuardianRoot(null, ENV);
    expect(r.source).toBe('env');
    expect(r.pubkeys).toEqual(['cc', 'dd', 'ee']);
    expect(r.threshold).toBe(2);
  });

  it('cae al env si el fichero generado está vacío', () => {
    const r = resolveGuardianRoot({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 3 }, ENV);
    expect(r.source).toBe('env');
    expect(r.pubkeys).toEqual(['cc', 'dd', 'ee']);
  });

  it('sin fichero ni env → vacío (falla en cerrado)', () => {
    const r = resolveGuardianRoot(null, {});
    expect(r.source).toBe('none');
    expect(r.pubkeys).toEqual([]);
    expect(r.threshold).toBe(2); // umbral por defecto
  });

  it('normaliza y descarta entradas vacías del env (espacios/comas sobrantes)', () => {
    const r = resolveGuardianRoot(null, { VITE_GUARDIAN_PUBKEYS: ' AbC , , DeF ,' });
    expect(r.pubkeys).toEqual(['abc', 'def']);
  });
});

// --- Relays de descubrimiento (PISTA DE RED, no raíz) — PASO B ----------------
describe('resolveDiscoveryRelays — precedencia generado > env', () => {
  it('prefiere discoveryRelays del fichero generado', () => {
    const r = resolveDiscoveryRelays(
      { discoveryRelays: ['ws://127.0.0.1:10547', 'wss://nos.lol'] },
      { VITE_DISCOVERY_RELAYS: 'wss://otro.relay' },
    );
    expect(r).toEqual(['ws://127.0.0.1:10547', 'wss://nos.lol']);
  });

  it('cae al env si no hay fichero generado', () => {
    const r = resolveDiscoveryRelays(null, { VITE_DISCOVERY_RELAYS: 'wss://a.relay, wss://b.relay' });
    expect(r).toEqual(['wss://a.relay', 'wss://b.relay']);
  });

  it('sin fichero ni env → lista vacía (el cliente degradará a fallo-en-cerrado)', () => {
    expect(resolveDiscoveryRelays(null, {})).toEqual([]);
    expect(resolveDiscoveryRelays({ discoveryRelays: [] }, {})).toEqual([]);
  });
});
