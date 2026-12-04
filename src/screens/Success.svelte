<script>
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  $: pay = $flow.payment;
</script>

<div class="grow center hero">
  <span class="aura"></span>
  <div class="badge success" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>
  </div>
  <h2>{$t('successTitle')}</h2>
  <p class="lead">{$t('successBody')}</p>
</div>

<div class="card">
  <div class="kv">
    <span class="k">{$t('amountLabel')}</span>
    <span class="v">{pay ? pay.sats.toLocaleString() : '—'} sats · ~${pay ? pay.fiatUsd : '—'}</span>
  </div>
  <div>
    <div class="k" style="margin-bottom:6px;color:var(--muted);font-size:.9rem">{$t('preimageLabel')}</div>
    <div class="mono">{pay ? pay.preimage : '—'}</div>
    {#if pay && pay.simulated}
      <div class="mock" style="margin-top:8px">MOCK · SIMULATED preimage (no VITE_NWC_URL) — not a real payment.</div>
    {/if}
  </div>
</div>

<button on:click={() => flow.reset()}>{$t('doneAction')}</button>
<button class="secondary" on:click={() => flow.go(STEP.DASHBOARD)}>{$t('viewDashboard')}</button>
