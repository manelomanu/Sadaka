<script>
  import { t, locale } from '../lib/i18n.js';
  import { flow, STEP } from '../lib/flow.js';

  const REASONS = {
    liveness:         { es: 'No pudimos confirmar que eres una persona.', en: 'We could not confirm you are a person.' },
    location:         { es: 'No estás dentro de la zona del evento.',      en: 'You are not inside the event zone.' },
    already_claimed:  { es: 'Ya se registró una solicitud desde este dispositivo para este evento.', en: 'A request was already made from this device for this event.' },
    already_pending:  { es: 'Ya hay una solicitud en curso desde este dispositivo. Espera a que termine antes de reintentar.', en: 'A request from this device is already in progress. Wait for it to finish before retrying.' },
    payment:          { es: 'El pago no se completó. Puedes reintentar.',  en: 'The payment did not complete. You can retry.' },
    // Rechazos del adjudicador (modo real).
    budget_exhausted: { es: 'El presupuesto de este evento se ha agotado por ahora.', en: "This event's budget is exhausted for now." },
    cell_cap_reached: { es: 'Se alcanzó el límite de solicitudes para tu zona.', en: 'The request limit for your zone has been reached.' },
    nonce_replayed:   { es: 'La solicitud caducó o ya se usó. Inténtalo de nuevo.', en: 'The request expired or was already used. Please try again.' },
    nonce_expired:    { es: 'La solicitud caducó. Inténtalo de nuevo.', en: 'The request expired. Please try again.' },
    bad_signature:    { es: 'No se pudo validar la solicitud. Inténtalo de nuevo.', en: 'Your request could not be validated. Please try again.' },
    window_closed:    { es: 'El periodo para solicitar ayuda de este evento está cerrado.', en: 'The claim window for this event is closed.' },
    event_revoked:    { es: 'Este evento ha sido pausado.', en: 'This event has been paused.' },
    adjudicator_unreachable: { es: 'No pudimos contactar con el servidor. Revisa tu conexión e inténtalo de nuevo.', en: 'We could not reach the server. Check your connection and try again.' },
    // Verificación de guardianes fallida (firma mala / firmante no-guardián / < umbral).
    // Falla en cerrado: no es reintentable, es una autorización en la que no confiamos.
    authorization_unverified: { es: 'No pudimos validar la autorización del evento (firmas de los responsables). Por seguridad, no continuamos.', en: 'We could not validate the event authorization (guardian signatures). For safety, we did not continue.' },
  };
  $: reason = REASONS[$flow.failReason] || { es: 'Error desconocido.', en: 'Unknown error.' };
  // Reintento inútil para límites de evento/zona, reclamo ya pagado, o uno ya en
  // curso (reintentar al instante solo re-choca con la reserva hasta que caduque).
  const NON_RETRIABLE = new Set(['already_claimed', 'already_pending', 'budget_exhausted', 'cell_cap_reached', 'window_closed', 'event_revoked', 'authorization_unverified']);
  $: canRetry = !NON_RETRIABLE.has($flow.failReason);
</script>

<div class="grow center">
  <div class="badge fail" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".6" fill="currentColor" stroke="none"/></svg>
  </div>
  <h2>{$t('failTitle')}</h2>
  <p class="lead">{reason[$locale]}</p>
</div>

{#if canRetry}
  <button on:click={() => flow.go(STEP.LIVENESS)}>{$t('retryAction')}</button>
{/if}
<button class="secondary" on:click={() => flow.reset()}>{$t('backAction')}</button>
