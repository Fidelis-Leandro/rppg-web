// Métodos de extração do pulso a partir das médias RGB da pele.
// Assinatura comum: metodo(rgb: [R, G, B] (Float64Array, já reamostrados), fs: number) -> Float64Array
// Sinal e escala da saída são irrelevantes — o que importa é a frequência dominante.

import { bandpass, standardize, mean, std } from './signal.js';

const EPS = 1e-9;
const WINDOW_SEC = 1.6;

function normalizeByMean(ch) {
  const m = mean(ch) || EPS;
  const out = new Float64Array(ch.length);
  for (let i = 0; i < ch.length; i++) out[i] = ch[i] / m;
  return out;
}

/** GREEN (Verkruysse 2008): só o canal verde, padronizado. Baseline sensível a luz e movimento. */
export function green(rgb, fs) {
  return standardize(rgb[1]);
}

/**
 * CHROM (de Haan & Jeanne, 2013).
 * X = 3Rn − 2Gn, Y = 1,5Rn + Gn − 1,5Bn (cancelam variação de intensidade).
 * O passa-banda é aplicado em X e Y sobre o buffer inteiro. Depois, em janelas de 1,6 s com Hann
 * e overlap-add de 50%, calcula α = σ(Xf)/σ(Yf) e acumula (Xf − αYf)·hann.
 */
export function chrom(rgb, fs) {
  const [rn, gn, bn] = rgb.map(normalizeByMean);
  const n = rn.length;
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = 3 * rn[i] - 2 * gn[i];
    y[i] = 1.5 * rn[i] + gn[i] - 1.5 * bn[i];
  }
  const xf = bandpass(x, fs), yf = bandpass(y, fs);

  let win = Math.max(2, Math.round(WINDOW_SEC * fs));
  if (win % 2) win++;                     // par -> hop exato de 50%
  if (n < win) {                          // buffer curto: α global
    const a = std(xf) / (std(yf) + EPS);
    const s = new Float64Array(n);
    for (let i = 0; i < n; i++) s[i] = xf[i] - a * yf[i];
    return standardize(s);
  }
  const hop = win / 2;
  const hann = new Float64Array(win);
  for (let k = 0; k < win; k++) hann[k] = 0.5 - 0.5 * Math.cos(2 * Math.PI * k / win); // periódica: soma constante com 50%

  const out = new Float64Array(n);
  const starts = [];
  for (let s0 = 0; s0 + win <= n; s0 += hop) starts.push(s0);
  if (starts[starts.length - 1] + win < n) starts.push(n - win);
  for (const s0 of starts) {
    const xs = xf.subarray(s0, s0 + win), ys = yf.subarray(s0, s0 + win);
    const a = std(xs) / (std(ys) + EPS);
    let m = 0;
    for (let k = 0; k < win; k++) m += xs[k] - a * ys[k];
    m /= win;
    for (let k = 0; k < win; k++) out[s0 + k] += (xs[k] - a * ys[k] - m) * hann[k];
  }
  return standardize(out);
}

/**
 * POS — Plane-Orthogonal-to-Skin (Wang et al., 2017).
 * Janelas de 1,6 s com passo de 1 amostra: normaliza pela média da janela, S1 = G − B, S2 = −2R + G + B,
 * h = S1 + (σ1/σ2)·S2, overlap-add de h − média(h).
 */
export function pos(rgb, fs) {
  const [R, G, B] = rgb;
  const n = R.length;
  let win = Math.max(2, Math.round(WINDOW_SEC * fs));
  if (n < win) win = n;
  const h = new Float64Array(n);
  const s1 = new Float64Array(win), s2 = new Float64Array(win);
  for (let st = 0; st + win <= n; st++) {
    let mr = 0, mg = 0, mb = 0;
    for (let k = 0; k < win; k++) { mr += R[st + k]; mg += G[st + k]; mb += B[st + k]; }
    mr = mr / win || EPS; mg = mg / win || EPS; mb = mb / win || EPS;
    for (let k = 0; k < win; k++) {
      const r = R[st + k] / mr, g = G[st + k] / mg, b = B[st + k] / mb;
      s1[k] = g - b;
      s2[k] = -2 * r + g + b;
    }
    const sigma = std(s1) / (std(s2) + EPS);
    let m = 0;
    for (let k = 0; k < win; k++) m += s1[k] + sigma * s2[k];
    m /= win;
    for (let k = 0; k < win; k++) h[st + k] += s1[k] + sigma * s2[k] - m;
  }
  return standardize(h);
}

export const METHODS = { green, chrom, pos };
export const METHOD_LABELS = { green: 'GREEN', chrom: 'CHROM', pos: 'POS' };
