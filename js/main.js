// Orquestração: fluxo guiado (início → posicionar → calibrar → medindo → resumo)
// sobre câmera → rosto/ROIs → buffer → DSP. A captura e o processamento são os mesmos de antes.
import { openCamera, stopCamera, lockExposureAndWB, startFrameLoop } from './capture.js';
import { createLandmarker, roiPolygons, RoiSampler } from './roi.js';
import { METHODS } from './methods.js';
import { processWindow, BpmSmoother, BUFFER_SEC, ANALYSIS_SEC } from './signal.js';
import { faceFit, MotionMeter, confidence, SessionStats, FIT_HOLD_SEC, FACE_LOST_SEC } from './guide.js';
import { Recorder } from './recorder.js';
import { UI, fmtNum } from './ui.js';

const DETECT_WIDTH = 320;       // resolução do canvas que alimenta o FaceLandmarker
const DSP_INTERVAL_MS = 250;
const EXPOSURE_SETTLE_MS = 2000;
const SLOW_FRAME_MS = 28;       // acima disso, o landmarker passa a rodar a cada 2 frames
const FAST_FRAME_MS = 18;
const GPU_TOO_SLOW_MS = 150;    // watchdog: GPU mais lenta que isso cai para CPU
const WAVE_MIN_SEC = 2;         // a onda aparece com este tanto de dados, antes do BPM (que exige ANALYSIS_SEC)
const FACE_MISSING_HINT_MS = 400;

// "Modo pesquisa" (método, SNR, fps, exportar CSV…) fica oculto; aparece só com ?pesquisa=1 na URL.
const RESEARCH_PARAM = 'pesquisa';
const RESEARCH_ENABLED = new URLSearchParams(location.search).get(RESEARCH_PARAM) === '1';

const ui = new UI();
const recorder = new Recorder();
const sampler = new RoiSampler();
const smoother = new BpmSmoother(5, 0);
const motion = new MotionMeter();
const stats = new SessionStats();
const detectCanvas = document.createElement('canvas');
const detectCtx = detectCanvas.getContext('2d');

const st = {
  phase: 'inicio',              // inicio | abrindo | posicionar | calibrar | medindo | resumo | erro
  running: false, stream: null, track: null, loop: null, dspTimer: 0, lockTimer: 0, wakeLock: null,
  method: ui.method,
  buf: { t: [], r: [], g: [], b: [] },
  lastFaceTs: -Infinity,
  landmarks: null, frame: 0, detectEvery: 1, procEma: 0,
  fpsFrames: 0, fpsT0: 0,
  est: null, bpmShown: null,
  fit: null, fitSince: null, sessionStart: null,
};

let model = null;           // { landmarker, delegate }
let modelPromise = null;

// ?delegate=cpu força a CPU (útil para depurar aparelhos com WebGL problemático)
const PREFERRED_DELEGATE = new URLSearchParams(location.search).get('delegate')?.toUpperCase() === 'CPU' ? 'CPU' : 'GPU';

function loadModel() {
  ui.setStatus('model', 'carregando…');
  modelPromise = createLandmarker(PREFERRED_DELEGATE).then((m) => {
    model = m;
    ui.setStatus('model', `pronto (${m.delegate})`, m.delegate === 'GPU' ? 'ok' : 'warn');
    return m;
  }).catch((e) => {
    console.error(e);
    ui.setStatus('model', 'erro ao carregar', 'bad');
    modelPromise = null;
    throw e;
  });
  return modelPromise;
}

// ------------------------------------------------------------------ estados
function setPhase(phase, opts) {
  st.phase = phase;
  ui.setState(phase, opts);
}

const measuring = () => st.phase === 'calibrar' || st.phase === 'medindo';

function enterCalibration(ts) {
  clearBuffer();
  st.sessionStart ??= ts;
  setPhase('calibrar');
}

function backToPositioning(notice) {
  clearBuffer();
  st.fitSince = null;
  setPhase('posicionar', { notice });
}

// ------------------------------------------------------------------ buffer
function pushSample(t, rgb) {
  const b = st.buf;
  b.t.push(t); b.r.push(rgb[0]); b.g.push(rgb[1]); b.b.push(rgb[2]);
  const limit = t - (BUFFER_SEC + 0.5) * 1000;
  let drop = 0;
  while (drop < b.t.length && b.t[drop] < limit) drop++;
  if (drop > 30) for (const k of ['t', 'r', 'g', 'b']) b[k].splice(0, drop);
}

