// ============================================================================
//  Regression test — a FAILED Lightning (NWC) payment is never a false success.
//
//  Bug it covers: when the real NWC payment failed (e.g. "Failed to connect
//  to wss://relay.coinos.io") the app could show "Aid sent" with a preimage.
//  Rules verified here (see PROTOCOL.md §6):
//    1. REAL payment that throws        → { ok:false }, NO simulated, NO preimage.
//    2. REAL payment that resolves WITHOUT a preimage → { ok:false } (no proof → no success).
//    3. REAL payment that resolves WITH a preimage → { ok:true } (positive control).
//    4. The SIMULATED fallback only kicks in when there is NO VITE_NWC_URL;
//       never to cover up a failed real payment.
//
//  The NWC wallet (@getalby/sdk) is replaced by a fake one controllable per test.
// ============================================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// vi.hoisted: the vi.mock factory is hoisted above the imports, so it
// can only touch variables that are also hoisted. `wallet.payImpl` defines, per test,
// how the fake ln.pay() behaves.
const { wallet } = vi.hoisted(() => ({ wallet: { payImpl: null } }));

vi.mock('@getalby/sdk', () => {
  class LN {
    constructor(url) { this.url = url; }
    async pay(dest, amount) { return wallet.payImpl(dest, amount); }
    close() {}
  }
  const USD = (amount) => ({ currency: 'USD', amount });
  return { LN, USD };
});

// NWC_URL is captured when the module LOADS → the environment must be set BEFORE
// importing mocks.js, and the module reloaded between environment variants.
async function loadMocks() {
  vi.resetModules();
  return import('./mocks.js');
}

const NWC = 'nostr+walletconnect://deadbeef?relay=wss://relay.coinos.io&secret=abc';

beforeEach(() => { wallet.payImpl = null; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('payViaNWC — a failed real payment is never a success', () => {
  it('REAL payment that throws (relay down) → ok:false, not simulated, no preimage', async () => {
    vi.stubEnv('VITE_NWC_URL', NWC);
    vi.stubEnv('VITE_DEMO_RECIPIENT_LN_ADDRESS', 'demo@example.com');
    wallet.payImpl = () => { throw new Error('Failed to connect to wss://relay.coinos.io'); };

    const { payViaNWC, PAYMENTS_LIVE } = await loadMocks();
    expect(PAYMENTS_LIVE).toBe(true); // there is a wallet → real mode

    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(false);
    expect(res.simulated).toBeUndefined();  // it does NOT disguise itself as a simulated payment
    expect(res.preimage).toBeUndefined();   // there is NO proof of payment
    expect(res.error).toMatch(/Failed to connect/);
  });

  it('REAL payment that resolves WITHOUT preimage → ok:false (guard)', async () => {
    vi.stubEnv('VITE_NWC_URL', NWC);
    vi.stubEnv('VITE_DEMO_RECIPIENT_LN_ADDRESS', 'demo@example.com');
    // The SDK validator only requires a "truthy" response; one without a preimage did not settle.
    wallet.payImpl = async () => ({ invoice: { satoshi: 100 }, preimage: '', fees_paid: 0 });

    const { payViaNWC } = await loadMocks();
    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no_preimage');
  });

  it('REAL payment with preimage → ok:true (positive control)', async () => {
    vi.stubEnv('VITE_NWC_URL', NWC);
    vi.stubEnv('VITE_DEMO_RECIPIENT_LN_ADDRESS', 'demo@example.com');
    wallet.payImpl = async () => ({
      invoice: { satoshi: 123 }, preimage: 'a'.repeat(64), fees_paid: 1000,
    });

    const { payViaNWC } = await loadMocks();
    const res = await payViaNWC('demo@example.com', 0.1);
    expect(res.ok).toBe(true);
    expect(res.preimage).toBe('a'.repeat(64));
    expect(res.sats).toBe(123);
    expect(res.simulated).toBeUndefined();
  });

  it('NO VITE_NWC_URL → simulated fallback, and never calls the real wallet', async () => {
    // Empty it explicitly: the dev has VITE_NWC_URL in .env.local; the test
    // must exercise the "no wallet" case regardless of that environment.
    vi.stubEnv('VITE_NWC_URL', '');
    // If anything called the real wallet, the test would fail.
    wallet.payImpl = vi.fn(() => { throw new Error('the real wallet must not be invoked'); });

    const { payViaNWC, PAYMENTS_LIVE } = await loadMocks();
    expect(PAYMENTS_LIVE).toBe(false);

    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(true);
    expect(res.simulated).toBe(true);
    expect(wallet.payImpl).not.toHaveBeenCalled();
  });
});
