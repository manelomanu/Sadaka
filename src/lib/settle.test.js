// ============================================================================
//  Regression test — a FAILED payment leaves the nullifier RETRIABLE.
//
//  Rule (PROTOCOL.md §6): the nullifier is marked SPENT only after
//  the preimage. If the payment fails, the same device must be able to retry;
//  it cannot stay blocked as 'already_claimed'. This is the other side of the
//  false-success bug: neither a success screen nor a burned nullifier.
//
//  The adjudicator's MOCK path is forced (VITE_USE_MOCK_ADJUDICATOR=true),
//  regardless of the dev's real .env.local.
// ============================================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loc = { insideGeofence: true, coarseCell: 'demo-cell' };

// USE_MOCK_ADJUDICATOR is captured when the module LOADS → set the environment BEFORE
// importing, and reload the module so it is re-evaluated.
async function loadMockAdjudicator() {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'true');
  const mod = await import('./adjudicator.js');
  expect(mod.USE_MOCK_ADJUDICATOR).toBe(true); // hermeticity guarantee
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

    // Payment failed → the nullifier is released.
    const s = await settleClaim(
      { claimId: c1.claimId, nullifier: c1.nullifier }, { success: false }
    );
    expect(s.ok).toBe(true);

    // The same device/recipient certifies again: it must be able to.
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
