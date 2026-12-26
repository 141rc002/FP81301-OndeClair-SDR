/**
 * Radix-2 Cooley-Tukey Complex FFT with Blackman-Harris windowing
 * Produces centered power spectrum in dBFS (-110 to 0 dBFS).
 */
export class SpectrumFFT {
  readonly size: number;
  private readonly window: Float32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;
  private readonly bitRev: Uint32Array;
  private readonly real: Float32Array;
  private readonly imag: Float32Array;
  private readonly smoothedDb: Float32Array;
  private readonly ringIq: Float32Array;
  private ringFilled = 0;
  private hasHistory = false;

  constructor(size = 2048) {
    this.size = size;
    this.window = new Float32Array(size);
    this.cosTable = new Float32Array(size / 2);
    this.sinTable = new Float32Array(size / 2);
    this.bitRev = new Uint32Array(size);
    this.real = new Float32Array(size);
    this.imag = new Float32Array(size);
    this.smoothedDb = new Float32Array(size);
    this.ringIq = new Float32Array(size * 2);

    // 4-term Blackman-Harris window for low sidelobes
    const a0 = 0.35875;
    const a1 = 0.48829;
    const a2 = 0.14128;
    const a3 = 0.01168;
    for (let i = 0; i < size; i++) {
      const r = (2 * Math.PI * i) / (size - 1);
      this.window[i] =
        a0 - a1 * Math.cos(r) + a2 * Math.cos(2 * r) - a3 * Math.cos(3 * r);
    }

    for (let i = 0; i < size / 2; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    const bits = Math.log2(size) | 0;
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = y;
    }
  }

  /**
   * Appends interleaved float32 I/Q samples into the continuous ring buffer
   * without skipping chunks between throttled FFT display updates.
   */
  pushIq(iq: Float32Array): void {
    const N = this.size;
    const numPairs = (iq.length / 2) | 0;
    if (numPairs <= 0) return;

    if (numPairs >= N) {
      const start = (numPairs - N) * 2;
      this.ringIq.set(iq.subarray(start, start + N * 2));
      this.ringFilled = N;
    } else if (this.ringFilled + numPairs <= N) {
      this.ringIq.set(iq.subarray(0, numPairs * 2), this.ringFilled * 2);
      this.ringFilled += numPairs;
    } else {
      const drop = this.ringFilled + numPairs - N;
      this.ringIq.copyWithin(0, drop * 2, this.ringFilled * 2);
      this.ringIq.set(iq.subarray(0, numPairs * 2), (N - numPairs) * 2);
      this.ringFilled = N;
    }
  }

  /**
   * Computes centered FFT spectrum from the current continuous ring buffer.
   */
  computeFromRing(smoothing = 0.65): Float32Array {
    const N = this.size;
    const re = this.real;
    const im = this.imag;
    const available = Math.min(N, this.ringFilled);

    // Mean removal (DC offset suppression typical on RTL-SDR)
    let meanI = 0;
    let meanQ = 0;
    for (let i = 0; i < available; i++) {
      meanI += this.ringIq[i * 2];
      meanQ += this.ringIq[i * 2 + 1];
    }
    if (available > 0) {
      meanI /= available;
      meanQ /= available;
    }

    const fullWindow = available === N;
    for (let i = 0; i < N; i++) {
      const j = this.bitRev[i];
      if (j < available) {
        const wIdx = fullWindow
          ? j
          : Math.min(N - 1, Math.round((j * (N - 1)) / Math.max(1, available - 1)));
        const w = this.window[wIdx];
        re[i] = (this.ringIq[j * 2] - meanI) * w;
        im[i] = (this.ringIq[j * 2 + 1] - meanQ) * w;
      } else {
        re[i] = 0;
        im[i] = 0;
      }
    }

    // Iterative Cooley-Tukey butterflies
    for (let half = 1; half < N; half <<= 1) {
      const step = N / (half << 1);
      for (let i = 0; i < N; i += half << 1) {
        for (let k = 0; k < half; k++) {
          const idx = k * step;
          const wr = this.cosTable[idx];
          const wi = this.sinTable[idx];
          const evenIdx = i + k;
          const oddIdx = evenIdx + half;
          const tr = wr * re[oddIdx] - wi * im[oddIdx];
          const ti = wr * im[oddIdx] + wi * re[oddIdx];
          re[oddIdx] = re[evenIdx] - tr;
          im[oddIdx] = im[evenIdx] - ti;
          re[evenIdx] += tr;
          im[evenIdx] += ti;
        }
      }
    }

    const out = new Float32Array(N);
    const halfN = N >> 1;
    const scale = 2 / (Math.max(1, available) * 0.35875);

    for (let i = 0; i < N; i++) {
      // Shift zero-frequency bin to center
      const src = (i + halfN) & (N - 1);
      const mag = Math.hypot(re[src], im[src]) * scale;
      const db = 20 * Math.log10(Math.max(mag, 1e-6));
      if (!this.hasHistory) {
        this.smoothedDb[i] = db;
      } else {
        this.smoothedDb[i] = smoothing * this.smoothedDb[i] + (1 - smoothing) * db;
      }
      out[i] = this.smoothedDb[i];
    }
    this.hasHistory = true;
    return out;
  }

  /**
   * Computes centered FFT spectrum from interleaved float32 I/Q samples [-1, 1]
   */
  compute(iq: Float32Array, smoothing = 0.65): Float32Array {
    this.pushIq(iq);
    return this.computeFromRing(smoothing);
  }

  resetHistory(): void {
    this.hasHistory = false;
    this.ringFilled = 0;
    this.ringIq.fill(0);
  }
}
