<script>
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { MOCK_EVENT, payViaNWC, PAYMENTS_LIVE } from '../lib/mocks.js';
  import { certifyClaim, settleClaim, USE_MOCK_ADJUDICATOR } from '../lib/adjudicator.js';

  // Subpasos mostrados al usuario (feedback claro, decisión #26).
  const stages = ['step_liveness', 'step_location', 'step_nullifier', 'step_payment'];
  let doneUpTo = 1; // liveness y location ya hechos en pantallas previas

  onMount(run);

  async function run() {
    // 1-2 ya verificados (liveness on-device + ubicación). Mostrados como hechos.
    doneUpTo = 2;

    // 3) Certificación por el adjudicador: unicidad (nullifier) + caps +
    //    anti-replay. En modo real: challenge → firma del reclamo → /claim.
    const cert = await certifyClaim({ recipient: $flow.recipient, location: $flow.location });
    if (!cert.ok) { flow.go(STEP.FAILED, { failReason: cert.reason }); return; }
    doneUpTo = 3;
    flow.patch({ claimId: cert.claimId, nullifier: cert.nullifier });

    // 4) Pago por NWC (cliente, real si hay VITE_NWC_URL; ver mocks.js).
    const pay = await payViaNWC(cert.destination, MOCK_EVENT.capFiatUsd);
    if (!pay.ok) {
      // Pago fallido → se libera el nullifier (reclamo reintentable). PROTOCOL.md §6.
      await settleClaim({ claimId: cert.claimId, nullifier: cert.nullifier }, { success: false });
      flow.go(STEP.FAILED, { failReason: 'payment' });
      return;
    }
    // Preimage recibido → marca el nullifier GASTADO y alimenta el dashboard.
    await settleClaim(
      { claimId: cert.claimId, nullifier: cert.nullifier },
      { success: true, preimage: pay.preimage, sats: pay.sats }
    );
    doneUpTo = 4;

    flow.go(STEP.SUCCESS, { payment: pay });
  }
</script>

<div class="grow">
  <span class="eyebrow">{$t('stepWord')} 3 / 3</span>
  <h2>{$t('verifying')}</h2>
  <div class="steps" style="margin-top:14px">
    {#each stages as s, i}
      <div class="step" class:done={i < doneUpTo}>
        {#if i < doneUpTo}<span class="check">✓</span>{:else}<span class="spin"></span>{/if}
        <span>{$t(s)}</span>
      </div>
    {/each}
  </div>
  <div class="mock" style="margin-top:18px">
    Adjudicador: {USE_MOCK_ADJUDICATOR ? 'SIMULADO (mock)' : 'REAL (backend conectado)'}.
    Pago NWC: {PAYMENTS_LIVE ? 'REAL (Lightning)' : 'SIMULADO (sin VITE_NWC_URL)'}.
    El pago marca el nullifier solo con preimage.
  </div>
</div>
