// ============================================================================
//  Test de regresión — un pago Lightning (NWC) FALLIDO nunca es un éxito falso.
//
//  Bug que cubre: cuando el pago real por NWC fallaba (p. ej. "Failed to connect
//  to wss://relay.coinos.io") la app podía mostrar "Ayuda enviada" con preimage.
//  Reglas verificadas aquí (ver CLAUDE.md / PROTOCOL.md §6):
//    1. Pago REAL que lanza excepción  → { ok:false }, SIN simulated, SIN preimage.
//    2. Pago REAL que resuelve SIN preimage → { ok:false } (no hay prueba → no éxito).
//    3. Pago REAL que resuelve CON preimage → { ok:true } (control positivo).
//    4. El fallback SIMULADO solo se activa cuando NO hay VITE_NWC_URL;
//       jamás para tapar un pago real fallido.
//
//  La wallet NWC (@getalby/sdk) se sustituye por una falsa controlable por test.
// ============================================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// vi.hoisted: la fábrica de vi.mock se eleva por encima de los imports, así que
// solo puede tocar variables también elevadas. `wallet.payImpl` define, por test,
// cómo se comporta el ln.pay() falso.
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

// NWC_URL se captura al CARGAR el módulo → hay que fijar el entorno ANTES de
// importar mocks.js, y recargar el módulo entre variantes de entorno.
async function loadMocks() {
  vi.resetModules();
  return import('./mocks.js');
}

const NWC = 'nostr+walletconnect://deadbeef?relay=wss://relay.coinos.io&secret=abc';

beforeEach(() => { wallet.payImpl = null; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('payViaNWC — un pago real fallido nunca es éxito', () => {
  it('pago REAL que lanza (relay caído) → ok:false, no simulado, sin preimage', async () => {
    vi.stubEnv('VITE_NWC_URL', NWC);
    vi.stubEnv('VITE_DEMO_RECIPIENT_LN_ADDRESS', 'demo@example.com');
    wallet.payImpl = () => { throw new Error('Failed to connect to wss://relay.coinos.io'); };

    const { payViaNWC, PAYMENTS_LIVE } = await loadMocks();
    expect(PAYMENTS_LIVE).toBe(true); // hay wallet → modo real

    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(false);
    expect(res.simulated).toBeUndefined();  // NO se disfraza de pago simulado
    expect(res.preimage).toBeUndefined();   // NO hay prueba de pago
    expect(res.error).toMatch(/Failed to connect/);
  });

  it('pago REAL que resuelve SIN preimage → ok:false (guarda)', async () => {
    vi.stubEnv('VITE_NWC_URL', NWC);
    vi.stubEnv('VITE_DEMO_RECIPIENT_LN_ADDRESS', 'demo@example.com');
    // El validador del SDK solo exige respuesta "truthy"; una sin preimage no liquidó.
    wallet.payImpl = async () => ({ invoice: { satoshi: 100 }, preimage: '', fees_paid: 0 });

    const { payViaNWC } = await loadMocks();
    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no_preimage');
  });

  it('pago REAL con preimage → ok:true (control positivo)', async () => {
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

  it('SIN VITE_NWC_URL → fallback simulado, y nunca llama a la wallet real', async () => {
    // Vaciar explícitamente: el dev tiene VITE_NWC_URL en .env.local; el test
    // debe ejercer el caso "sin wallet" con independencia de ese entorno.
    vi.stubEnv('VITE_NWC_URL', '');
    // Si algo llamara a la wallet real, fallaría el test.
    wallet.payImpl = vi.fn(() => { throw new Error('la wallet real no debe invocarse'); });

    const { payViaNWC, PAYMENTS_LIVE } = await loadMocks();
    expect(PAYMENTS_LIVE).toBe(false);

    const res = await payViaNWC('npub_demo_receptor', 0.1);
    expect(res.ok).toBe(true);
    expect(res.simulated).toBe(true);
    expect(wallet.payImpl).not.toHaveBeenCalled();
  });
});