function clearBuffer() {
  for (const k of ['t', 'r', 'g', 'b']) st.buf[k] = [];
  smoother.reset();
  st.est = null; st.bpmShown = null;
}

/** Duração (s) coberta por amostras com rosto dentro do buffer. */
function faceSpanSec() {
  const { t, g } = st.buf;
  const tEnd = t[t.length - 1];
  let first = -1;
  for (let i = 0; i < t.length; i++) if (Number.isFinite(g[i]) && t[i] >= tEnd - BUFFER_SEC * 1000) { first = i; break; }
  return first < 0 ? 0 : (tEnd - t[first]) / 1000;
}

// ------------------------------------------------------------------ por frame
async function fallbackToCPU(err) {
  if (!model || model.delegate !== 'GPU' || st.fallingBack) return;
  st.fallingBack = true;
  console.warn('Erro no delegate GPU, recriando em CPU:', err);
  ui.setStatus('model', 'GPU falhou → CPU…', 'warn');
  const old = model;
  try {
    model = await createLandmarker('CPU');
    ui.setStatus('model', `pronto (CPU — ${err?.message?.startsWith('GPU lenta') ? 'GPU lenta' : 'GPU falhou'})`, 'warn');
  } catch (e) {
    console.error(e);
    ui.setStatus('model', 'erro ao recriar em CPU', 'bad');
  }
  try { if (old !== model) old.landmarker.close?.(); } catch { /* ignora */ }
  st.landmarks = null;
  st.fallingBack = false;
}

function onFrame(ts) {
  if (!st.running || !model || st.fallingBack) return;
  const t0 = performance.now();
  const video = ui.el.video;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;

  // 1) landmarks no canvas reduzido (com frame-skip adaptativo)
  if (st.frame % st.detectEvery === 0 || !st.landmarks) {
    const dh = Math.round(DETECT_WIDTH * vh / vw);
    if (detectCanvas.width !== DETECT_WIDTH || detectCanvas.height !== dh) {
      detectCanvas.width = DETECT_WIDTH; detectCanvas.height = dh;
    }
    detectCtx.drawImage(video, 0, 0, DETECT_WIDTH, dh);
    try {
      const res = model.landmarker.detectForVideo(detectCanvas, ts);
      st.landmarks = res.faceLandmarks?.[0] ?? null;
    } catch (e) {
      st.landmarks = null;
      fallbackToCPU(e);
      return;
    }
    // enquadramento e movimento só quando há detecção nova
    st.fit = faceFit(st.landmarks, vw, vh);
    motion.push(st.fit.box, ts / 1000);
  }
  st.frame++;

  // 2) ROIs convertidas para a resolução nativa e média RGB
  let sample = null, polys = null;
  if (st.landmarks) {
    polys = roiPolygons(st.landmarks, vw, vh);
    sample = sampler.sample(video, polys);
  }
  const face = !!sample && sample.n > 0;
  if (face) st.lastFaceTs = ts;
  pushSample(ts, face ? sample.rgb : [NaN, NaN, NaN]);
  recorder.push({ t: ts, face, sample, bpm: st.bpmShown, snrDb: st.est?.snrDb, method: st.method });
  ui.drawOverlay(st.fit, polys);

  // 3) posicionamento: rosto bom por FIT_HOLD_SEC → calibrar
  if (st.phase === 'posicionar') {
    if (st.fit?.ok) {
      st.fitSince ??= ts;
      if (ts - st.fitSince >= FIT_HOLD_SEC * 1000) enterCalibration(ts);
    } else {
      st.fitSince = null;
    }
    if (st.phase === 'posicionar') ui.setFit(st.fit);
  }

  // 4) desempenho
  const dt = performance.now() - t0;
  st.procEma = st.procEma ? 0.9 * st.procEma + 0.1 * dt : dt;
  // GPU emulada em software (ou driver ruim) "funciona" mas leva centenas de ms por frame → troca para CPU
  if (model.delegate === 'GPU' && st.frame >= 5 && st.procEma > GPU_TOO_SLOW_MS) {
    fallbackToCPU(new Error(`GPU lenta (${st.procEma.toFixed(0)} ms/frame)`)).then(() => { st.procEma = 0; st.frame = 0; });
    return;
  }
  if (st.detectEvery === 1 && st.procEma > SLOW_FRAME_MS) st.detectEvery = 2;
  else if (st.detectEvery === 2 && st.procEma < FAST_FRAME_MS) st.detectEvery = 1;

  st.fpsFrames++;
  if (ts - st.fpsT0 >= 1000) {
    const fps = st.fpsFrames * 1000 / (ts - st.fpsT0);
    ui.setStatus('fps', `${fmtNum(fps)} fps`, fps >= 20 ? 'ok' : fps >= 12 ? 'warn' : 'bad');
    ui.setStatus('frame', `${fmtNum(st.procEma)} ms` + (st.detectEvery > 1 ? ' · rosto a cada 2' : ''),
      st.procEma <= SLOW_FRAME_MS ? 'ok' : 'warn');
    ui.setStatus('fit', st.fit?.box
      ? `${Math.round(st.fit.size * 100)}% · centro ${fmtNum(st.fit.offset, 2)}` : 'sem rosto', st.fit?.ok ? 'ok' : 'warn');
    ui.setExportEnabled(true, recorder.length);
    st.fpsFrames = 0; st.fpsT0 = ts;
  }
}

