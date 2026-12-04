<script>
  // Control de DEMO (PASO C, etapa 2) — el "plano del vídeo" de HRF.
  // Solo visible en modo REAL (USE_MOCK_ADJUDICATOR=false): la degradación de
  // transporte solo tiene sentido contra el backend real + relays. El toggle no
  // cambia de modo a mano: FUERZA el fallo de HTTP y la app degrada sola (§4).
  import { onMount } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { httpBlocked, degraded, lastPath } from '../lib/transport.js';
  import { USE_MOCK_ADJUDICATOR, probeTransport } from '../lib/adjudicator.js';

  let busy = false;

  async function onToggle(e) {
    httpBlocked.set(e.target.checked);
    busy = true;
    await probeTransport(); // ejercita el descubrimiento ahora → el rótulo se ve al instante
    busy = false;
  }

  // Estado "antes" del vídeo: un probe al montar fija el chip ("HTTP directo") sin
  // esperar a la pantalla de ubicación. Solo en modo real.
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
