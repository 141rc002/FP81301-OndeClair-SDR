export interface SoundcardDevice {
  deviceId: string;
  label: string;
}

export interface SoundcardVuTelemetry {
  rawDb: number;
  rawPeak: number;
  vuDb: number;
  dropouts: number;
}

const CAPTURE_WORKLET_CODE = `
class OndeClairMicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096);
    this.pos = 0;
    this.nextFrame = -1;
    this.pendingDrops = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    if (this.nextFrame >= 0 && currentFrame > this.nextFrame) {
      this.pendingDrops += 1;
    }
    this.nextFrame = currentFrame + input.length;
    for (let i = 0; i < input.length; i++) {
      this.buf[this.pos++] = input[i];
      if (this.pos >= this.buf.length) {
        const out = this.buf.slice();
        this.port.postMessage({ samples: out, drops: this.pendingDrops }, [out.buffer]);
        this.pos = 0;
        this.pendingDrops = 0;
      }
    }
    return true;
  }
}
registerProcessor('ondeclair-mic-capture', OndeClairMicCaptureProcessor);
`;

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeButterworthLpf(sampleRate: number, cutoffHz: number, q: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cosW) / (2 * a0),
    b1: (1 - cosW) / a0,
    b2: (1 - cosW) / (2 * a0),
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeButterworthHpf(sampleRate: number, cutoffHz: number, q: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cosW) / (2 * a0),
    b1: -(1 + cosW) / a0,
    b2: (1 + cosW) / (2 * a0),
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

const HILBERT_TAPS = 63; // Odd length Type-III FIR @ 9600 Hz (>65 dB rejection 200..4600 Hz)
const HILBERT_HALF = (HILBERT_TAPS - 1) >> 1; // 31 samples delay
const HILBERT_COEFFS = (() => {
  const c = new Float32Array(HILBERT_TAPS);
  for (let n = 0; n < HILBERT_TAPS; n++) {
    const k = n - HILBERT_HALF;
    if (k !== 0 && (k & 1) !== 0) {
      const r = (2 * Math.PI * n) / (HILBERT_TAPS - 1);
      const blackman = 0.42 - 0.5 * Math.cos(r) + 0.08 * Math.cos(2 * r);
      c[n] = (2 / (Math.PI * k)) * blackman;
    }
  }
  return c;
})();

export const SOUNDCARD_PASSBAND_CENTER_HZ = 1500;
export const SOUNDCARD_SPECTRUM_RATE_HZ = 3200;

/**
 * Captures raw mono audio from a PC soundcard / microphone / line-in jack
 * with echoCancellation, noiseSuppression, and autoGainControl disabled
 * so HF transceiver digital modes (WEFAX, SSTV, FT8, ROS, RTTY, PSK31, CW...)
 * decode with exact timing and full-width centered 4.8 kHz passband without CAT control.
 */
export class SoundcardInputDriver {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private running = false;
  private lsbSideband = false;
  private shiftPhase = 0;
  private cleanScratch = new Float32Array(4096);
  private iqScratch = new Float32Array(1024);

  // Stage 0: DC blocker + 4th-order Butterworth HPF @ 210 Hz (removes 0 Hz DC bias & 50/60/100/120 Hz PC hum)
  private dcPrevX = 0;
  private dcPrevY = 0;
  private readonly hpf1 = makeButterworthHpf(48000, 210, 0.5411961);
  private readonly hpf2 = makeButterworthHpf(48000, 210, 1.3065630);
  private h1x1 = 0; private h1x2 = 0; private h1y1 = 0; private h1y2 = 0;
  private h2x1 = 0; private h2x2 = 0; private h2y1 = 0; private h2y2 = 0;

  // Stage 1: 6th-order Butterworth real lowpass @ 3200 Hz (48 kHz) before /5 decimation to 9600 Hz
  private readonly lpf1 = makeButterworthLpf(48000, 3200, 0.5176381);
  private readonly lpf2 = makeButterworthLpf(48000, 3200, 0.7071068);
  private readonly lpf3 = makeButterworthLpf(48000, 3200, 1.9318517);
  private r1x1 = 0; private r1x2 = 0; private r1y1 = 0; private r1y2 = 0;
  private r2x1 = 0; private r2x2 = 0; private r2y1 = 0; private r2y2 = 0;
  private r3x1 = 0; private r3x2 = 0; private r3y1 = 0; private r3y2 = 0;

