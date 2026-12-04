<script>
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { proveLocation } from '../lib/location.js';

  let phase = 'idle';   // idle | checking | error
  let errorKey = '';

  async function run() {
    phase = 'checking'; errorKey = '';
    const res = await proveLocation();

    if (!res.ok) {
      // Permission denied / no signal / no support → clear message + retry
      // (we stay on the screen, the Liveness pattern).
      phase = 'error';
      errorKey = {
        permission_denied:   'locPermDenied',
        position_unavailable:'locUnavailable',
        timeout:             'locTimeout',
        unsupported:         'locUnsupported',
        geofence_unavailable:'locGeofenceUnavailable',
        authorization_unverified: 'locAuthUnverified',
      }[res.error] || 'locUnavailable';
      return;
    }

    // The check ran. Store ONLY boolean + coarse cell (never coords).
    if (res.insideGeofence) {
      flow.go(STEP.VERIFYING, { location: { insideGeofence: true, coarseCell: res.coarseCell } });
    } else {
      flow.go(STEP.FAILED, { failReason: 'location' }); // outside the zone → retriable
    }
  }
</script>

<div class="grow">
  <span class="eyebrow">{$t('stepWord')} 2 / 3</span>
  <h2>{$t('locationTitle')}</h2>
  <p>{$t('locationHint')}</p>

  {#if phase === 'error'}
    <div class="notice danger">{$t(errorKey)}</div>
  {:else}
    <p class="hint-note">📍 {$t('locationMinimizeNote')}</p>
  {/if}

  <!-- Honesty: what is best-effort in a PWA vs what native Android requires. -->
  <div class="mock">{$t('locationTierNote')}</div>
</div>

{#if phase === 'checking'}
  <button disabled>…</button>
{:else}
  <button on:click={run}>{phase === 'error' ? $t('retryAction') : $t('locationAction')}</button>
{/if}
<button class="secondary" on:click={() => flow.go(STEP.WELCOME)}>{$t('backAction')}</button>
