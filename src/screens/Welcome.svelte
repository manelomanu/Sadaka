<script>
  import { t, locale } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { MOCK_EVENT } from '../lib/mocks.js';
  import { newRecipient } from '../lib/adjudicator.js';

  let starting = false;
  async function start() {
    if (starting) return;
    starting = true;
    try {
      // Generates the recipient's ephemeral Nostr key (real) or a simulated id (mock).
      const recipient = await newRecipient();
      flow.go(STEP.LIVENESS, { recipient });
    } finally {
      starting = false;
    }
  }
</script>

<div class="grow center hero">
  <span class="aura"></span>
  <div class="event-chip"><span class="dot"></span>{$t('eventActiveLabel')}: {MOCK_EVENT.name[$locale]}</div>
  <h1 style="margin-top:12px">{$t('appName')}</h1>
  <p class="lead">{$t('tagline')}</p>
  <h2 style="margin-top:14px">{$t('affected')}</h2>
</div>

<button on:click={start} disabled={starting}>{starting ? '…' : $t('claimNow')}</button>
<button class="secondary" on:click={() => flow.go(STEP.DASHBOARD)}>{$t('viewDashboard')}</button>
<p class="trust"><span class="dot"></span>{$t('trustLine')}</p>