  // Stage 2: 63-tap Hilbert ring buffer @ 9600 Hz (strips negative frequencies >65 dB)
  private readonly hilbertRing = new Float32Array(HILBERT_TAPS);
  private hilbertPos = 0;

  // Stage 3: 6th-order Butterworth complex lowpass @ 1500 Hz (9600 Hz) after ±1500 Hz shift -> /3 to 3200 SPS
  private readonly iqLpf1 = makeButterworthLpf(9600, 1500, 0.5176381);
  private readonly iqLpf2 = makeButterworthLpf(9600, 1500, 0.7071068);
  private readonly iqLpf3 = makeButterworthLpf(9600, 1500, 1.9318517);
  private ci1x1 = 0; private ci1x2 = 0; private ci1y1 = 0; private ci1y2 = 0;
  private ci2x1 = 0; private ci2x2 = 0; private ci2y1 = 0; private ci2y2 = 0;
  private ci3x1 = 0; private ci3x2 = 0; private ci3y1 = 0; private ci3y2 = 0;
  private cq1x1 = 0; private cq1x2 = 0; private cq1y1 = 0; private cq1y2 = 0;
  private cq2x1 = 0; private cq2x2 = 0; private cq2y1 = 0; private cq2y2 = 0;
  private cq3x1 = 0; private cq3x2 = 0; private cq3y1 = 0; private cq3y2 = 0;

  // Streaming phase-continuous resampler state (for non-48 kHz OS audio devices)
  private resampPhase = 0;
  private resampLast = 0;
  private resampHasLast = false;

  private decim9k6Counter = 0;
  private decim3k2Counter = 0;
  private smoothedDb = -88;
  private autoGain = true;
  private manualGainDb = 28;
  private agcGain = 1.0;
  private lastChunkMs = 0;
  private dropoutCount = 0;

