// Interface: BPM, qualidade, onda do pulso, overlay das ROIs, status e controles.
import { ROI_NAMES } from './roi.js';

// Limiares de qualidade pelo SNR (dB). Ajuste depois de analisar CSVs reais.
export const SNR_RED_BELOW = 0;
export const SNR_GREEN_FROM = 5;
const WAVE_SEC = 6;

const $ = (id) => document.getElementById(id);

export class UI {
  constructor() {
    this.el = {
      video: $('video'), overlay: $('overlay'), stage: $('stage'), placeholder: $('placeholder'),
      bpm: $('bpm'), quality: $('quality'), qualityText: $('quality-text'), snr: $('snr'),
      warmup: $('warmup'), warmupBar: $('warmup-bar'), wave: $('wave'),
      start: $('btn-start'), export: $('btn-export'), methods: document.querySelectorAll('input[name="method"]'),
      message: $('message'),
    };
    this.octx = this.el.overlay.getContext('2d');
    this.wctx = this.el.wave.getContext('2d');
    this.readColors();
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => this.readColors());
    new ResizeObserver(() => this.fitWave()).observe(this.el.wave);
    this.fitWave();
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    this.colors = {
      wave: v('--wave'), grid: v('--grid'),
      forehead: v('--roi-forehead'), leftCheek: v('--roi-left'), rightCheek: v('--roi-right'),
    };
  }

  // ------------------------------------------------------------ controles
  onStart(fn) { this.el.start.addEventListener('click', fn); }
  onExport(fn) { this.el.export.addEventListener('click', fn); }
  onMethod(fn) { this.el.methods.forEach((r) => r.addEventListener('change', () => r.checked && fn(r.value))); }
  get method() { return [...this.el.methods].find((r) => r.checked)?.value ?? 'pos'; }

  setRunning(running) {
    this.el.start.textContent = running ? 'Parar' : 'Iniciar';
    this.el.start.classList.toggle('is-stop', running);
    this.el.placeholder.hidden = running;
    if (!running) {
      this.setBpm(null);
      this.setQuality('idle');
      this.setWarmup(null);
      this.octx.clearRect(0, 0, this.el.overlay.width, this.el.overlay.height);
    }
  }

  setBusy(busy, label) {
    this.el.start.disabled = busy;
    if (label) this.el.start.textContent = label;
  }

  setExportEnabled(on, count = 0) {
    this.el.export.disabled = !on;
    this.el.export.textContent = on ? `Exportar CSV (${count})` : 'Exportar CSV';
  }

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

  // ------------------------------------------------------------ leitura
  setBpm(bpm) {
    this.el.bpm.textContent = Number.isFinite(bpm) ? Math.round(bpm) : '—';
  }

  /** state: 'idle' | 'warmup' | 'noface' | 'snr' */
  setQuality(state, snrDb) {
    const q = this.el.quality;
    let level = 'idle', text = 'Aguardando';
    if (state === 'warmup') { level = 'idle'; text = 'Calibrando…'; }
    else if (state === 'noface') { level = 'bad'; text = 'Rosto não detectado'; }
    else if (state === 'snr') {
      if (snrDb < SNR_RED_BELOW) { level = 'bad'; text = 'Sinal ruim'; }
      else if (snrDb < SNR_GREEN_FROM) { level = 'fair'; text = 'Sinal razoável'; }
      else { level = 'good'; text = 'Sinal bom'; }
    }
    q.dataset.level = level;
    this.el.qualityText.textContent = text;
    this.el.snr.textContent = state === 'snr' && Number.isFinite(snrDb) ? `SNR ${snrDb.toFixed(1)} dB` : '';
  }

  setWarmup(frac) {
    const on = frac !== null && frac < 1;
    this.el.warmup.hidden = !on;
    if (on) this.el.warmupBar.style.width = `${Math.round(Math.max(0, frac) * 100)}%`;
  }

  // ------------------------------------------------------------ desenho
  /** Ajusta o palco e o overlay à resolução nativa do vídeo. */
  setVideoSize(w, h) {
    this.el.overlay.width = w;
    this.el.overlay.height = h;
    this.el.stage.style.aspectRatio = `${w} / ${h}`;
  }

  drawOverlay(polys) {
    const c = this.octx, { width: w, height: h } = this.el.overlay;
    c.clearRect(0, 0, w, h);
    if (!polys) return;
    c.lineWidth = Math.max(1.5, w / 320);
    c.lineJoin = 'round';
    for (const name of ROI_NAMES) {
      const p = polys[name];
      c.beginPath();
      c.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) c.lineTo(p[i][0], p[i][1]);
      c.closePath();
      c.strokeStyle = this.colors[name];
      c.fillStyle = this.colors[name];
      c.globalAlpha = 0.18; c.fill();
      c.globalAlpha = 0.95; c.stroke();
    }
    c.globalAlpha = 1;
  }

  fitWave() {
    const cv = this.el.wave, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (w && h && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
    if (this.lastWave) this.drawWave(...this.lastWave);
  }

  /** Desenha os últimos ~6 s do pulso filtrado. */
  drawWave(pulse, fs) {
    this.lastWave = pulse ? [pulse, fs] : null;
    const c = this.wctx, { width: w, height: h } = this.el.wave;
    c.clearRect(0, 0, w, h);
    c.strokeStyle = this.colors.grid;
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
    if (!pulse || pulse.length < 2) return;
    const n = Math.min(pulse.length, Math.round(WAVE_SEC * fs));
    const seg = pulse.subarray ? pulse.subarray(pulse.length - n) : pulse.slice(-n);
    let peak = 1e-9;
    for (const v of seg) peak = Math.max(peak, Math.abs(v));
    const pad = h * 0.1, k = (h / 2 - pad) / peak;
    c.strokeStyle = this.colors.wave;
    c.lineWidth = Math.max(2, h / 60);
    c.lineJoin = 'round';
    c.beginPath();
    const xStep = w / (Math.round(WAVE_SEC * fs) - 1), x0 = w - (n - 1) * xStep;
    for (let i = 0; i < n; i++) {
      const x = x0 + i * xStep, y = h / 2 - seg[i] * k;   // pulso invertido não importa: escala/sinal são arbitrários
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.stroke();
  }
}
