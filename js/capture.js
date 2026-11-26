// Captura: câmera frontal, trava de exposição/balanço de branco e loop de frames.

/** Abre a câmera frontal. Deve ser chamado a partir de um clique (exigência do iOS). */
export async function openCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Este navegador não dá acesso à câmera (é preciso HTTPS ou localhost).');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'user',
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30 },
    },
  });
  video.setAttribute('playsinline', '');
  video.muted = true;
  video.srcObject = stream;
  await new Promise((res) => {
    if (video.readyState >= 1 && video.videoWidth) res();
    else video.addEventListener('loadedmetadata', res, { once: true });
  });
  await video.play();
  const track = stream.getVideoTracks()[0];
  return { stream, track };
}

export function stopCamera(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}

/**
 * Tenta travar um controle (exposição ou balanço de branco) no valor atual.
 * Lê o valor corrente em getSettings() e o aplica junto com o modo "manual",
 * para a imagem não escurecer nem estourar. Em falha, volta para "continuous".
 * @returns {Promise<'travada'|'não suportado'>}
 */
async function lockControl(track, modeKey, valueKey) {
  const caps = track.getCapabilities?.() ?? {};
  const modes = caps[modeKey];
  if (!Array.isArray(modes) || !modes.includes('manual')) return 'não suportado';
  const settings = track.getSettings?.() ?? {};
  const c = { [modeKey]: 'manual' };
  if (Number.isFinite(settings[valueKey]) && caps[valueKey]) c[valueKey] = settings[valueKey];
  try {
    await track.applyConstraints({ advanced: [c] });
    // `advanced` não rejeita restrições impossíveis — confere o resultado
    if (track.getSettings()[modeKey] !== 'manual') throw new Error('ignorado pelo navegador');
    return 'travada';
  } catch (e) {
    try {
      if (modes.includes('continuous')) await track.applyConstraints({ advanced: [{ [modeKey]: 'continuous' }] });
    } catch { /* ignora */ }
    return 'não suportado';
  }
}

/** Trava exposição e balanço de branco quando o navegador permite (Android Chrome; iOS não). */
export async function lockExposureAndWB(track) {
  const exposure = await lockControl(track, 'exposureMode', 'exposureTime');
  const wb = await lockControl(track, 'whiteBalanceMode', 'colorTemperature');
  return { exposure, wb, settings: track.getSettings?.() ?? {} };
}

/**
 * Chama onFrame(ts) uma vez por frame NOVO da câmera.
 * Usa requestVideoFrameCallback quando existe; senão requestAnimationFrame + mudança de currentTime.
 * ts está na base de performance.now() e é estritamente crescente.
 * @returns {{stop: () => void, mode: string}}
 */
export function startFrameLoop(video, onFrame) {
  let running = true, lastTs = -Infinity, handle = 0;
  const mono = (t) => {
    const ts = t > lastTs ? t : lastTs + 1;
    lastTs = ts;
    return ts;
  };

  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const cb = (now, meta) => {
      if (!running) return;
      // captureTime está na mesma base de performance.now(); usa só se for plausível
      const pn = performance.now();
      const ct = meta?.captureTime;
      const t = Number.isFinite(ct) && Math.abs(ct - pn) < 1000 ? ct : pn;
      try { onFrame(mono(t)); } finally { if (running) handle = video.requestVideoFrameCallback(cb); }
    };
    handle = video.requestVideoFrameCallback(cb);
    return {
      mode: 'requestVideoFrameCallback',
      stop() { running = false; video.cancelVideoFrameCallback?.(handle); },
    };
  }

  let lastVideoTime = -1;
  const loop = () => {
    if (!running) return;
    if (video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      try { onFrame(mono(performance.now())); } catch (e) { console.error(e); }
    }
    handle = requestAnimationFrame(loop);
  };
  handle = requestAnimationFrame(loop);
  return { mode: 'requestAnimationFrame', stop() { running = false; cancelAnimationFrame(handle); } };
}