  static isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
    );
  }

  setGain(autoGain: boolean, gainDb: number): void {
    this.autoGain = autoGain;
    this.manualGainDb = gainDb;
  }

  setSideband(isLsb: boolean): void {
    this.lsbSideband = isLsb;
  }

  static async listInputDevices(): Promise<SoundcardDevice[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Entrée Audio ${idx + 1}`,
        }));
    } catch {
      return [];
    }
  }

  isActive(): boolean {
    return this.running;
  }

  private resampleContinuous(input: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate || input.length === 0) return input;
    const step = fromRate / toRate;
    if (!this.resampHasLast) {
      this.resampLast = input[0];
      this.resampHasLast = true;
      this.resampPhase = 0;
    }

    const estLen = Math.ceil((input.length + 2) / step);
    const out = new Float32Array(estLen);
    let outIdx = 0;
    let t = this.resampPhase;

    while (t < input.length - 1) {
      let val: number;
      if (t < 0) {
        const frac = t + 1;
        val = this.resampLast + frac * (input[0] - this.resampLast);
      } else {
        const idx = Math.floor(t);
        const frac = t - idx;
        val = input[idx] + frac * (input[idx + 1] - input[idx]);
      }
      if (outIdx < out.length) {
        out[outIdx++] = val;
      }
      t += step;
    }

    this.resampPhase = t - input.length;
    this.resampLast = input[input.length - 1];
    return out.subarray(0, outIdx);
  }

  async start(
    deviceId: string | undefined,
    onAudioChunk: (
      samples48k: Float32Array,
      passbandIq12k: Float32Array,
      signalDb: number,
      vuTelemetry: SoundcardVuTelemetry
    ) => void,
    onError: (msg: string) => void
  ): Promise<{ deviceLabel: string; sampleRateHz: number }> {
    await this.stop();

    if (!SoundcardInputDriver.isSupported()) {
      throw new Error(
        'Capture carte son indisponible dans ce navigateur (HTTPS ou localhost requis).'
      );
    }

    const constraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    };
    if (deviceId) {
      constraints.deviceId = { exact: deviceId };
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Impossible d’accéder à l’entrée micro / ligne de la carte son (${msg}). Autorisez le micro dans Chrome/Edge.`
      );
    }

    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    const baseLabel = track?.label || 'Carte Son PC (Micro / Ligne)';

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: 48000, latencyHint: 'playback' });
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;

    // Silent sink keeps WebAudio graph pulling without creating speaker feedback
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mute.connect(ctx.destination);
    this.muteGain = mute;

    this.running = true;
    this.shiftPhase = 0;
    this.dcPrevX = 0;
    this.dcPrevY = 0;
    this.h1x1 = 0; this.h1x2 = 0; this.h1y1 = 0; this.h1y2 = 0;
    this.h2x1 = 0; this.h2x2 = 0; this.h2y1 = 0; this.h2y2 = 0;
    this.r1x1 = 0; this.r1x2 = 0; this.r1y1 = 0; this.r1y2 = 0;
    this.r2x1 = 0; this.r2x2 = 0; this.r2y1 = 0; this.r2y2 = 0;
    this.r3x1 = 0; this.r3x2 = 0; this.r3y1 = 0; this.r3y2 = 0;
    this.ci1x1 = 0; this.ci1x2 = 0; this.ci1y1 = 0; this.ci1y2 = 0;
    this.ci2x1 = 0; this.ci2x2 = 0; this.ci2y1 = 0; this.ci2y2 = 0;
    this.ci3x1 = 0; this.ci3x2 = 0; this.ci3y1 = 0; this.ci3y2 = 0;
    this.cq1x1 = 0; this.cq1x2 = 0; this.cq1y1 = 0; this.cq1y2 = 0;
    this.cq2x1 = 0; this.cq2x2 = 0; this.cq2y1 = 0; this.cq2y2 = 0;
    this.cq3x1 = 0; this.cq3x2 = 0; this.cq3y1 = 0; this.cq3y2 = 0;
    this.hilbertRing.fill(0);
    this.hilbertPos = 0;
    this.resampPhase = 0;
    this.resampLast = 0;
    this.resampHasLast = false;
    this.decim9k6Counter = 0;
    this.decim3k2Counter = 0;
    this.smoothedDb = -82;
    this.agcGain = 1.0;
    this.lastChunkMs = 0;
    this.dropoutCount = 0;

    const handleRaw = (raw: Float32Array, reportedDrops?: number) => {
      if (!this.running) return;
      if (reportedDrops !== undefined) {
        if (reportedDrops > 0) this.dropoutCount += reportedDrops;
      } else {
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const expectedMs = (raw.length / Math.max(8000, ctx.sampleRate)) * 1000;
        if (this.lastChunkMs > 0 && nowMs - this.lastChunkMs > Math.max(180, expectedMs * 3.5)) {
          this.dropoutCount++;
        }
        this.lastChunkMs = nowMs;
      }
      const base48k =
        ctx.sampleRate === 48000 ? raw : this.resampleContinuous(raw, ctx.sampleRate, 48000);
      if (base48k.length === 0) return;

      // Clean PC soundcard DC offset & 50/60/100/120 Hz mains/USB hum before AGC & waterfall
      if (this.cleanScratch.length < base48k.length) {
        this.cleanScratch = new Float32Array(base48k.length);
      }
      const clean48k = this.cleanScratch.subarray(0, base48k.length);
      const hp1 = this.hpf1;
      const hp2 = this.hpf2;
      let rawSumSq = 0;
      let rawPeak = 0;
      for (let i = 0; i < base48k.length; i++) {
        const x = base48k[i];
        const dcFree = x - this.dcPrevX + 0.996 * this.dcPrevY;
        this.dcPrevX = x;
        this.dcPrevY = dcFree;

        const y1 =
          hp1.b0 * dcFree +
          hp1.b1 * this.h1x1 +
          hp1.b2 * this.h1x2 -
          hp1.a1 * this.h1y1 -
          hp1.a2 * this.h1y2;
        this.h1x2 = this.h1x1;
        this.h1x1 = dcFree;
        this.h1y2 = this.h1y1;
        this.h1y1 = y1;

        const y2 =
          hp2.b0 * y1 +
          hp2.b1 * this.h2x1 +
          hp2.b2 * this.h2x2 -
          hp2.a1 * this.h2y1 -
          hp2.a2 * this.h2y2;
        this.h2x2 = this.h2x1;
        this.h2x1 = y1;
        this.h2y2 = this.h2y1;
        this.h2y1 = y2;

        clean48k[i] = y2;
        const av = Math.abs(y2);
        if (av > rawPeak) rawPeak = av;
        rawSumSq += y2 * y2;
      }
      const rawRms = Math.sqrt(rawSumSq / Math.max(1, clean48k.length));
      const rawDb = 20 * Math.log10(Math.max(rawRms, 1e-5));

      let targetGain = this.agcGain;
      if (this.autoGain) {
        if (rawRms > 0.0004) {
          // Target ~ -17 dBFS (0.14 RMS), matching Fldigi / WSJT-X / SDR++ digital headroom
          const desired = Math.min(36, Math.max(0.2, 0.14 / rawRms));
          targetGain = 0.88 * this.agcGain + 0.12 * desired;
        } else {
          // Radio OFF / unplugged: relax AGC back toward unity instead of freezing high gain
          targetGain = 0.9 * this.agcGain + 0.1 * 1.0;
        }
      } else {
        targetGain = Math.pow(10, (this.manualGainDb - 12) / 20);
      }

      const samples48k = new Float32Array(clean48k.length);
      let sumSq = 0;
      let postPeak = 0;
      let g = this.agcGain;
      const gStep = (targetGain - g) / Math.max(1, clean48k.length);
      for (let i = 0; i < clean48k.length; i++) {
        g += gStep;
        const v = clean48k[i] * g;
        const absV = Math.abs(v);
        if (absV > postPeak) postPeak = absV;
        const clamped =
          absV > 0.85
            ? Math.sign(v) * (0.85 + 0.15 * Math.tanh((absV - 0.85) / 0.15))
            : v;
        samples48k[i] = clamped;
        sumSq += clamped * clamped;
      }
      this.agcGain = targetGain;

      const rms = Math.sqrt(sumSq / Math.max(1, samples48k.length));
      const instantDb = 20 * Math.log10(Math.max(rms, 1e-5));
      this.smoothedDb = 0.65 * this.smoothedDb + 0.35 * instantDb;
      // Calibrated broadcast VU reference: -18 dBFS = 0 VU
      const vuDb = (this.autoGain ? rawDb : instantDb) + 18;
      const effectivePeak = Math.max(rawPeak, this.autoGain ? 0 : postPeak);

      // Full-width centered 3.2 kHz SSB passband I/Q @ 3200 SPS (0..3200 Hz audio):
      // 48 kHz real 6th-order LPF (3200 Hz) -> /5 (9600 Hz) -> Hilbert analytic -> shift ∓1600 Hz -> 1480 Hz 6th-order LPF -> /3 (3200 SPS)
      const iqNeeded = Math.ceil((samples48k.length + 15) / 15) * 2;
      if (this.iqScratch.length < iqNeeded) {
        this.iqScratch = new Float32Array(iqNeeded);
      }
      const iqOut = this.iqScratch.subarray(0, iqNeeded);
      const l1 = this.lpf1;
      const l2 = this.lpf2;
      const l3 = this.lpf3;
      const q1 = this.iqLpf1;
      const q2 = this.iqLpf2;
      const q3 = this.iqLpf3;
      const sideSign = this.lsbSideband ? -1 : 1;
      const phaseStep = (-2 * Math.PI * SOUNDCARD_PASSBAND_CENTER_HZ * sideSign) / 9600;
      let outPos = 0;

      for (let i = 0; i < samples48k.length; i++) {
        const s = samples48k[i];
        const r1 = l1.b0 * s + l1.b1 * this.r1x1 + l1.b2 * this.r1x2 - l1.a1 * this.r1y1 - l1.a2 * this.r1y2;
        this.r1x2 = this.r1x1; this.r1x1 = s; this.r1y2 = this.r1y1; this.r1y1 = r1;
        const r2 = l2.b0 * r1 + l2.b1 * this.r2x1 + l2.b2 * this.r2x2 - l2.a1 * this.r2y1 - l2.a2 * this.r2y2;
        this.r2x2 = this.r2x1; this.r2x1 = r1; this.r2y2 = this.r2y1; this.r2y1 = r2;
        const r3 = l3.b0 * r2 + l3.b1 * this.r3x1 + l3.b2 * this.r3x2 - l3.a1 * this.r3y1 - l3.a2 * this.r3y2;
        this.r3x2 = this.r3x1; this.r3x1 = r2; this.r3y2 = this.r3y1; this.r3y1 = r3;

        this.decim9k6Counter++;
        if (this.decim9k6Counter < 5) continue;
        this.decim9k6Counter = 0;

        // 9600 Hz Hilbert analytic stage
        this.hilbertRing[this.hilbertPos] = r3;
        let delayIdx = this.hilbertPos - HILBERT_HALF;
        if (delayIdx < 0) delayIdx += HILBERT_TAPS;
        const iAna = this.hilbertRing[delayIdx];

        let qAna = 0;
        for (let n = 0; n < HILBERT_TAPS; n += 2) {
          let tapIdx = this.hilbertPos - n;
          if (tapIdx < 0) tapIdx += HILBERT_TAPS;
          qAna += HILBERT_COEFFS[n] * this.hilbertRing[tapIdx];
        }
        this.hilbertPos++;
        if (this.hilbertPos >= HILBERT_TAPS) this.hilbertPos = 0;

        qAna *= sideSign;

        // Complex shift by ∓1600 Hz so 0..3200 Hz audio fills the entire waterfall centered at ±1600 Hz
        const c = Math.cos(this.shiftPhase);
        const sn = Math.sin(this.shiftPhase);
        this.shiftPhase += phaseStep;
        if (this.shiftPhase < -Math.PI * 2) this.shiftPhase += Math.PI * 2;
        if (this.shiftPhase > Math.PI * 2) this.shiftPhase -= Math.PI * 2;

        const mI = iAna * c - qAna * sn;
        const mQ = iAna * sn + qAna * c;

        // 6th-order complex LPF @ 1480 Hz before /3 decimation to 3200 SPS
        const fi1 = q1.b0 * mI + q1.b1 * this.ci1x1 + q1.b2 * this.ci1x2 - q1.a1 * this.ci1y1 - q1.a2 * this.ci1y2;
        this.ci1x2 = this.ci1x1; this.ci1x1 = mI; this.ci1y2 = this.ci1y1; this.ci1y1 = fi1;
        const fi2 = q2.b0 * fi1 + q2.b1 * this.ci2x1 + q2.b2 * this.ci2x2 - q2.a1 * this.ci2y1 - q2.a2 * this.ci2y2;
        this.ci2x2 = this.ci2x1; this.ci2x1 = fi1; this.ci2y2 = this.ci2y1; this.ci2y1 = fi2;
        const fi3 = q3.b0 * fi2 + q3.b1 * this.ci3x1 + q3.b2 * this.ci3x2 - q3.a1 * this.ci3y1 - q3.a2 * this.ci3y2;
        this.ci3x2 = this.ci3x1; this.ci3x1 = fi2; this.ci3y2 = this.ci3y1; this.ci3y1 = fi3;

        const fq1 = q1.b0 * mQ + q1.b1 * this.cq1x1 + q1.b2 * this.cq1x2 - q1.a1 * this.cq1y1 - q1.a2 * this.cq1y2;
        this.cq1x2 = this.cq1x1; this.cq1x1 = mQ; this.cq1y2 = this.cq1y1; this.cq1y1 = fq1;
        const fq2 = q2.b0 * fq1 + q2.b1 * this.cq2x1 + q2.b2 * this.cq2x2 - q2.a1 * this.cq2y1 - q2.a2 * this.cq2y2;
        this.cq2x2 = this.cq2x1; this.cq2x1 = fq1; this.cq2y2 = this.cq2y1; this.cq2y1 = fq2;
        const fq3 = q3.b0 * fq2 + q3.b1 * this.cq3x1 + q3.b2 * this.cq3x2 - q3.a1 * this.cq3y1 - q3.a2 * this.cq3y2;
        this.cq3x2 = this.cq3x1; this.cq3x1 = fq2; this.cq3y2 = this.cq3y1; this.cq3y1 = fq3;

        this.decim3k2Counter++;
        if (this.decim3k2Counter >= 3 && outPos + 1 < iqOut.length) {
          this.decim3k2Counter = 0;
          iqOut[outPos++] = fi3;
          iqOut[outPos++] = fq3;
        }
      }

      if (outPos > 0) {
        onAudioChunk(samples48k, iqOut.subarray(0, outPos), this.smoothedDb, {
          rawDb,
          rawPeak: effectivePeak,
          vuDb,
          dropouts: this.dropoutCount,
        });
      }
    };

    let usedWorklet = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      const candidates: Array<{ url: string; revoke: boolean }> = [];
      try {
        const blobUrl = URL.createObjectURL(
          new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' })
        );
        candidates.push({ url: blobUrl, revoke: true });
      } catch {
        // Ignore Blob error
      }
      try {
        const dataUrl = `data:application/javascript;base64,${btoa(CAPTURE_WORKLET_CODE)}`;
        candidates.push({ url: dataUrl, revoke: false });
      } catch {
        // Ignore data URL error
      }

      for (const cand of candidates) {
        if (usedWorklet) {
          if (cand.revoke) URL.revokeObjectURL(cand.url);
          continue;
        }
        try {
          await ctx.audioWorklet.addModule(cand.url);
          const worklet = new AudioWorkletNode(ctx, 'ondeclair-mic-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            outputChannelCount: [1],
          });
          worklet.port.onmessage = (ev) => {
            const msg = ev.data;
            if (msg instanceof Float32Array) {
              handleRaw(msg);
            } else if (msg && msg.samples instanceof Float32Array) {
              handleRaw(msg.samples, typeof msg.drops === 'number' ? msg.drops : 0);
            }
          };
          source.connect(worklet);
          worklet.connect(mute);
          this.workletNode = worklet;
          usedWorklet = true;
        } catch {
          usedWorklet = false;
        } finally {
          if (cand.revoke) URL.revokeObjectURL(cand.url);
        }
      }
    }

    if (!usedWorklet) {
      // Larger 4096-sample buffer prevents main-thread UI renders from dropping audio chunks
      const script = ctx.createScriptProcessor(4096, 1, 1);
      script.onaudioprocess = (ev) => {
        const ch = ev.inputBuffer.getChannelData(0);
        handleRaw(new Float32Array(ch));
      };
      source.connect(script);
      script.connect(mute);
      this.scriptNode = script;
    }

    track?.addEventListener('ended', () => {
      if (this.running) {
        this.running = false;
        onError('Entrée carte son déconnectée.');
      }
    });

    const rateNote = `${(ctx.sampleRate / 1000).toFixed(1).replace('.0', '')} kHz`;
    return {
      deviceLabel: `${baseLabel} (${rateNote}${usedWorklet ? '' : ' · compat'})`,
      sampleRateHz: SOUNDCARD_SPECTRUM_RATE_HZ,
    };
  }

  async stop(): Promise<void> {
    this.running = false;
    this.workletNode?.disconnect();
    this.scriptNode?.disconnect();
    this.sourceNode?.disconnect();
    this.muteGain?.disconnect();
    this.workletNode = null;
    this.scriptNode = null;
    this.sourceNode = null;
    this.muteGain = null;

    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        t.stop();
      }
      this.stream = null;
    }
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore
      }
      this.ctx = null;
    }
  }
}
