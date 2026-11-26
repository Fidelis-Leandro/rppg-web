// Interface guiada: um estado por vez, indicador no topo, contorno oval, contagem, BPM e Modo pesquisa.
import { ROI_NAMES } from './roi.js';
import { ANALYSIS_SEC } from './signal.js';
import { ovalRect, formatDuration, SNR_GOOD_DB, SNR_FAIR_DB, MOTION_MAX } from './guide.js';

const WAVE_SEC = 6;
const $ = (id) => document.getElementById(id);

/** Texto e cor do indicador do topo em cada estado. */
const PILL = {
  inicio: ['Pronto para medir', 'idle'],
  abrindo: ['Preparando…', 'idle'],
  posicionar: ['Aguardando rosto', 'idle'],
  calibrar: ['Calibrando…', 'amber'],
  medindo: ['Medindo', 'green'],
  resumo: ['Medição encerrada', 'idle'],
  erro: ['Erro', 'red'],
};

/** Dica de posicionamento para cada resultado de faceFit(). */
const FIT_HINT = {
  none: ['Não encontramos seu rosto. Olhe para a câmera.', 'warn'],
  off: ['Mova o rosto para o meio do contorno.', 'warn'],
  far: ['Aproxime um pouco o rosto da câmera.', 'warn'],
  near: ['Afaste um pouco o rosto da câmera.', 'warn'],
  ok: ['Ótimo! Segure assim…', 'ok'],
};

