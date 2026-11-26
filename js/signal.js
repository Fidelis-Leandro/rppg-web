// Processamento de sinal rPPG — sem dependências de DOM (roda no navegador e no Node).
// Pipeline (igual ao rppg/signal_processing.py da referência):
//   reamostragem uniforme -> método (GREEN/CHROM/POS) -> detrend linear -> passa-banda -> FFT -> BPM + SNR

export const FS = 30;              // Hz, taxa da grade uniforme
export const BAND = [0.7, 4.0];    // Hz (42–240 BPM)
export const FILTER_ORDER = 3;     // Butterworth; filtfilt dobra a ordem efetiva
export const BUFFER_SEC = 12;      // janela processada (10 s de análise + margem de transiente)
export const ANALYSIS_SEC = 10;    // janela do FFT
export const MIN_SEC = 5;          // mínimo de dados para estimar

const EPS = 1e-9;

// ---------------------------------------------------------------- utilitários

export function mean(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i];
  return x.length ? s / x.length : 0;
}

export function std(x) {
  const m = mean(x);
  let s = 0;
  for (let i = 0; i < x.length; i++) { const d = x[i] - m; s += d * d; }
  return x.length ? Math.sqrt(s / x.length) : 0;
}

export function standardize(x) {
  const m = mean(x), sd = std(x) + EPS;
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = (x[i] - m) / sd;
  return y;
}

// ---------------------------------------------------------------- reamostragem

/**
 * Reamostra séries com timestamps irregulares para uma grade uniforme (interpolação linear).
 * @param {ArrayLike<number>} tMs  timestamps em ms (crescentes)
 * @param {ArrayLike<number>[]} channels  lista de canais (ex.: [R, G, B]), mesmo tamanho de tMs
 * @param {number} fs  Hz
 * @returns {{t: Float64Array, x: Float64Array[]}|null}  t em segundos
 */
export function resampleUniform(tMs, channels, fs = FS) {
  // descarta amostras não finitas (frames sem rosto)
  const idx = [];
  for (let i = 0; i < tMs.length; i++) {
    let ok = Number.isFinite(tMs[i]);
    for (const c of channels) ok = ok && Number.isFinite(c[i]);
    if (ok) idx.push(i);
  }
  if (idx.length < 2) return null;
  const t0 = tMs[idx[0]] / 1000, t1 = tMs[idx[idx.length - 1]] / 1000;
  const n = Math.floor((t1 - t0) * fs) + 1;
  if (n < 2) return null;
  const t = new Float64Array(n);
  const out = channels.map(() => new Float64Array(n));
  let k = 0;
  for (let j = 0; j < n; j++) {
    const tj = t0 + j / fs;
    t[j] = tj;
    while (k < idx.length - 2 && tMs[idx[k + 1]] / 1000 < tj) k++;
    const ia = idx[k], ib = idx[k + 1];
    const ta = tMs[ia] / 1000, tb = tMs[ib] / 1000;
    const w = tb > ta ? Math.min(Math.max((tj - ta) / (tb - ta), 0), 1) : 0;
    for (let c = 0; c < channels.length; c++) {
      out[c][j] = channels[c][ia] + w * (channels[c][ib] - channels[c][ia]);
    }
  }
  return { t, x: out };
}

// ---------------------------------------------------------------- detrend

/** Remove a tendência linear por mínimos quadrados (equivale a scipy.signal.detrend type="linear"). */
export function detrend(x) {
  const n = x.length;
  const y = new Float64Array(n);
  if (n < 2) { y.set(x); return y; }
  const tm = (n - 1) / 2, xm = mean(x);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { const d = i - tm; num += d * (x[i] - xm); den += d * d; }
  const slope = num / den;
  for (let i = 0; i < n; i++) y[i] = x[i] - xm - slope * (i - tm);
  return y;
}

// ---------------------------------------------------------------- Butterworth (projeto em JS)

const C = {
  add: (a, b) => ({ re: a.re + b.re, im: a.im + b.im }),
  sub: (a, b) => ({ re: a.re - b.re, im: a.im - b.im }),
  mul: (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }),
  div: (a, b) => {
    const d = b.re * b.re + b.im * b.im;
    return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
  },
  scale: (a, k) => ({ re: a.re * k, im: a.im * k }),
  sqrt: (a) => {
    const r = Math.hypot(a.re, a.im);
    const re = Math.sqrt((r + a.re) / 2);
    const im = Math.sign(a.im || 1) * Math.sqrt(Math.max(r - a.re, 0) / 2);
    return { re, im };
  },
  abs: (a) => Math.hypot(a.re, a.im),
};

/**
 * Projeta um Butterworth passa-banda digital como seções de 2ª ordem (SOS).
 * Protótipo analógico -> transformação LP→BP -> bilinear com pré-distorção.
 * Cada seção: {b:[b0,b1,b2], a:[1,a1,a2]}. Total de `order` seções (filtro de ordem 2·order).
 */
