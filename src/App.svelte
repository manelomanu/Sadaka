<script>
  import { locale, t } from './lib/i18n.js';
  import { flow, STEP } from './lib/flow.js';
  import Welcome from './screens/Welcome.svelte';
  import Liveness from './screens/Liveness.svelte';
  import Location from './screens/Location.svelte';
  import Verifying from './screens/Verifying.svelte';
  import Success from './screens/Success.svelte';
  import Failed from './screens/Failed.svelte';
  import Dashboard from './screens/Dashboard.svelte';
  import DemoControls from './screens/DemoControls.svelte';

  const screens = {
    [STEP.WELCOME]: Welcome,
    [STEP.LIVENESS]: Liveness,
    [STEP.LOCATION]: Location,
    [STEP.VERIFYING]: Verifying,
    [STEP.SUCCESS]: Success,
    [STEP.FAILED]: Failed,
    [STEP.DASHBOARD]: Dashboard,
  };
  $: Current = screens[$flow.step] || Welcome;
</script>

<div class="mock-banner">{$t('mockBanner')}</div>
<DemoControls />

<div class="screen">
  <div class="topbar">
    <div class="brand-row">
      <img class="logo" src="/icon.svg" alt="" />
      <strong>{$t('appName')}</strong>
    </div>
    <div class="lang">
      <button class:active={$locale === 'es'} on:click={() => locale.set('es')}>ES</button>
      <button class:active={$locale === 'en'} on:click={() => locale.set('en')}>EN</button>
    </div>
  </div>

  <svelte:component this={Current} />
</div>