// ------------------------------------------------------------------ DSP periódico
function liveHint(nowMs) {
  if (nowMs - st.lastFaceTs > FACE_MISSING_HINT_MS) return 'Não encontramos seu rosto. Volte para a frente da câmera.';
  if (st.fit && !st.fit.ok) return 'Volte para o centro do contorno.';
  if (confidence(NaN, motion.value).level === 'motion') return 'Fique parado e sem falar.';
  return '';
}

function dspTick() {
  if (!st.running) return;
  const nowMs = performance.now();
  ui.setStatus('motion', `${fmtNum(motion.value, 2)} rostos/s`, confidence(NaN, motion.value).level === 'motion' ? 'warn' : 'ok');

  if (measuring() && nowMs - st.lastFaceTs > FACE_LOST_SEC * 1000) {
    backToPositioning('Perdemos seu rosto. Centralize de novo para continuar a medição.');
    return;
  }
  if (!measuring() || !st.buf.t.length) return;

  const span = faceSpanSec();
  // minSec menor só antecipa a onda; com ≥ ANALYSIS_SEC de dados o resultado é idêntico ao padrão
  const res = span >= WAVE_MIN_SEC ? processWindow(st.buf, METHODS[st.method], { minSec: WAVE_MIN_SEC }) : null;
  ui.drawWave(res?.pulse ?? null, res?.fs ?? 30);
  ui.setLiveHint(liveHint(nowMs));

  if (st.phase === 'calibrar') {
    if (span < ANALYSIS_SEC || !res?.est) {
      ui.setCalibration(ANALYSIS_SEC - span, span / ANALYSIS_SEC);
      return;
    }
    setPhase('medindo');
    ui.setLiveHint(liveHint(nowMs));
  }
  if (!res?.est) return;

  st.est = res.est;
  st.bpmShown = smoother.push(res.est) ?? null;
  const conf = confidence(res.est.snrDb, motion.value);
  ui.setReading(st.bpmShown, conf);
  if (conf.reliable) stats.add(st.bpmShown, DSP_INTERVAL_MS / 1000);

  const snr = res.est.snrDb;
  ui.setStatus('snr', `${fmtNum(snr)} dB`, conf.level === 'good' ? 'ok' : snr >= 0 ? 'warn' : 'bad');
  ui.setStatus('raw', `${fmtNum(res.est.bpm)} BPM`);
}