export function butterBandpassSOS(order, lowHz, highHz, fs) {
  const nyq = fs / 2;
  highHz = Math.min(highHz, nyq * 0.99);
  const fs2 = 2 * fs;
  const w1 = fs2 * Math.tan(Math.PI * lowHz / fs);
  const w2 = fs2 * Math.tan(Math.PI * highHz / fs);
  const bw = w2 - w1, w0sq = w1 * w2;

  // polos analógicos do BP
  const sPoles = [];
  for (let k = 0; k < order; k++) {
    const th = Math.PI * (2 * k + order + 1) / (2 * order);
    const p = { re: Math.cos(th), im: Math.sin(th) };
    const pb = C.scale(p, bw);
    const disc = C.sqrt(C.sub(C.mul(pb, pb), { re: 4 * w0sq, im: 0 }));
    sPoles.push(C.scale(C.add(pb, disc), 0.5), C.scale(C.sub(pb, disc), 0.5));
  }
  // bilinear: z = (2fs + s) / (2fs - s)
  const zPoles = sPoles.map((s) => C.div({ re: fs2 + s.re, im: s.im }, { re: fs2 - s.re, im: -s.im }));

  // agrupa em pares conjugados (ou pares de polos reais)
  const tol = 1e-10;
  const cplx = zPoles.filter((p) => p.im > tol).sort((a, b) => C.abs(a) - C.abs(b));
  const reals = zPoles.filter((p) => Math.abs(p.im) <= tol).map((p) => p.re).sort((a, b) => a - b);
  const sos = [];
  for (const p of cplx) sos.push({ b: [1, 0, -1], a: [1, -2 * p.re, p.re * p.re + p.im * p.im] });
  for (let i = 0; i + 1 < reals.length; i += 2) {
    sos.push({ b: [1, 0, -1], a: [1, -(reals[i] + reals[i + 1]), reals[i] * reals[i + 1]] });
  }
  if (sos.length !== order) throw new Error('Butterworth: agrupamento de polos inesperado');

  // ganho unitário na frequência central (mapeada pela bilinear)
  const fc = (fs / Math.PI) * Math.atan(Math.sqrt(w0sq) / fs2);
  const g = sosGain(sos, fc, fs);
  sos[0].b = sos[0].b.map((v) => v / g);
  return sos;
}

/** |H(e^{jω})| de um filtro SOS na frequência f (Hz). */
export function sosGain(sos, f, fs) {
  const w = 2 * Math.PI * f / fs;
  const z1 = { re: Math.cos(-w), im: Math.sin(-w) };     // e^{-jω}
  const z2 = { re: Math.cos(-2 * w), im: Math.sin(-2 * w) };
  let h = { re: 1, im: 0 };
  for (const s of sos) {
    const num = C.add(C.add({ re: s.b[0], im: 0 }, C.scale(z1, s.b[1])), C.scale(z2, s.b[2]));
    const den = C.add(C.add({ re: 1, im: 0 }, C.scale(z1, s.a[1])), C.scale(z2, s.a[2]));
    h = C.mul(h, C.div(num, den));
  }
  return C.abs(h);
}

/** Estado inicial de regime (como scipy.signal.sosfilt_zi), para entrada degrau unitário. */
function sosfiltZi(sos) {
  const zi = [];
  let scale = 1;
  for (const s of sos) {
    const [b0, b1, b2] = s.b, [, a1, a2] = s.a;
    const g = (b0 + b1 + b2) / (1 + a1 + a2);      // ganho DC da seção
    const z2 = b2 - a2 * g;
    const z1 = b1 - a1 * g + z2;
    zi.push([z1 * scale, z2 * scale]);
    scale *= g;
  }
  return zi;
}

/** Filtra com SOS (forma direta II transposta). zi é modificado. */
export function sosfilt(sos, x, zi = null) {
  let y = Float64Array.from(x);
  sos.forEach((s, k) => {
    const [b0, b1, b2] = s.b, [, a1, a2] = s.a;
    let z1 = zi ? zi[k][0] : 0, z2 = zi ? zi[k][1] : 0;
    for (let i = 0; i < y.length; i++) {
      const xi = y[i];
      const yi = b0 * xi + z1;
      z1 = b1 * xi - a1 * yi + z2;
      z2 = b2 * xi - a2 * yi;
      y[i] = yi;
    }
  });
  return y;
}

/** Filtragem de fase zero (ida e volta), com padding por extensão ímpar — como scipy.signal.sosfiltfilt. */
export function sosfiltfilt(sos, x) {
  const n = x.length;
  const padlen = Math.min(3 * (2 * sos.length + 1), n - 1);
  if (n < 2) return Float64Array.from(x);
  const ext = new Float64Array(n + 2 * padlen);
  for (let i = 0; i < padlen; i++) ext[i] = 2 * x[0] - x[padlen - i];
  ext.set(x, padlen);
  for (let i = 0; i < padlen; i++) ext[n + padlen + i] = 2 * x[n - 1] - x[n - 2 - i];

  const zi0 = sosfiltZi(sos);
  const scaled = (v) => zi0.map(([a, b]) => [a * v, b * v]);
  let y = sosfilt(sos, ext, scaled(ext[0]));
  y.reverse();
  y = sosfilt(sos, y, scaled(y[0]));
  y.reverse();
  return y.slice(padlen, padlen + n);
}

