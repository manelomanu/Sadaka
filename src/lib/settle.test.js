// ============================================================================
//  Test de regresión — un pago FALLIDO deja el nullifier REINTENTABLE.
//
//  Regla (CLAUDE.md / PROTOCOL.md §6): el nullifier se marca GASTADO solo tras
//  el preimage. Si el pago falla, el mismo dispositivo debe poder reintentar;
//  no puede quedar bloqueado como 'already_claimed'. Esto es el otro lado del
//  bug del éxito falso: ni pantalla de éxito, ni nullifier quemado.
//
//  Se fuerza el camino MOCK del adjudicador (VITE_USE_MOCK_ADJUDICATOR=true),
//  independientemente del .env.local real del dev.
// ============================================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loc = { insideGeofence: true, coarseCell: 'demo-cell' };

// USE_MOCK_ADJUDICATOR se captura al CARGAR el módulo → fijar entorno ANTES de
// importar, y recargar el módulo para que se reevalúe.
async function loadMockAdjudicator() {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'true');
  const mod = await import('./adjudicator.js');
  expect(mod.USE_MOCK_ADJUDICATOR).toBe(true); // garantía de hermeticidad
  return mod;
}

beforeEach(() => { vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'true'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('settleClaim — el nullifier solo se gasta con preimage', () => {
  it('pago fallido → el mismo receptor puede reintentar (nullifier NO gastado)', async () => {
    const { certifyClaim, settleClaim } = await loadMockAdjudicator();
    const recipient = { pubkey: 'npub_retry_1' };

    const c1 = await certifyClaim({ recipient, location: loc });
    expect(c1.ok).toBe(true);

    // Pago falló → se libera el nullifier.
    const s = await settleClaim(
      { claimId: c1.claimId, nullifier: c1.nullifier }, { success: false }
    );
    expect(s.ok).toBe(true);

    // El mismo dispositivo/receptor vuelve a certificar: debe poder.
    const c2 = await certifyClaim({ recipient, location: loc });
    expect(c2.ok).toBe(true);
  });

  it('control positivo: pago con éxito → segundo intento = already_claimed', async () => {
    const { certifyClaim, settleClaim } = await loadMockAdjudicator();
    const recipient = { pubkey: 'npub_spent_1' };

    const c1 = await certifyClaim({ recipient, location: loc });
    expect(c1.ok).toBe(true);

    await settleClaim(
      { claimId: c1.claimId, nullifier: c1.nullifier },
      { success: true, preimage: 'f'.repeat(64), sats: 100 }
    );

    const c2 = await certifyClaim({ recipient, location: loc });
    expect(c2.ok).toBe(false);
    expect(c2.reason).toBe('already_claimed');
  });
});