// ------------------------------------------------------------------ iniciar / parar
async function start() {
  if (st.running) return;
  ui.message('');
  setPhase('abrindo');
  ui.setOpening('Abrindo câmera…');
  try {
    // getUserMedia primeiro, ainda dentro do gesto do usuário (iOS)
    const cam = await openCamera(ui.el.video);
    st.stream = cam.stream; st.track = cam.track;
    ui.setVideoSize(ui.el.video.videoWidth, ui.el.video.videoHeight);

    ui.setOpening('Preparando o detector de rosto…');
    if (!model) await (modelPromise ?? loadModel());

    clearBuffer();
    recorder.reset();
    motion.reset();
    stats.reset();
    Object.assign(st, { running: true, landmarks: null, frame: 0, detectEvery: 1, procEma: 0,
      fpsFrames: 0, fpsT0: performance.now(), lastFaceTs: performance.now(),
      fit: null, fitSince: null, sessionStart: null });
    st.loop = startFrameLoop(ui.el.video, onFrame);
    ui.setStatus('camera', `${ui.el.video.videoWidth}×${ui.el.video.videoHeight} · ${st.loop.mode}`, 'ok');
    st.dspTimer = setInterval(dspTick, DSP_INTERVAL_MS);
    setPhase('posicionar');

    ui.setStatus('exposure', 'aguardando…'); ui.setStatus('wb', 'aguardando…');
    st.lockTimer = setTimeout(async () => {
      if (!st.track) return;
      const r = await lockExposureAndWB(st.track);
      const tone = (v) => (v === 'travada' ? 'ok' : 'warn');
      const exp = Number.isFinite(r.settings.exposureTime) ? ` (${r.settings.exposureTime})` : '';
      const ct = Number.isFinite(r.settings.colorTemperature) ? ` (${r.settings.colorTemperature} K)` : '';
      ui.setStatus('exposure', r.exposure + (r.exposure === 'travada' ? exp : ''), tone(r.exposure));
      ui.setStatus('wb', r.wb + (r.wb === 'travada' ? ct : ''), tone(r.wb));
    }, EXPOSURE_SETTLE_MS);
    requestWakeLock();
  } catch (e) {
    console.error(e);
    stop();
    ui.showError(cameraErrorText(e));
    st.phase = 'erro';
  }
}

function stop() {
  st.running = false;
  st.loop?.stop(); st.loop = null;
  clearInterval(st.dspTimer); clearTimeout(st.lockTimer);
  stopCamera(st.stream); st.stream = null; st.track = null;
  ui.el.video.srcObject = null;
  st.wakeLock?.release?.().catch(() => {}); st.wakeLock = null;
  ui.setExportEnabled(recorder.length > 0, recorder.length);
  for (const k of ['exposure', 'wb', 'fps', 'frame', 'fit', 'motion']) ui.setStatus(k, '—');
}

/** Botão "Parar": encerra e mostra o resumo (média dos BPMs confiáveis e duração). */
function finish() {
  const end = performance.now();
  const duration = st.sessionStart === null ? 0 : (end - st.sessionStart) / 1000;
  stop();
  ui.showSummary(stats.summary(duration));
  st.phase = 'resumo';
}

function cameraErrorText(e) {
  switch (e?.name) {
    case 'NotAllowedError': return 'Permissão da câmera negada. Libere o acesso nas configurações do navegador e tente de novo.';
    case 'NotFoundError': return 'Nenhuma câmera encontrada.';
    case 'NotReadableError': return 'A câmera está em uso por outro aplicativo.';
    case 'OverconstrainedError': return 'A câmera não suporta a configuração pedida.';
    default: return `Erro: ${e?.message || e}`;
  }
}

async function requestWakeLock() {
  try { st.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* opcional */ }
}

// ------------------------------------------------------------------ eventos
ui.onStart(start);
ui.onStop(finish);
ui.onHome(() => { ui.message(''); setPhase('inicio'); });
ui.onMethod((m) => {
  st.method = m;
  smoother.reset();
  dspTick();
});
ui.onExport(async () => {
  try {
    const name = await recorder.export();
    if (name) ui.message(`CSV exportado: ${name}`, 'ok');
  } catch (e) { ui.message(`Falha ao exportar: ${e.message}`, 'bad'); }
});

document.addEventListener('visibilitychange', () => {
  if (!st.running) return;
  if (document.hidden) {
    clearBuffer();                // o vídeo para em segundo plano: evita interpolar a lacuna
  } else {
    st.lastFaceTs = performance.now();
    requestWakeLock();
    if (measuring()) backToPositioning('A medição foi pausada porque o app saiu da tela. Centralize o rosto para continuar.');
  }
});

document.getElementById('research').hidden = !RESEARCH_ENABLED;

if (!window.isSecureContext) {
  ui.message('A câmera só funciona em HTTPS ou em localhost.', 'bad');
}
// gancho de inspeção (console do navegador / testes automatizados)
window.rppgDebug = { state: st, recorder, stats, motion, ui, get model() { return model; } };

loadModel().catch(() => ui.message('Não foi possível carregar o detector de rosto (verifique a conexão).', 'bad'));