const sosCache = new Map();
export function getBandpass(fs = FS, band = BAND, order = FILTER_ORDER) {
  const key = `${fs}|${band[0]}|${band[1]}|${order}`;
  if (!sosCache.has(key)) sosCache.set(key, butterBandpassSOS(order, band[0], band[1], fs));
  return sosCache.get(key);
}

/** Passa-banda Butterworth de fase zero (equivale ao bandpass() da referência). */
export function bandpass(x, fs = FS, band = BAND, order = FILTER_ORDER) {
  return sosfiltfilt(getBandpass(fs, band, order), x);
}

// ---------------------------------------------------------------- FFT

/** FFT radix-2 in-place (re/im Float64Array de tamanho potência de 2). */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

// ---------------------------------------------------------------- BPM e SNR

/**
 * Estima BPM pelo pico do espectro (Hann + zero-padding ≥ 8x) e SNR (pico ±0,1 Hz e 2º harmônico vs. resto da banda).
 * @returns {{bpm:number, snrDb:number, peakHz:number, freqs:Float64Array, power:Float64Array}|null}
 */
export function estimateBpm(pulse, fs = FS, band = BAND, nfftFactor = 8, tolHz = 0.1) {
  const n = pulse.length;
  if (n < 8) return null;
  const nfft = 2 ** Math.ceil(Math.log2(Math.max(n * nfftFactor, 256)));
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  const m = mean(pulse);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));   // np.hanning
    re[i] = (pulse[i] - m) * w;
  }
  fft(re, im);
  const nb = nfft / 2 + 1;
  const freqs = new Float64Array(nb), power = new Float64Array(nb);
  for (let k = 0; k < nb; k++) {
    freqs[k] = k * fs / nfft;
    power[k] = re[k] * re[k] + im[k] * im[k];
  }
  let best = -1;
  for (let k = 0; k < nb; k++) {
    if (freqs[k] >= band[0] && freqs[k] <= band[1] && (best < 0 || power[k] > power[best])) best = k;
  }
  if (best < 0) return null;
  // interpolação parabólica do pico (extra em relação à referência)
  let delta = 0;
  if (best > 0 && best < nb - 1) {
    const a = power[best - 1], b = power[best], c = power[best + 1];
    const den = a - 2 * b + c;
    if (den < 0) delta = Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
  }
  const peakHz = (best + delta) * fs / nfft;
  const snrDb = computeSnr(freqs, power, peakHz, band, tolHz);
  return { bpm: peakHz * 60, snrDb, peakHz, freqs, power };
}

export function computeSnr(freqs, power, peakHz, band = BAND, tolHz = 0.1) {
  let sig = 0, noise = 0;
  for (let k = 0; k < freqs.length; k++) {
    const f = freqs[k];
    if (f < band[0] || f > band[1]) continue;
    if (Math.abs(f - peakHz) <= tolHz || Math.abs(f - 2 * peakHz) <= tolHz) sig += power[k];
    else noise += power[k];
  }
  return 10 * Math.log10((sig + 1e-12) / (noise + 1e-12));
}

// ---------------------------------------------------------------- pipeline

/**
 * Processa a janela mais recente do buffer.
 * @param {{t:ArrayLike<number>, r:ArrayLike<number>, g:ArrayLike<number>, b:ArrayLike<number>}} s  t em ms
 * @param {(rgb: Float64Array[], fs:number)=>Float64Array} method
 * @returns {{t:Float64Array, pulse:Float64Array, est:object|null, fs:number}|null}
 */
export function processWindow(s, method, { fs = FS, band = BAND, analysisSec = ANALYSIS_SEC, minSec = MIN_SEC } = {}) {
  const rs = resampleUniform(s.t, [s.r, s.g, s.b], fs);
  if (!rs || rs.t.length < minSec * fs) return null;
  const raw = method(rs.x, fs);
  const pulse = bandpass(detrend(raw), fs, band);
  const nA = Math.min(pulse.length, Math.round(analysisSec * fs));
  const seg = pulse.slice(pulse.length - nA);
  const est = estimateBpm(seg, fs, band);
  return { t: rs.t, pulse, est, fs };
}

/** Mediana das últimas N estimativas com SNR acima do mínimo. */
export class BpmSmoother {
  constructor(n = 5, minSnrDb = 0) { this.n = n; this.minSnrDb = minSnrDb; this.vals = []; }
  push(est) {
    if (est && Number.isFinite(est.bpm) && est.snrDb >= this.minSnrDb) {
      this.vals.push(est.bpm);
      if (this.vals.length > this.n) this.vals.shift();
    }
    return this.value();
  }
  value() {
    if (!this.vals.length) return null;
    const v = [...this.vals].sort((a, b) => a - b);
    const h = v.length >> 1;
    return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
  }
  reset() { this.vals = []; }
}
