// Regras do fluxo guiado — funções puras (sem DOM), testadas em tests.js.
// Todos os limiares ficam aqui para recalibrar com dados reais (CSV do "Modo pesquisa").

// ------------------------------------------------------------ confiança da medida
export const SNR_GOOD_DB = 5;       // ≥ isto: "Medida confiável"
export const SNR_FAIR_DB = 0;       // ≥ isto (e < SNR_GOOD_DB): "Medida razoável"; abaixo: "Sinal fraco"
export const MOTION_MAX = 0.25;     // movimento da cabeça (larguras de rosto por segundo) acima disto: "Muito movimento"
export const MOTION_TAU_SEC = 0.5;  // constante de tempo da média móvel exponencial do movimento

// ------------------------------------------------------------ enquadramento
// Tamanhos relativos ao MENOR lado do vídeo (vale para vídeo em pé ou deitado).
export const OVAL_W = 0.62;         // largura do contorno oval
export const OVAL_H = 0.84;         // altura do contorno oval
export const FACE_MIN = 0.28;       // largura do rosto abaixo disto: "Aproxime-se"
export const FACE_MAX = 0.72;       // largura do rosto acima disto: "Afaste-se"
export const CENTER_TOL = 0.35;     // centro do rosto fora desta fração dos semi-eixos do contorno: "Centralize"

// ------------------------------------------------------------ tempos do fluxo
export const FIT_HOLD_SEC = 1;      // rosto enquadrado por este tempo → começa a calibrar
export const FACE_LOST_SEC = 2;     // rosto ausente por este tempo → zera o buffer e volta a posicionar

/** Contorno oval em pixels do vídeo. */
export function ovalRect(vw, vh) {
  const m = Math.min(vw, vh);
  return { cx: vw / 2, cy: vh / 2, rx: (OVAL_W * m) / 2, ry: (OVAL_H * m) / 2 };
}

/**
 * Caixa do rosto em pixels: centro = centroide dos landmarks (menos ruidoso que o centro da caixa),
 * w/h = extensão dos landmarks.
 */
export function faceBox(landmarks, vw, vh) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0;
  for (const p of landmarks) {
    const x = p.x * vw, y = p.y * vh;
    sx += x; sy += y;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const n = landmarks.length;
  return { cx: sx / n, cy: sy / n, w: x1 - x0, h: y1 - y0 };
}

/**
 * O rosto está bem posicionado no contorno?
 * @returns {{ok: boolean, reason: 'ok'|'none'|'off'|'far'|'near', size: number, offset: number, box: object|null}}
 *   size = largura do rosto / menor lado; offset = distância do centro em unidades dos semi-eixos do contorno
 */
export function faceFit(landmarks, vw, vh) {
  if (!landmarks?.length || !vw || !vh) return { ok: false, reason: 'none', size: 0, offset: Infinity, box: null };
  const box = faceBox(landmarks, vw, vh);
  const o = ovalRect(vw, vh);
  const size = box.w / Math.min(vw, vh);
  const offset = Math.hypot((box.cx - o.cx) / o.rx, (box.cy - o.cy) / o.ry);
  let reason = 'ok';
  if (offset > CENTER_TOL) reason = 'off';
  else if (size < FACE_MIN) reason = 'far';
  else if (size > FACE_MAX) reason = 'near';
  return { ok: reason === 'ok', reason, size, offset, box };
}

/** Velocidade da cabeça (larguras de rosto por segundo), suavizada no tempo. */
export class MotionMeter {
  constructor(tauSec = MOTION_TAU_SEC) { this.tau = tauSec; this.reset(); }

  reset() { this.prev = null; this.value = 0; }

  /** @param {{cx:number, cy:number, w:number}|null} box  @param {number} tSec */
  push(box, tSec) {
    if (!box || !(box.w > 0)) { this.prev = null; return this.value; }
    const p = this.prev;
    if (p) {
      const dt = tSec - p.t;
      if (dt > 0 && dt < 1) {
        const speed = Math.hypot(box.cx - p.cx, box.cy - p.cy) / p.w / dt;
        const a = 1 - Math.exp(-dt / this.tau);
        this.value += a * (speed - this.value);
      }
    }
    this.prev = { cx: box.cx, cy: box.cy, w: box.w, t: tSec };
    return this.value;
  }
}

/**
 * Confiança em palavras. "Muito movimento" tem prioridade sobre o SNR.
 * @returns {{level: 'good'|'fair'|'bad'|'motion', text: string, reliable: boolean}}
 */
export function confidence(snrDb, motion = 0) {
  if (motion > MOTION_MAX) return { level: 'motion', text: 'Muito movimento', reliable: false };
  if (Number.isFinite(snrDb) && snrDb >= SNR_GOOD_DB) return { level: 'good', text: 'Medida confiável', reliable: true };
  if (Number.isFinite(snrDb) && snrDb >= SNR_FAIR_DB) return { level: 'fair', text: 'Medida razoável', reliable: false };
  return { level: 'bad', text: 'Sinal fraco: melhore a luz', reliable: false };
}

/** Acumula os BPMs confiáveis da sessão para o resumo final. */
export class SessionStats {
  constructor() { this.reset(); }

  reset() { this.sum = 0; this.n = 0; this.reliableSec = 0; }

  add(bpm, dtSec) {
    if (!Number.isFinite(bpm)) return;
    this.sum += bpm; this.n++; this.reliableSec += dtSec;
  }

  summary(durationSec) {
    return {
      meanBpm: this.n ? this.sum / this.n : null,
      samples: this.n,
      reliableSec: this.reliableSec,
      durationSec: Math.max(0, durationSec || 0),
    };
  }
}

/** 45 → "45 s"; 72 → "1 min 12 s"; 120 → "2 min". */
export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}
