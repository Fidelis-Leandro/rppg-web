// Rosto (MediaPipe FaceLandmarker) e ROIs: testa e bochechas.
// Índices do mesh de 478 pontos — os mesmos de rppg/roi.py (AndreAzevedoCoder/heartbeat).

const MP_VERSION = '0.10.14';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

/** Polígonos ordenados (contorno). "Esquerda/direita" = lado da imagem, não espelhada. */
export const ROI_LANDMARKS = {
  forehead: [10, 338, 297, 332, 284, 300, 293, 334, 296, 336, 9, 107, 66, 105, 63, 70, 54, 103, 67, 109],
  leftCheek: [117, 118, 119, 100, 142, 203, 205, 187, 147, 123],
  rightCheek: [346, 347, 348, 329, 371, 423, 425, 411, 376, 352],
};
export const ROI_NAMES = ['forehead', 'leftCheek', 'rightCheek'];
export const ROI_LABELS = { forehead: 'testa', leftCheek: 'bochE', rightCheek: 'bochD' };
// cor de cada ROI na máscara (um canal por ROI) — bordas suavizadas são limiarizadas em 128
const MASK_CHANNEL = { forehead: 0, leftCheek: 1, rightCheek: 2 };
const MASK_FILL = { forehead: 'rgb(255,0,0)', leftCheek: 'rgb(0,255,0)', rightCheek: 'rgb(0,0,255)' };
export const MIN_ROI_PIXELS = 80;   // ROI menor que isso (ex.: testa coberta) é descartada no frame

let visionModule = null;

/**
 * Cria o FaceLandmarker em modo VIDEO. Tenta GPU e cai para CPU se falhar.
 * @returns {Promise<{landmarker: any, delegate: 'GPU'|'CPU'}>}
 */
export async function createLandmarker(preferred = 'GPU') {
  visionModule ??= await import(`${MP_BASE}/vision_bundle.mjs`);
  const { FaceLandmarker, FilesetResolver } = visionModule;
  const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  const make = (delegate) => FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
  if (preferred === 'GPU') {
    try {
      return { landmarker: await make('GPU'), delegate: 'GPU' };
    } catch (e) {
      console.warn('FaceLandmarker GPU falhou, usando CPU:', e);
    }
  }
  return { landmarker: await make('CPU'), delegate: 'CPU' };
}

/** Converte landmarks normalizados em polígonos na resolução (w, h). */
export function roiPolygons(landmarks, w, h) {
  const polys = {};
  for (const name of ROI_NAMES) {
    polys[name] = ROI_LANDMARKS[name].map((i) => [landmarks[i].x * w, landmarks[i].y * h]);
  }
  return polys;
}

/**
 * Amostra a média RGB dentro das ROIs na resolução NATIVA do vídeo.
 * O frame é desenhado num canvas do tamanho do vídeo, a máscara (um canal por ROI) num segundo canvas,
 * e só o bounding box das ROIs é lido com getImageData.
 */
export class RoiSampler {
  constructor() {
    this.frame = document.createElement('canvas');
    this.mask = document.createElement('canvas');
    this.fctx = this.frame.getContext('2d', { willReadFrequently: true });
    this.mctx = this.mask.getContext('2d', { willReadFrequently: true });
  }

  resize(w, h) {
    if (this.frame.width !== w || this.frame.height !== h) {
      this.frame.width = this.mask.width = w;
      this.frame.height = this.mask.height = h;
    }
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {Record<string, number[][]>} polys  polígonos em pixels nativos
   * @returns {{rgb: number[], n: number, perRoi: Record<string, {rgb:number[], n:number}>}}
   */
  sample(video, polys) {
    const w = video.videoWidth, h = video.videoHeight;
    this.resize(w, h);

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const name of ROI_NAMES) for (const [x, y] of polys[name]) {
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
    const bw = x1 - x0, bh = y1 - y0;
    const empty = { rgb: [NaN, NaN, NaN], n: 0 };
    if (bw <= 0 || bh <= 0) {
      return { rgb: [NaN, NaN, NaN], n: 0, perRoi: Object.fromEntries(ROI_NAMES.map((k) => [k, empty])) };
    }

    // máscara
    const m = this.mctx;
    m.clearRect(0, 0, w, h);
    for (const name of ROI_NAMES) {
      const p = polys[name];
      m.beginPath();
      m.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) m.lineTo(p[i][0], p[i][1]);
      m.closePath();
      m.fillStyle = MASK_FILL[name];
      m.fill();
    }
    // frame em resolução cheia (só o bounding box é lido)
    this.fctx.drawImage(video, 0, 0, w, h);
    const fd = this.fctx.getImageData(x0, y0, bw, bh).data;
    const md = m.getImageData(x0, y0, bw, bh).data;

    const sums = ROI_NAMES.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < md.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        if (md[i + k] >= 128) {
          const s = sums[k];
          s[0] += fd[i]; s[1] += fd[i + 1]; s[2] += fd[i + 2]; s[3]++;
          break;
        }
      }
    }

    const perRoi = {};
    let R = 0, G = 0, B = 0, N = 0;
    for (const name of ROI_NAMES) {
      const s = sums[MASK_CHANNEL[name]];
      if (s[3] >= MIN_ROI_PIXELS) {
        perRoi[name] = { rgb: [s[0] / s[3], s[1] / s[3], s[2] / s[3]], n: s[3] };
        R += s[0]; G += s[1]; B += s[2]; N += s[3];   // média ponderada pelo nº de pixels
      } else {
        perRoi[name] = empty;
      }
    }
    return { rgb: N ? [R / N, G / N, B / N] : [NaN, NaN, NaN], n: N, perRoi };
  }
}
