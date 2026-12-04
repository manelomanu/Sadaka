// ============================================================================
//  LIVENESS REAL — on-device, anti-bot. NO es un mock.
//
//  GARANTÍA (CLAUDE.md, no negociable): todo el procesamiento ocurre en el
//  dispositivo. MediaPipe FaceLandmarker corre en WASM DENTRO de la página.
//  Nunca sale del dispositivo ningún vídeo, imagen, landmark, embedding ni
//  plantilla biométrica. Esta función devuelve SOLO un booleano.
//
//  Lo único que viaja por la red es la DESCARGA de assets estáticos (WASM +
//  modelo) desde un CDN — ficheros públicos, no datos del usuario. La garantía
//  de "nada biométrico se transmite" se mantiene intacta igualmente.
//
//  Doctrina (CLAUDE.md): liveness = anti-bot, no anti-deepfake. Un reto simple
//  (parpadeo o giro) basta; una cámara virtual puede vencerlo y es aceptable.
//
//  Este módulo se carga de forma PEREZOSA (dynamic import desde mocks.js) para
//  no inflar el resto de pantallas en gama baja: MediaPipe va en su propio chunk.
// ============================================================================

// Demo: assets por CDN (rápido de desplegar). Producción/offline/censura
// (principio 6, escenario Venezuela): sírvelos tú mismo via estas variables.
const WASM_BASE = import.meta.env?.VITE_MEDIAPIPE_WASM_BASE
  || 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm';
const MODEL_URL = import.meta.env?.VITE_MEDIAPIPE_MODEL_URL
  || 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Índices de FaceMesh (MediaPipe) para el giro de cabeza.
const NOSE_TIP = 1, FACE_RIGHT = 234, FACE_LEFT = 454;

// Umbrales (anti-bot, holgados para gama baja y poca luz).
const BLINK_CLOSED = 0.55;   // ojo cerrado (blendshape eyeBlink*)
const BLINK_OPEN   = 0.20;   // ojo abierto confirmado
const TURN_RATIO   = 0.16;   // desplazamiento del giro, sin importar el lado
const DETECT_EVERY = 66;     // ms entre inferencias (~15 fps) — ahorra CPU

let _landmarkerPromise = null;

// Carga perezosa y cacheada del FaceLandmarker. GPU con fallback a CPU.
async function getLandmarker() {
  if (_landmarkerPromise) return _landmarkerPromise;
  _landmarkerPromise = (async () => {
    const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    const make = (delegate) => FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
    try {
      return await make('GPU');
    } catch (e) {
      console.warn('[liveness] GPU no disponible, usando CPU:', e);
      return await make('CPU');
    }
  })();
  return _landmarkerPromise;
}

function blendScore(blendshapes, name) {
  const cat = blendshapes?.categories?.find((c) => c.categoryName === name);
  return cat ? cat.score : 0;
}

// Giro de cabeza relativo a la propia cara (inmune a dónde esté en el encuadre).
// Devolvemos magnitud sin signo: aceptamos giro a cualquier lado (evita el bug
// de espejo y es más fácil para la persona).
function headTurnRatio(landmarks) {
  const nose = landmarks[NOSE_TIP];
  const r = landmarks[FACE_RIGHT];
  const l = landmarks[FACE_LEFT];
  const width = Math.abs(l.x - r.x) || 1e-6;
  const center = (l.x + r.x) / 2;
  return Math.abs(nose.x - center) / width;
}

function pickChallenge() {
  return Math.random() < 0.5 ? 'blink' : 'turn';
}

/**
 * Ejecuta un reto de liveness sobre un <video> ya reproduciéndose.
 * @returns {Promise<{ok: boolean, reason?: string}>}  SOLO un booleano (+motivo).
 *   reason: 'no_face' | 'timeout' | 'aborted'
 */
export async function runLiveness({ video, onPrompt, onProgress, signal, timeoutMs = 12000 } = {}) {
  const landmarker = await getLandmarker();
  const challenge = pickChallenge();
  onPrompt?.(challenge);

  const deadline = performance.now() + timeoutMs;
  let lastTs = -1, lastDetect = 0;
  let sawFace = false, eyesOpenSeen = false;

  return new Promise((resolve) => {
    let raf = 0;
    const onAbort = () => finish({ ok: false, reason: 'aborted' });
    function finish(result) {
      cancelAnimationFrame(raf);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    function tick() {
      if (signal?.aborted) return;
      const now = performance.now();
      if (now > deadline) return finish({ ok: false, reason: sawFace ? 'timeout' : 'no_face' });

      // Throttle de inferencia + vídeo con dimensiones listas.
      if (now - lastDetect < DETECT_EVERY || !video.videoWidth) {
        raf = requestAnimationFrame(tick); return;
      }
      lastDetect = now;

      // VIDEO mode exige timestamps estrictamente crecientes.
      let ts = now; if (ts <= lastTs) ts = lastTs + 1; lastTs = ts;

      let res;
      try { res = landmarker.detectForVideo(video, ts); }
      catch { raf = requestAnimationFrame(tick); return; }

      const face = res.faceLandmarks?.[0];
      if (!face) { onProgress?.(0); raf = requestAnimationFrame(tick); return; }
      sawFace = true;

      if (challenge === 'blink') {
        const bs = res.faceBlendshapes?.[0];
        const blink = Math.max(blendScore(bs, 'eyeBlinkLeft'), blendScore(bs, 'eyeBlinkRight'));
        if (blink < BLINK_OPEN) eyesOpenSeen = true;          // confirma ojos abiertos primero
        onProgress?.(eyesOpenSeen ? 0.6 : 0.25);
        if (eyesOpenSeen && blink > BLINK_CLOSED) return finish({ ok: true }); // abierto→cerrado = parpadeo
      } else {
        const ratio = headTurnRatio(face);
        onProgress?.(Math.min(1, ratio / TURN_RATIO));
        if (ratio > TURN_RATIO) return finish({ ok: true });
      }
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
  });
}
