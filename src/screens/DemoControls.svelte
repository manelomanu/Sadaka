<script>
  // DEMO control (STEP C, stage 2) — the demo's key shot.
  // Only visible in REAL mode (USE_MOCK_ADJUDICATOR=false): transport
  // degradation only makes sense against the real backend + relays. The toggle does not
  // switch mode by hand: it FORCES the HTTP failure and the app degrades by itself (§4).
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { httpBlocked, degraded, lastPath } from '../lib/transport.js';
  import { USE_MOCK_ADJUDICATOR, probeTransport } from '../lib/adjudicator.js';

  let busy = false;

  async function onToggle(e) {
    httpBlocked.set(e.target.checked);
    busy = true;
    await probeTransport(); // exercises discovery now → the label shows instantly
    busy = false;
  }

  // "Before" state of the demo: a probe on mount sets the chip ("direct HTTP") without
  // waiting for the location screen. Real mode only.
  onMount(() => { if (!USE_MOCK_ADJUDICATOR) probeTransport(); });
</script>

{#if !USE_MOCK_ADJUDICATOR}
  <div class="demo-bar" class:is-degraded={$degraded}>
    <div class="demo-row">
      <label class="switch">
        <input type="checkbox" checked={$httpBlocked} on:change={onToggle} />
        <span class="track"><span class="thumb"></span></span>
        <span class="switch-text">{$t('simulateBlock')}</span>
      </label>

      {#if $lastPath}
        <span class="transport-chip" class:relays={$lastPath === 'relays'}>
          {$t('transportLabel')}: {$lastPath === 'relays' ? $t('transportRelays') : $t('transportHttp')}
          {#if busy}…{/if}
        </span>
      {/if}
    </div>

    {#if $degraded}
      <div class="degraded-banner" role="status">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 3 2 20h20L12 3Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
          <path d="M12 10v4M12 17h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <span>{$t('degradedBanner')}</span>
      </div>
    {/if}
  </div>
{/if}
