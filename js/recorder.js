// Gravação por frame e exportação CSV.
import { ROI_NAMES, ROI_LABELS } from './roi.js';

export class Recorder {
  constructor() { this.rows = []; this.t0 = null; }

  reset() { this.rows = []; this.t0 = null; }

  get length() { return this.rows.length; }

  /** Uma linha por frame. bpm/snr = última estimativa disponível naquele instante. */
  push({ t, face, sample, bpm, snrDb, method }) {
    if (this.t0 === null) this.t0 = t;
    const row = [
      (t - this.t0).toFixed(2),
      face ? 1 : 0,
      ...fmt3(sample?.rgb),
      ...ROI_NAMES.flatMap((k) => fmt3(sample?.perRoi?.[k]?.rgb)),
      Number.isFinite(bpm) ? bpm.toFixed(2) : '',
      Number.isFinite(snrDb) ? snrDb.toFixed(2) : '',
      method,
    ];
    this.rows.push(row.join(','));
  }

  toCSV() {
    const header = [
      't_ms', 'face', 'r', 'g', 'b',
      ...ROI_NAMES.flatMap((k) => ['r', 'g', 'b'].map((c) => `${c}_${ROI_LABELS[k]}`)),
      'bpm', 'snr_db', 'metodo',
    ].join(',');
    return `${header}\n${this.rows.join('\n')}\n`;
  }

  /** Baixa o CSV; no iOS, se o download não for possível, usa o menu de compartilhar. */
  async export() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const name = `rppg-${stamp}.csv`;
    const blob = new Blob([this.toCSV()], { type: 'text/csv' });
    const file = typeof File === 'function' ? new File([blob], name, { type: 'text/csv' }) : null;
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIOS && file && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return name; } catch (e) {
        if (e?.name === 'AbortError') return null;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return name;
  }
}

function fmt3(v) {
  return v && v.every(Number.isFinite) ? v.map((x) => x.toFixed(3)) : ['', '', ''];
}