export class UI {
  constructor() {
    this.el = {
      app: $('app'), pill: $('pill'), pillText: $('pill-text'),
      video: $('video'), overlay: $('overlay'), stage: $('stage'), openingText: $('opening-text'),
      notice: $('notice'), fitHint: $('fit-hint'), liveHint: $('live-hint'),
      ring: $('ring'), count: $('count'),
      reading: $('reading'), bpm: $('bpm'), conf: $('conf'), confText: $('conf-text'),
      wave: $('wave'), errorText: $('error-text'), message: $('message'),
      sumValue: $('sum-value'), sumBpm: $('sum-bpm'), sumEmpty: $('sum-empty'),
      sumDuration: $('sum-duration'), sumReliable: $('sum-reliable'),
      start: $('btn-start'), retry: $('btn-retry'), stop: $('btn-stop'), again: $('btn-again'), home: $('btn-home'),
      export: $('btn-export'), showRois: $('show-rois'),
      methods: document.querySelectorAll('input[name="method"]'),
    };
    this.shown = [...document.querySelectorAll('[data-show]')].map((node) => ({ node, states: node.dataset.show.split(/\s+/) }));
    this.cache = {};
    this.octx = this.el.overlay.getContext('2d');
    this.wctx = this.el.wave.getContext('2d');
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      wave: v('--wave'), grid: v('--grid'), green: v('--green'), red: v('--red'), gray: v('--gray'),
      forehead: v('--roi-forehead'), leftCheek: v('--roi-left'), rightCheek: v('--roi-right'),
    };
    $('explain-snr').textContent =
      `O quanto o pulso se destaca do ruído. Acima de ${SNR_GOOD_DB} dB é bom; abaixo de ${SNR_FAIR_DB} dB o sinal é fraco.`;
    $('explain-motion').textContent =
      `Quanto a cabeça se mexe, em larguras de rosto por segundo. Acima de ${fmtNum(MOTION_MAX, 2)} conta como "Muito movimento".`;
    new ResizeObserver(() => this.fitWave()).observe(this.el.wave);
    this.setState('inicio');
  }

  // ------------------------------------------------------------ eventos
  onStart(fn) { this.el.start.addEventListener('click', fn); this.el.retry.addEventListener('click', fn); this.el.again.addEventListener('click', fn); }
  onStop(fn) { this.el.stop.addEventListener('click', fn); }
  onHome(fn) { this.el.home.addEventListener('click', fn); }
  onExport(fn) { this.el.export.addEventListener('click', fn); }
  onMethod(fn) { this.el.methods.forEach((r) => r.addEventListener('change', () => r.checked && fn(r.value))); }
  get method() { return [...this.el.methods].find((r) => r.checked)?.value ?? 'pos'; }
  get showRois() { return this.el.showRois.checked; }

  // ------------------------------------------------------------ estados
  /** Mostra só os elementos do estado atual e atualiza o indicador do topo. */
  setState(state, { notice = '' } = {}) {
    this.state = state;
    this.el.app.dataset.state = state;
    for (const { node, states } of this.shown) node.hidden = !states.includes(state);
    const [text, tone] = PILL[state];
    this.setPill(text, tone);
    this.el.notice.textContent = notice;
    this.el.notice.hidden = !notice;
    this.cache = {};
    if (state === 'posicionar' || state === 'abrindo') this.setFit(null);
    if (state === 'calibrar') { this.setCalibration(ANALYSIS_SEC, 0); this.setLiveHint(''); }
    if (state === 'medindo') this.setReading(null, null);
    if (state === 'inicio' || state === 'resumo' || state === 'erro') {
      this.drawWave(null);
      this.octx.clearRect(0, 0, this.el.overlay.width, this.el.overlay.height);
    }
  }

  setPill(text, tone) {
    if (this.cache.pill === text + tone) return;
    this.cache.pill = text + tone;
    this.el.pillText.textContent = text;
    this.el.pill.dataset.tone = tone;
  }

  setOpening(text) { this.el.openingText.textContent = text; }

  showError(text) {
    this.el.errorText.textContent = text;
    this.setState('erro');
  }

  // ------------------------------------------------------------ posicionamento
  /** fit: resultado de faceFit() ou null (ainda sem quadro). */
  setFit(fit) {
    const [text, tone] = fit ? FIT_HINT[fit.reason] : ['', ''];
    if (this.cache.fit === text) return;
    this.cache.fit = text;
    this.el.fitHint.textContent = text;
    this.el.fitHint.dataset.tone = tone;
    if (fit?.ok) { this.el.notice.hidden = true; }
  }

  // ------------------------------------------------------------ calibração
  setCalibration(remainingSec, frac) {
    const n = Math.max(1, Math.ceil(remainingSec - 1e-6));
    if (this.cache.count !== n) {
      this.cache.count = n;
      this.el.count.textContent = n;
      this.setPill(`Calibrando ${n} s…`, 'amber');
    }
    this.el.ring.style.strokeDashoffset = String(100 - Math.round(Math.min(1, Math.max(0, frac)) * 100));
  }

  /** Dica durante calibração/medição (rosto fora do contorno, movimento…). */
  setLiveHint(text, tone = 'warn') {
    if (this.cache.liveHint === text) return;
    this.cache.liveHint = text;
    this.el.liveHint.textContent = text;
    this.el.liveHint.dataset.tone = tone;
  }

  // ------------------------------------------------------------ resultado ao vivo
  /** conf: resultado de confidence() ou null. */
  setReading(bpm, conf) {
    const ok = Number.isFinite(bpm);
    const shown = ok ? String(Math.round(bpm)) : '—';
    const level = conf?.level ?? 'bad';
    if (this.cache.bpm !== shown) {
      this.cache.bpm = shown;
      this.el.bpm.textContent = shown;
      this.el.reading.classList.toggle('no-beat', !ok);
      if (ok) this.el.reading.style.setProperty('--beat', `${(60 / Math.round(bpm)).toFixed(3)}s`);
    }
    if (this.cache.level !== level) {
      this.cache.level = level;
      this.el.reading.dataset.level = level;
      this.el.conf.dataset.level = level;
      this.el.confText.textContent = conf?.text ?? 'Analisando o sinal…';
    }
  }

  // ------------------------------------------------------------ resumo
  showSummary({ meanBpm, reliableSec, durationSec }) {
    const has = Number.isFinite(meanBpm);
    this.el.sumValue.hidden = !has;
    this.el.sumEmpty.hidden = has;
    this.el.sumBpm.textContent = has ? Math.round(meanBpm) : '—';
    this.el.sumDuration.textContent = formatDuration(durationSec);
    this.el.sumReliable.textContent = formatDuration(reliableSec);
    this.setState('resumo');
  }

  // ------------------------------------------------------------ mensagens / modo pesquisa
  message(text, tone = 'info') {
    const m = this.el.message;
    m.textContent = text || '';
    m.dataset.tone = tone;
    m.hidden = !text;
  }

  setStatus(key, text, tone = '') {
    const el = document.querySelector(`[data-status="${key}"]`);
    if (!el) return;
    el.textContent = text;
    el.dataset.tone = tone;
  }

  setExportEnabled(on, count = 0) {
    this.el.export.disabled = !on;
    this.el.export.textContent = on ? `Exportar CSV (${count} quadros)` : 'Exportar CSV';
  }

  // ------------------------------------------------------------ desenho
  /** Ajusta o palco e o overlay à resolução nativa do vídeo. */
  setVideoSize(w, h) {
    this.el.overlay.width = w;
    this.el.overlay.height = h;
    this.el.stage.style.setProperty('--ar', String(w / h));
  }

  /** Contorno oval (cinza sem rosto, vermelho fora/longe, verde bom) e, opcionalmente, as ROIs. */
  drawOverlay(fit, polys) {
    const c = this.octx, { width: w, height: h } = this.el.overlay;
    if (!w || !h) return;
    c.clearRect(0, 0, w, h);
    const o = ovalRect(w, h);
    const color = !fit || fit.reason === 'none' ? this.colors.gray : fit.ok ? this.colors.green : this.colors.red;

    // escurece fora do contorno para guiar o olhar
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.beginPath();
    c.rect(0, 0, w, h);
    c.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, Math.PI * 2);
    c.fill('evenodd');

    c.lineWidth = Math.max(3, Math.min(w, h) / 70);
    c.strokeStyle = color;
    c.beginPath();
    c.ellipse(o.cx, o.cy, o.rx, o.ry, 0, 0, Math.PI * 2);
    c.stroke();

    if (polys && this.showRois) {
      c.lineWidth = Math.max(1.5, w / 320);
      c.lineJoin = 'round';
      for (const name of ROI_NAMES) {
        const p = polys[name];
        c.beginPath();
        c.moveTo(p[0][0], p[0][1]);
        for (let i = 1; i < p.length; i++) c.lineTo(p[i][0], p[i][1]);
        c.closePath();
        c.strokeStyle = c.fillStyle = this.colors[name];
        c.globalAlpha = 0.2; c.fill();
        c.globalAlpha = 0.95; c.stroke();
      }
      c.globalAlpha = 1;
    }
  }

  fitWave() {
    const cv = this.el.wave, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (w && h && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
    this.drawWave(...(this.lastWave ?? [null]));
  }

  /** Desenha os últimos ~6 s do pulso filtrado (pulse = null limpa e deixa só a linha de base). */
  drawWave(pulse, fs = 30) {
    this.lastWave = pulse ? [pulse, fs] : null;
    const c = this.wctx, { width: w, height: h } = this.el.wave;
    c.clearRect(0, 0, w, h);
    c.strokeStyle = this.colors.grid;
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
    if (!pulse || pulse.length < 2) return;
    const full = Math.round(WAVE_SEC * fs);
    const n = Math.min(pulse.length, full);
    const seg = pulse.subarray ? pulse.subarray(pulse.length - n) : pulse.slice(-n);
    let peak = 1e-9;
    for (const v of seg) peak = Math.max(peak, Math.abs(v));
    const pad = h * 0.12, k = (h / 2 - pad) / peak;
    c.strokeStyle = this.colors.wave;
    c.lineWidth = Math.max(2.5, h / 45);
    c.lineJoin = c.lineCap = 'round';
    c.beginPath();
    const xStep = w / (full - 1), x0 = w - (n - 1) * xStep;
    for (let i = 0; i < n; i++) {
      const x = x0 + i * xStep, y = h / 2 - seg[i] * k;   // sinal/escala do pulso são arbitrários
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.stroke();
  }
}

export function fmtNum(v, d = 1) {
  return Number.isFinite(v) ? v.toFixed(d).replace('.', ',') : '—';
}
