<script>
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { MOCK_EVENT, payViaNWC, PAYMENTS_LIVE } from '../lib/mocks.js';
  import { certifyClaim, settleClaim, USE_MOCK_ADJUDICATOR } from '../lib/adjudicator.js';

  // Sub-steps shown to the user (clear feedback).
  const stages = ['step_liveness', 'step_location', 'step_nullifier', 'step_payment'];
  let doneUpTo = 1; // liveness and location already done on previous screens

  onMount(run);

  async function run() {
    // 1-2 already verified (on-device liveness + location). Shown as done.
    doneUpTo = 2;

    // 3) Certification by the adjudicator: uniqueness (nullifier) + caps +
    //    anti-replay. In real mode: challenge → claim signature → /claim.
    const cert = await certifyClaim({ recipient: $flow.recipient, location: $flow.location });
    if (!cert.ok) { flow.go(STEP.FAILED, { failReason: cert.reason }); return; }
    doneUpTo = 3;
    flow.patch({ claimId: cert.claimId, nullifier: cert.nullifier });

    // 4) Payment over NWC (client, real if VITE_NWC_URL is set; see mocks.js).
    const pay = await payViaNWC(cert.destination, MOCK_EVENT.capFiatUsd);
    if (!pay.ok) {
      // Payment failed → the nullifier is released (retriable claim). PROTOCOL.md §6.
      await settleClaim({ claimId: cert.claimId, nullifier: cert.nullifier }, { success: false });
      flow.go(STEP.FAILED, { failReason: 'payment' });
      return;
    }
    // Preimage received → marks the nullifier SPENT and feeds the dashboard.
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
    Adjudicator: {USE_MOCK_ADJUDICATOR ? 'SIMULATED (mock)' : 'REAL (backend connected)'}.
    NWC payment: {PAYMENTS_LIVE ? 'REAL (Lightning)' : 'SIMULATED (no VITE_NWC_URL)'}.
    The payment marks the nullifier only with a preimage.
  </div>
</div>
