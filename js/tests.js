// Testes sintéticos do DSP — sem câmera e sem DOM.
// Usados por tests.html (navegador) e tools/run-tests.mjs (Node, headless).

import {
  FS, BAND, getBandpass, sosGain, sosfiltfilt, resampleUniform, detrend,
  estimateBpm, processWindow, fft, BpmSmoother, BUFFER_SEC,
} from './signal.js';
import { METHODS } from './methods.js';
import {
  faceFit, MotionMeter, confidence, SessionStats, formatDuration, MOTION_MAX, SNR_GOOD_DB, SNR_FAIR_DB,
} from './guide.js';

/** 478 landmarks normalizados numa elipse de largura w (px) centrada em (cx, cy). */
function synthFace(cx, cy, w, vw, vh) {
  const pts = [];
  for (let i = 0; i < 478; i++) {
    const a = (2 * Math.PI * i) / 478;
    pts.push({ x: (cx + (w / 2) * Math.cos(a)) / vw, y: (cy + 0.65 * w * Math.sin(a)) / vh });
  }
  return pts;
}

// PRNG determinístico (mulberry32) + gaussiana (Box–Muller)
function rng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { u, n: () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()) };
}

const db = (g) => 20 * Math.log10(g);
const f2 = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : String(v));

/** Timestamps irregulares (~fps com jitter), em ms. */
function jitterTimes(sec, fps, jitterMs, r) {
  const t = [];
  let tt = 1000;
  while (tt < 1000 + sec * 1000) {
    t.push(tt);
    tt += 1000 / fps + (r.u() * 2 - 1) * jitterMs;
  }
  return t;
}

/**
 * Pele sintética: C_c(t) = base_c · (1 + A·k_c·p(t)) · (1 + m(t)) · (1 + d(t)) + ruído
 *   k = [0,33, 0,77, 0,53] (vetor de pulso padronizado da pele, de Haan 2013)
 *   m(t) = variação de iluminação comum aos 3 canais (dentro da banda), d(t) = deriva lenta
 */
function synthSkin({ sec = BUFFER_SEC, fps = 29, bpm = 72, A = 0.005, illumHz = 0, illumAmp = 0,
  drift = 0.05, noise = 0.05, seed = 1 } = {}) {
  const r = rng(seed);
  const t = jitterTimes(sec, fps, 8, r);
  const base = [180, 125, 100], k = [0.33, 0.77, 0.53];
  const fp = bpm / 60;
  const R = [], G = [], B = [];
  const T = sec;
  for (const tm of t) {
    const ts = (tm - 1000) / 1000;
    // pulso com forma não senoidal (fundamental + harmônico)
    const p = Math.sin(2 * Math.PI * fp * ts) + 0.3 * Math.sin(4 * Math.PI * fp * ts + 0.8);
    const m = illumAmp * Math.sin(2 * Math.PI * illumHz * ts);
    const d = drift * (ts / T);
    const ch = base.map((bc, c) => bc * (1 + A * k[c] * p) * (1 + m) * (1 + d) + noise * r.n());
    R.push(ch[0]); G.push(ch[1]); B.push(ch[2]);
  }
  return { t, r: R, g: G, b: B };
}

