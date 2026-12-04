<script>
  import { onMount, onDestroy } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { fetchDashboard, USE_MOCK_ADJUDICATOR } from '../lib/adjudicator.js';

  // Refresco (casi) en tiempo real: sondea /dashboard/:id en intervalo mientras
  // la pantalla está montada. 4s es suficiente para "verlo moverse" sin castigar
  // la batería/el ancho de banda de gama baja (CLAUDE.md). Se pausa con la pestaña
  // oculta (visibilitychange) para no sondear en segundo plano.
  const POLL_MS = 4000;

  let d = null;
  let failed = false;
  let timer = null;

  async function load() {
    const r = await fetchDashboard(); // mock: contador en memoria · real: /dashboard/:id
    if (r) { d = r; failed = false; }
    else if (!d) { failed = true; } // solo falla si NUNCA hubo datos; si ya hay, se conserva lo último bueno
  }

  function start() { if (!timer) { load(); timer = setInterval(load, POLL_MS); } }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }
  function onVisibility() { if (document.hidden) stop(); else start(); }

  onMount(() => {
    start();
    document.addEventListener('visibilitychange', onVisibility);
  });
  onDestroy(() => {
    stop();
    document.removeEventListener('visibilitychange', onVisibility);
  });
</script>

<div class="grow">
  <h2>{$t('dashboardTitle')}</h2>

  {#if d}
    <div class="event-chip" style="margin-top:10px"><span class="dot"></span>{$t('dashLive')}</div>
    <div class="grid2" style="margin-top:16px">
      <div class="stat"><div class="n">${d.fundedUsd.toLocaleString()}</div><div class="l">{$t('dashFunded')}</div></div>
      <div class="stat"><div class="n">${d.paidUsd.toLocaleString()}</div><div class="l">{$t('dashPaid')}</div></div>
      <div class="stat"><div class="n">{d.paidClaims}</div><div class="l">{$t('dashClaims')}</div></div>
      <div class="stat"><div class="n">${d.remainingUsd.toLocaleString()}</div><div class="l">{$t('dashRemaining')}</div></div>
    </div>
    <p style="margin-top:14px">{d.paidSats.toLocaleString()} sats repartidos · 0% de comisión</p>
    <div class="mock" style="margin-top:12px">
      {#if USE_MOCK_ADJUDICATOR}
        MOCK · en real se deriva de los preimages públicos (verificable on-chain/Lightning).
      {:else}
        REAL · derivado de los reclamos pagados del adjudicador (payment_proof).
      {/if}
    </div>
  {:else if failed}
    <div class="notice danger" style="margin-top:16px">{$t('dashLoadError')}</div>
  {:else}
    <div class="steps" style="margin-top:16px"><div class="step"><span class="spin"></span><span>…</span></div></div>
  {/if}
</div>

<button class="secondary" on:click={() => flow.go(STEP.WELCOME)}>{$t('backAction')}</button>
