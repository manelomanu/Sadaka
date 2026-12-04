<script>
  import { onDestroy } from 'svelte';
  import { t } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';
  import { detectLiveness } from '../lib/mocks.js';

  let video;
  let phase = 'idle';        // idle | starting | running | error
  let promptKey = '';
  let progress = 0;
  let errorKey = '';
  let stream = null;
  let controller = null;

  async function start() {
    errorKey = ''; progress = 0; promptKey = '';
    phase = 'starting';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 } },
        audio: false,
      });
    } catch (e) {
      phase = 'error';
      errorKey = (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
        ? 'liveCamDenied' : 'liveCamUnavailable';
      return;
    }
    video.srcObject = stream;
    try { await video.play(); } catch { /* iOS: playsinline+muted */ }

    phase = 'running';
    controller = new AbortController();
    let res;
    try {
      res = await detectLiveness(video, {
        onPrompt: (c) => { promptKey = c === 'blink' ? 'liveBlink' : 'liveTurn'; },
        onProgress: (p) => { progress = p; },
        signal: controller.signal,
      });
    } catch (e) {
      console.error('[liveness]', e);
      cleanup(); phase = 'error'; errorKey = 'liveEngineError'; return;
    }
    cleanup();
    if (res.ok) flow.go(STEP.LOCATION);
    else if (res.reason === 'no_face') { phase = 'error'; errorKey = 'liveNoFace'; }
    else flow.go(STEP.FAILED, { failReason: 'liveness' });
  }

  function cleanup() {
    controller?.abort(); controller = null;
    if (stream) { stream.getTracks().forEach((tr) => tr.stop()); stream = null; }
    if (video) video.srcObject = null;
  }
  onDestroy(cleanup);
</script>

<div class="grow">
  <span class="eyebrow">{$t('stepWord')} 1 / 3</span>
  <h2>{$t('livenessTitle')}</h2>
  <p>{$t('livenessHint')}</p>

  <!-- Circular viewfinder with progress ring. Selfie mirror. -->
  <div class="live-stage">
    <div class="cam-ring" class:live={phase === 'running' || phase === 'starting'}>
      <svg class="ring" viewBox="0 0 120 120" aria-hidden="true">
        <circle class="ring-track" cx="60" cy="60" r="56"></circle>
        <circle class="ring-fill" cx="60" cy="60" r="56" style="stroke-dashoffset:{352 - 352 * progress}"></circle>
      </svg>
      <div class="cam-disc">
        <!-- svelte-ignore a11y-media-has-caption -->
        <video bind:this={video} class="cam" autoplay muted playsinline></video>
        {#if phase === 'starting'}
          <div class="cam-overlay"><span class="spin"></span></div>
        {/if}
      </div>
    </div>
    {#if phase === 'running'}
      <div class="cam-prompt">{promptKey ? $t(promptKey) : $t('liveStarting')}</div>
    {:else if phase === 'starting'}
      <div class="cam-prompt subtle">{$t('liveStarting')}</div>
    {/if}
  </div>

  {#if phase === 'error'}
    <div class="notice danger">{$t(errorKey)}</div>
  {:else}
    <p class="hint-note"><svg class="lock-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V8a5 5 0 0 1 10 0v2M6 10h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path></svg><span>{$t('liveOnDeviceNote')}</span></p>
  {/if}
</div>

{#if phase === 'idle'}
  <button on:click={start}>{$t('livenessAction')}</button>
{:else if phase === 'error'}
  <button on:click={start}>{$t('retryAction')}</button>
{:else}
  <button disabled>…</button>
{/if}
<button class="secondary" on:click={() => flow.go(STEP.WELCOME)}>{$t('backAction')}</button>