export function runTests() {
  const rows = [];
  const add = (name, expected, got, pass) => rows.push({ name, expected, got, pass: !!pass });
  const sos = getBandpass(FS, BAND, 3);

  // 1) Resposta do Butterworth (uma passada)
  {
    const g15 = sosGain(sos, 1.5, FS), g07 = sosGain(sos, 0.7, FS), g4 = sosGain(sos, 4.0, FS);
    add('Butterworth: ganho em 1,5 Hz', '≈ 0 dB (±0,5)', `${f2(db(g15))} dB`, Math.abs(db(g15)) < 0.5);
    add('Butterworth: −3 dB nas bordas (0,7 / 4 Hz)', '−3,0 ± 0,2 dB',
      `${f2(db(g07))} / ${f2(db(g4))} dB`, Math.abs(db(g07) + 3.01) < 0.2 && Math.abs(db(g4) + 3.01) < 0.2);
    const ff02 = 2 * db(sosGain(sos, 0.2, FS)), ff8 = 2 * db(sosGain(sos, 8, FS));
    add('Butterworth (filtfilt): rejeição 0,2 Hz e 8 Hz', '< −20 dB', `${f2(ff02, 1)} / ${f2(ff8, 1)} dB`, ff02 < -20 && ff8 < -20);
    const stable = sos.every((s) => Math.abs(s.a[2]) < 1 && Math.abs(s.a[1]) < 1 + s.a[2]);
    add('Butterworth: estabilidade (polos dentro do círculo)', 'estável', stable ? 'estável' : 'instável', stable);
  }

  // 2) filtfilt tem fase zero
  {
    const n = 360, x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * 1.5 * i / FS) + 0.5 + 0.02 * i;
    const y = sosfiltfilt(sos, x);
    let bestLag = 0, best = -Infinity;
    for (let lag = -5; lag <= 5; lag++) {
      let s = 0;
      for (let i = 60; i < n - 60; i++) s += y[i] * Math.sin(2 * Math.PI * 1.5 * (i + lag) / FS);
      if (s > best) { best = s; bestLag = lag; }
    }
    let amp = 0;
    for (let i = 60; i < n - 60; i++) amp = Math.max(amp, Math.abs(y[i]));
    add('filtfilt: atraso e amplitude (1,5 Hz)', 'atraso 0, amp. 1 ± 0,05', `atraso ${bestLag}, amp. ${f2(amp, 3)}`,
      bestLag === 0 && Math.abs(amp - 1) < 0.05);
  }

  // 3) FFT vs. DFT ingênua
  {
    const r = rng(7), n = 64;
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = r.n();
    const x = Float64Array.from(re);
    fft(re, im);
    let err = 0;
    for (let k = 0; k < n; k++) {
      let sr = 0, si = 0;
      for (let i = 0; i < n; i++) { sr += x[i] * Math.cos(-2 * Math.PI * k * i / n); si += x[i] * Math.sin(-2 * Math.PI * k * i / n); }
      err = Math.max(err, Math.hypot(sr - re[k], si - im[k]));
    }
    add('FFT radix-2 vs. DFT direta', 'erro < 1e-9', err.toExponential(1), err < 1e-9);
  }

  // 4) Reamostragem com timestamps irregulares
  {
    const r = rng(3);
    const t = jitterTimes(10, 30, 10, r);
    const x = t.map((tm) => Math.sin(2 * Math.PI * 1.2 * tm / 1000));
    const rs = resampleUniform(t, [x], 30);
    let se = 0;
    for (let i = 0; i < rs.t.length; i++) { const d = rs.x[0][i] - Math.sin(2 * Math.PI * 1.2 * rs.t[i]); se += d * d; }
    const rmse = Math.sqrt(se / rs.t.length);
    const dt = rs.t[1] - rs.t[0];
    add('Reamostragem (jitter ±10 ms → 30 Hz)', 'RMSE < 0,02, passo 1/30 s', `RMSE ${f2(rmse, 4)}, passo ${f2(dt * 1000, 2)} ms`,
      rmse < 0.02 && Math.abs(dt - 1 / 30) < 1e-9);
    const tNaN = t.slice(), xNaN = x.slice();
    xNaN[20] = NaN; xNaN[21] = NaN;
    const rs2 = resampleUniform(tNaN, [xNaN], 30);
    const finite = rs2.x[0].every(Number.isFinite);
    add('Reamostragem descarta NaN (frame sem rosto)', 'saída toda finita', finite ? 'finita' : 'com NaN', finite);
  }

  // 5) Detrend
  {
    const n = 300, x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = 5 + 0.3 * i + Math.sin(i / 3);
    const y = detrend(x);
    const a = y.slice(0, 50).reduce((s, v) => s + v, 0) / 50, b = y.slice(-50).reduce((s, v) => s + v, 0) / 50;
    add('Detrend linear', 'tendência residual < 0,1', f2(Math.abs(b - a), 4), Math.abs(b - a) < 0.1);
  }

  // 6) BPM com interpolação do pico
  {
    const n = 300, x = new Float64Array(n), fHz = 1.234;
    for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * fHz * i / FS);
    const e = estimateBpm(x, FS);
    add('BPM de senoide 1,234 Hz', `${f2(fHz * 60)} ± 0,3`, f2(e.bpm), Math.abs(e.bpm - fHz * 60) < 0.3);
  }

  // 7) SNR: sinal limpo vs. ruído puro
  {
    const r = rng(11), n = 300;
    const clean = new Float64Array(n), noise = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      clean[i] = Math.sin(2 * Math.PI * 1.2 * i / FS) + 0.2 * r.n();
      noise[i] = r.n();
    }
    const ec = estimateBpm(sosfiltfilt(sos, clean), FS), en = estimateBpm(sosfiltfilt(sos, noise), FS);
    add('SNR: senoide + ruído leve', '> 5 dB', `${f2(ec.snrDb, 1)} dB`, ec.snrDb > 5);
    add('SNR: só ruído branco', '< 0 dB', `${f2(en.snrDb, 1)} dB`, en.snrDb < 0);
  }

  // 8) Pele sintética limpa (sem interferência de luz): todos os métodos acertam
  {
    const s = synthSkin({ bpm: 72, seed: 21 });
    for (const [name, fn] of Object.entries(METHODS)) {
      const res = processWindow(s, fn);
      const bpm = res?.est?.bpm;
      add(`Pele sintética limpa, 72 BPM — ${name.toUpperCase()}`, '72 ± 1,5',
        `${f2(bpm, 1)} (SNR ${f2(res?.est?.snrDb, 1)} dB)`, Math.abs(bpm - 72) <= 1.5);
    }
  }

  // 9) Iluminação comum aos 3 canais, dentro da banda (1,7 Hz = 102 BPM, 4x maior que o pulso no G)
  {
    const s = synthSkin({ bpm: 72, illumHz: 1.7, illumAmp: 0.015, seed: 33 });
    const out = {};
    for (const [name, fn] of Object.entries(METHODS)) out[name] = processWindow(s, fn)?.est;
    for (const name of ['chrom', 'pos']) {
      add(`Iluminação 1,7 Hz comum ao RGB — ${name.toUpperCase()} acerta`, '72 ± 1,5',
        `${f2(out[name].bpm, 1)} (SNR ${f2(out[name].snrDb, 1)} dB)`, Math.abs(out[name].bpm - 72) <= 1.5);
    }
    add('Iluminação 1,7 Hz comum ao RGB — GREEN erra', 'erro > 10 BPM (pega ~102)',
      `${f2(out.green.bpm, 1)} (SNR ${f2(out.green.snrDb, 1)} dB)`, Math.abs(out.green.bpm - 72) > 10);
  }

  // 10) Varredura de BPM e fps baixo (pouca luz: ~15 fps)
  {
    let worst = 0;
    const cases = [];
    for (const bpm of [50, 65, 90, 120, 150]) {
      const s = synthSkin({ bpm, fps: 15, seed: bpm });
      for (const fn of [METHODS.chrom, METHODS.pos]) {
        const e = processWindow(s, fn)?.est;
        const err = Math.abs((e?.bpm ?? NaN) - bpm);
        worst = Math.max(worst, Number.isFinite(err) ? err : Infinity);
      }
      cases.push(bpm);
    }
    add(`CHROM/POS a 15 fps, BPM ${cases.join('/')}`, 'erro máx. ≤ 2', `erro máx. ${f2(worst, 2)}`, worst <= 2);
  }

  // 11) Suavizador (mediana, ignora SNR baixo)
  {
    const sm = new BpmSmoother(5, 0);
    [70, 72, 200, 71, 73].forEach((b) => sm.push({ bpm: b, snrDb: 3 }));
    sm.push({ bpm: 30, snrDb: -5 });
    add('Suavizador: mediana e descarte de SNR < 0', '72', f2(sm.value(), 0), sm.value() === 72);
  }

  // ---------------------------------------------------------------- fluxo guiado (guide.js)

  // 12) Enquadramento do rosto
  {
    const VW = 640, VH = 480, m = Math.min(VW, VH);
    const ok = faceFit(synthFace(VW / 2, VH / 2, 0.5 * m, VW, VH), VW, VH);
    add('Enquadramento: rosto centralizado, tamanho bom', 'ok', ok.reason, ok.ok && ok.reason === 'ok');
    const far = faceFit(synthFace(VW / 2, VH / 2, 0.2 * m, VW, VH), VW, VH).reason;
    const near = faceFit(synthFace(VW / 2, VH / 2, 0.85 * m, VW, VH), VW, VH).reason;
    const off = faceFit(synthFace(VW * 0.8, VH / 2, 0.5 * m, VW, VH), VW, VH).reason;
    const none = faceFit(null, VW, VH).reason;
    add('Enquadramento: longe / perto / fora do centro / sem rosto', 'far / near / off / none',
      `${far} / ${near} / ${off} / ${none}`, far === 'far' && near === 'near' && off === 'off' && none === 'none');
    const portrait = faceFit(synthFace(240, 320, 0.5 * 480, 480, 640), 480, 640);
    add('Enquadramento: vídeo em pé (480×640)', 'ok', portrait.reason, portrait.ok);
  }

  // 13) Medidor de movimento
  {
    const r = rng(5);
    const still = new MotionMeter(), moving = new MotionMeter();
    for (let i = 0; i < 90; i++) {
      const t = i / 30;
      still.push({ cx: 320 + r.n() * 0.3, cy: 240 + r.n() * 0.3, w: 200 }, t);           // jitter de ~0,3 px
      moving.push({ cx: 320 + 100 * Math.sin(2 * Math.PI * 0.5 * t), cy: 240, w: 200 }, t); // balança a cabeça
    }
    add('Movimento: parado (jitter) vs. balançando a cabeça', `< ${MOTION_MAX} / > ${MOTION_MAX}`,
      `${f2(still.value, 3)} / ${f2(moving.value, 3)}`, still.value < MOTION_MAX && moving.value > MOTION_MAX);
  }

  // 14) Confiança em palavras (3 níveis + movimento com prioridade)
  {
    const lv = [SNR_GOOD_DB, SNR_GOOD_DB - 0.01, SNR_FAIR_DB, SNR_FAIR_DB - 0.01, NaN].map((s) => confidence(s, 0).level);
    add('Confiança: limiares de SNR (5 / 4,99 / 0 / −0,01 / NaN)', 'good / fair / fair / bad / bad',
      lv.join(' / '), lv.join() === 'good,fair,fair,bad,bad');
    const c = confidence(15, MOTION_MAX * 2);
    add('Confiança: movimento tem prioridade sobre SNR alto', 'motion ("Muito movimento")',
      `${c.level} ("${c.text}")`, c.level === 'motion' && c.text === 'Muito movimento' && !c.reliable);
  }

  // 15) Resumo da sessão e formatação da duração
  {
    const s = new SessionStats();
    [70, 72, 74].forEach((b) => s.add(b, 0.25));
    s.add(NaN, 0.25);
    const sum = s.summary(72), empty = new SessionStats().summary(30);
    add('Resumo: média dos BPMs confiáveis', 'média 72, 0,75 s confiáveis, vazio → null',
      `média ${f2(sum.meanBpm, 1)}, ${f2(sum.reliableSec)} s, vazio → ${empty.meanBpm}`,
      sum.meanBpm === 72 && Math.abs(sum.reliableSec - 0.75) < 1e-9 && empty.meanBpm === null);
    const d = [45, 72, 120].map(formatDuration);
    add('Duração por extenso', '45 s / 1 min 12 s / 2 min', d.join(' / '), d.join('|') === '45 s|1 min 12 s|2 min');
  }

  return rows;
}
