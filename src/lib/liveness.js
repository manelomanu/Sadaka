// ============================================================================
//  REAL LIVENESS — on-device, anti-bot. NOT a mock.
//
//  GUARANTEE (non-negotiable): all processing happens on the
//  device. MediaPipe FaceLandmarker runs in WASM INSIDE the page.
//  No video, image, landmark, embedding or biometric template ever
//  leaves the device. This function returns ONLY a boolean.
//
//  The only thing that travels over the network is the DOWNLOAD of static assets (WASM +
//  model) from a CDN — public files, not user data. The "nothing biometric is
//  transmitted" guarantee remains intact all the same.
//
//  Doctrine: liveness = anti-bot, not anti-deepfake. A simple challenge
//  (blink or turn) is enough; a virtual camera can beat it and that is acceptable.
//
//  This module is loaded LAZILY (dynamic import from mocks.js) so as not
//  to bloat the other screens on low-end devices: MediaPipe goes in its own chunk.
// ============================================================================

// Demo: assets via CDN (quick to deploy). Production/offline/censorship
// (Venezuela scenario): serve them yourself via these variables.
const WASM_BASE = import.meta.env?.VITE_MEDIAPIPE_WASM_BASE
  || 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm';
const MODEL_URL = import.meta.env?.VITE_MEDIAPIPE_MODEL_URL
  || 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// FaceMesh (MediaPipe) indices for the head turn.
const NOSE_TIP = 1, FACE_RIGHT = 234, FACE_LEFT = 454;

// Thresholds (anti-bot, generous for low-end devices and low light).
const BLINK_CLOSED = 0.55;   // eye closed (eyeBlink* blendshape)
const BLINK_OPEN   = 0.20;   // eye open confirmed
const TURN_RATIO   = 0.16;   // turn displacement, regardless of side
const DETECT_EVERY = 66;     // ms between inferences (~15 fps) — saves CPU

let _landmarkerPromise = null;

// Lazy, cached loading of the FaceLandmarker. GPU with CPU fallback.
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

// Head turn relative to the face itself (immune to where it sits in the frame).
// We return an unsigned magnitude: we accept a turn to either side (avoids the mirror
// bug and is easier for the person).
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
 * Runs a liveness challenge on a <video> that is already playing.
 * @returns {Promise<{ok: boolean, reason?: string}>}  ONLY a boolean (+reason).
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

      // Inference throttle + video with dimensions ready.
      if (now - lastDetect < DETECT_EVERY || !video.videoWidth) {
        raf = requestAnimationFrame(tick); return;
      }
      lastDetect = now;

      // VIDEO mode requires strictly increasing timestamps.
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
        if (blink < BLINK_OPEN) eyesOpenSeen = true;          // confirm eyes open first
        onProgress?.(eyesOpenSeen ? 0.6 : 0.25);
        if (eyesOpenSeen && blink > BLINK_CLOSED) return finish({ ok: true }); // open→closed = blink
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
