import { DemodMode } from '../types/sdr';

export interface DemodResult {
  audio: Float32Array;
  signalDb: number;
  squelchOpen: boolean;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designLowpassBiquad(sampleRateHz: number, cutoffHz: number, q = Math.SQRT1_2): BiquadCoeffs {
  const clampedCutoff = Math.max(50, Math.min(sampleRateHz * 0.45, cutoffHz));
  const w0 = (2 * Math.PI * clampedCutoff) / sampleRateHz;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0Inv = 1 / (1 + alpha);
  const oneMinusCos = 1 - cosW0;

  return {
    b0: (oneMinusCos * 0.5) * a0Inv,
    b1: oneMinusCos * a0Inv,
    b2: (oneMinusCos * 0.5) * a0Inv,
    a1: (-2 * cosW0) * a0Inv,
    a2: (1 - alpha) * a0Inv,
  };
}

const FM_MODES = new Set<DemodMode>([
  'WFM',
  'NFM',
  'APRS',
  'AIS',
  'DSC',
  'POCSAG',
  'FLEX',
  'RADIOSONDE',
  'APT',
  'FLARM',
  'DMR',
  'DSTAR',
  'C4FM',
  'P25',
  'NXDN',
  'M17',
  'TETRA',
  'DAB',
  'RDS',
  'CTCSS',
]);

const AM_MODES = new Set<DemodMode>([
  'AM',
  'OOK433',
  'TPMS',
  'AMR',
  'ADSB',
  'UAT',
  'ACARS',
  'VDL2',
  'LRPT',
  'HRPT',
  'IRIDIUM',
  'WWVB',
]);

/**
 * Real-time I/Q channelizer, demodulator, and WebAudio player.
 * Uses DC blocking, integrate-and-dump pre-decimation, 2nd-order Butterworth channel filtering,
 * and 4th-order MPX anti-aliasing filtering for crisp WFM/NFM/AM/SSB audio.
 */
const WORKLET_PROCESSOR_CODE = `
class OndeClairRingProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ringSize = 65536;
    this.mask = 65535;
    this.ring = new Float32Array(this.ringSize);
    this.writePos = 0;
    this.readPos = 0;
    this.primed = false;
    this.primeTarget = 6144;
    this.lastOut = 0;
    this.ticks = 0;

    this.port.onmessage = (ev) => {
      const data = ev.data;
      if (data === 'reset') {
        this.writePos = 0;
        this.readPos = 0;
        this.primed = false;
        this.primeTarget = 6144;
        this.lastOut = 0;
        this.ring.fill(0);
        return;
      }
      if (data && data.length) {
        const mask = this.mask;
        for (let i = 0; i < data.length; i++) {
          this.ring[this.writePos] = data[i];
          this.writePos = (this.writePos + 1) & mask;
        }
        const avail = (this.writePos - this.readPos) & mask;
        if (avail > 28672) {
          this.readPos = (this.writePos - 10240) & mask;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const mask = this.mask;
    const avail = (this.writePos - this.readPos) & mask;

    if (!this.primed) {
      if (avail < this.primeTarget) {
        for (let i = 0; i < out.length; i++) {
          this.lastOut *= 0.96;
          out[i] = this.lastOut;
        }
        this.ticks++;
        if ((this.ticks & 15) === 0) {
          this.port.postMessage(avail);
        }
        return true;
      }
      this.primed = true;
    }

    for (let i = 0; i < out.length; i++) {
      if (this.readPos !== this.writePos) {
        const s = this.ring[this.readPos];
        this.readPos = (this.readPos + 1) & mask;
        this.lastOut = s;
        out[i] = s;
      } else {
        this.primed = false;
        this.primeTarget = 4096;
        this.lastOut *= 0.96;
        out[i] = this.lastOut;
      }
    }

    this.ticks++;
    if ((this.ticks & 15) === 0) {
      this.port.postMessage((this.writePos - this.readPos) & mask);
    }
    return true;
  }
}
registerProcessor('ondeclair-ring-processor', OndeClairRingProcessor);
`;

export class IqDemodulator {
  private audioCtx: AudioContext | null = null;
  private audioInitPromise: Promise<number> | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private gainNode: GainNode | null = null;
  private ringBuffer: Float32Array;
  private writePos = 0;
  private readPos = 0;
  private readonly ringSize = 65536;
  private bufferPrimed = false;
  private primeTarget = 6144;
  private remoteBufferedCount = 0;
  private lastOutSample = 0;
  private extResampPhase = 0;
  private extPrevSample = 0;
  private extHasPrev = false;

  // RF DC offset blocker
  private dcI = 0;
  private dcQ = 0;

  // NCO & Boxcar pre-decimator state
  private ncoRe = 1;
  private ncoIm = 0;
  private sumI = 0;
  private sumQ = 0;
  private midCounter = 0;

  // 8th-order Butterworth complex channel filter state (at midRate, 48 dB/octave selectivity)
  private chKey = '';
  private chBq1: BiquadCoeffs = designLowpassBiquad(256_000, 90_000, 0.5097956);
  private chBq2: BiquadCoeffs = designLowpassBiquad(256_000, 90_000, 0.6013449);
  private chBq3: BiquadCoeffs = designLowpassBiquad(256_000, 90_000, 0.8999762);
  private chBq4: BiquadCoeffs = designLowpassBiquad(256_000, 90_000, 2.5629154);
  private ch1ReX1 = 0; private ch1ReX2 = 0; private ch1ReY1 = 0; private ch1ReY2 = 0;
  private ch1ImX1 = 0; private ch1ImX2 = 0; private ch1ImY1 = 0; private ch1ImY2 = 0;
  private ch2ReX1 = 0; private ch2ReX2 = 0; private ch2ReY1 = 0; private ch2ReY2 = 0;
  private ch2ImX1 = 0; private ch2ImX2 = 0; private ch2ImY1 = 0; private ch2ImY2 = 0;
  private ch3ReX1 = 0; private ch3ReX2 = 0; private ch3ReY1 = 0; private ch3ReY2 = 0;
  private ch3ImX1 = 0; private ch3ImX2 = 0; private ch3ImY1 = 0; private ch3ImY2 = 0;
  private ch4ReX1 = 0; private ch4ReX2 = 0; private ch4ReY1 = 0; private ch4ReY2 = 0;
  private ch4ImX1 = 0; private ch4ImX2 = 0; private ch4ImY1 = 0; private ch4ImY2 = 0;

  // FM discriminator & 4th-order MPX audio anti-aliasing filter (at midRate)
  private prevRe = 0;
  private prevIm = 0;
  private deemphState = 0;
  private mpxKey = '';
  private mpxBq1: BiquadCoeffs = designLowpassBiquad(256_000, 14_500, 0.5411961);
  private mpxBq2: BiquadCoeffs = designLowpassBiquad(256_000, 14_500, 1.3065630);
  private mpx1X1 = 0;
  private mpx1X2 = 0;
  private mpx1Y1 = 0;
  private mpx1Y2 = 0;
  private mpx2X1 = 0;
  private mpx2X2 = 0;
  private mpx2Y1 = 0;
  private mpx2Y2 = 0;
  private prevFmOut = 0;
  private currFmOut = 0;

  // AM / SSB / CW state (anti-aliased envelope + hang-AGC + Weaver BFO)
  private amDcState = 0;
  private amEnvKey = '';
  private amEnvBq: BiquadCoeffs = designLowpassBiquad(256_000, 4_200, Math.SQRT1_2);
  private amEnvX1 = 0;
  private amEnvX2 = 0;
  private amEnvY1 = 0;
  private amEnvY2 = 0;
  private prevAmAc = 0;
  private agcGain = 1.0;
  private agcEnv = 0.005;
  private bfoPhase = 0;
  private smoothedPower = -95;
  private audioPhase = 0;

  // Parameters
  public volume = 0.65;
  public muted = false;
  public squelchDb = -82;

  // Optional WAV recording
  private isRecording = false;
  private recordedChunks: Float32Array[] = [];
  private recordedSampleRate = 48000;

  constructor() {
    this.ringBuffer = new Float32Array(this.ringSize);
  }

  private getBufferedCount(): number {
    if (this.workletNode) return this.remoteBufferedCount;
    return (this.writePos - this.readPos) & (this.ringSize - 1);
  }

  resetAudioBuffer(): void {
    this.readPos = 0;
    this.writePos = 0;
    this.bufferPrimed = false;
    this.primeTarget = 6144;
    this.remoteBufferedCount = 0;
    this.lastOutSample = 0;
    this.extResampPhase = 0;
    this.extPrevSample = 0;
    this.extHasPrev = false;
    this.ringBuffer.fill(0);
    this.workletNode?.port.postMessage('reset');
    this.dcI = 0;
    this.dcQ = 0;
    this.sumI = 0;
    this.sumQ = 0;
    this.midCounter = 0;
    this.amEnvX1 = this.amEnvX2 = this.amEnvY1 = this.amEnvY2 = 0;
    this.prevAmAc = 0;
    this.agcEnv = 0.005;
    this.agcGain = 1.0;
  }

  async ensureAudioStarted(): Promise<number> {
    if (this.audioInitPromise) {
      await this.audioInitPromise;
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      return this.audioCtx?.sampleRate ?? 48000;
    }

    if (!this.audioCtx) {
      this.audioInitPromise = (async () => {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx({ sampleRate: 48000 });
        this.audioCtx = ctx;
        this.recordedSampleRate = ctx.sampleRate;

        const gain = ctx.createGain();
        gain.gain.value = this.muted ? 0 : this.volume;
        this.gainNode = gain;

        let usedWorklet = false;
        if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
          const candidates: Array<{ url: string; revoke: boolean }> = [];
          try {
            const blobUrl = URL.createObjectURL(
              new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' })
            );
            candidates.push({ url: blobUrl, revoke: true });
          } catch {
            // Ignore Blob error
          }
          try {
            const dataUrl = `data:application/javascript;base64,${btoa(WORKLET_PROCESSOR_CODE)}`;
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
              const node = new AudioWorkletNode(ctx, 'ondeclair-ring-processor', {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [1],
              });
              node.port.onmessage = (ev) => {
                if (typeof ev.data === 'number') {
                  this.remoteBufferedCount = ev.data;
                }
              };
              node.connect(gain);
              gain.connect(ctx.destination);
              this.workletNode = node;
              usedWorklet = true;
            } catch {
              usedWorklet = false;
            } finally {
              if (cand.revoke) URL.revokeObjectURL(cand.url);
            }
          }
        }

        if (!usedWorklet) {
          this.scriptNode = ctx.createScriptProcessor(2048, 0, 1);
          this.scriptNode.onaudioprocess = (ev) => {
            const out = ev.outputBuffer.getChannelData(0);
            const mask = this.ringSize - 1;
            const avail = (this.writePos - this.readPos) & mask;

            if (!this.bufferPrimed) {
              if (avail < this.primeTarget) {
                for (let i = 0; i < out.length; i++) {
                  this.lastOutSample *= 0.96;
                  out[i] = this.lastOutSample;
                }
                return;
              }
              this.bufferPrimed = true;
            }

            for (let i = 0; i < out.length; i++) {
              if (this.readPos !== this.writePos) {
                const s = this.ringBuffer[this.readPos];
                this.readPos = (this.readPos + 1) & mask;
                this.lastOutSample = s;
                out[i] = s;
              } else {
                this.bufferPrimed = false;
                this.primeTarget = 2048;
                this.lastOutSample *= 0.96;
                out[i] = this.lastOutSample;
              }
            }
          };

          this.scriptNode.connect(gain);
          gain.connect(ctx.destination);
        }

        return ctx.sampleRate;
      })();

      await this.audioInitPromise;
    }

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
    return this.audioCtx?.sampleRate ?? 48000;
  }

  setVolume(vol: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1, vol));
    this.muted = muted;
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setTargetAtTime(
        this.muted ? 0 : this.volume,
        this.audioCtx.currentTime,
        0.02
      );
    }
  }

  getAudioSampleRate(): number {
    return this.audioCtx?.sampleRate ?? 48000;
  }

  startRecording(): void {
    this.recordedChunks = [];
    this.isRecording = true;
  }

  stopRecordingAndBuildWav(): Blob | null {
    this.isRecording = false;
    if (this.recordedChunks.length === 0) return null;

    let totalSamples = 0;
    for (const chunk of this.recordedChunks) totalSamples += chunk.length;

    const buffer = new ArrayBuffer(44 + totalSamples * 2);
    const view = new DataView(buffer);

    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + totalSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, this.recordedSampleRate, true);
    view.setUint32(28, this.recordedSampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, totalSamples * 2, true);

    let offset = 44;
    for (const chunk of this.recordedChunks) {
      for (let i = 0; i < chunk.length; i++) {
        const s = Math.max(-1, Math.min(1, chunk[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      }
    }
    this.recordedChunks = [];
    return new Blob([buffer], { type: 'audio/wav' });
  }

  /**
   * Converts interleaved Float32 I/Q at `sampleRateHz` to mono audio at `audioRateHz`.
   */
  processBlock(
    iq: Float32Array,
    sampleRateHz: number,
    tuneOffsetHz: number,
    mode: DemodMode,
    bandwidthHz: number,
    pushToAudio = true
  ): DemodResult {
    const audioRate = this.getAudioSampleRate();
    const numIq = (iq.length / 2) | 0;
    if (numIq === 0) {
      return { audio: new Float32Array(0), signalDb: -100, squelchOpen: false };
    }

    // Integrate-and-dump pre-decimator target ~256 kHz (8x at 2.048 MSPS)
    const midStep = sampleRateHz >= 512_000 ? Math.max(1, Math.floor(sampleRateHz / 256_000)) : 1;
    const invMidStep = 1 / midStep;
    const midRate = sampleRateHz / midStep;

    const isPacketDecoderMode = mode === 'ACARS' || mode === 'APRS' || mode === 'DSC';

    // Gentle adaptive drift compensation keeps audio ring buffer centered around ~6144 samples
    // Disabled for packet decoder modes so MSK/AFSK baud timing stays crystal-exact.
    let effectiveAudioRate = audioRate;
    if (
      pushToAudio &&
      !isPacketDecoderMode &&
      this.audioCtx &&
      this.audioCtx.state === 'running' &&
      (this.workletNode ? this.remoteBufferedCount > 0 : this.bufferPrimed)
    ) {
      const avail = this.getBufferedCount();
      if (avail < 3072) effectiveAudioRate = audioRate * 1.0015;
      else if (avail > 11264) effectiveAudioRate = audioRate * 0.9985;
    }

    const maxOutLen = Math.ceil((numIq * effectiveAudioRate) / sampleRateHz) + 8;
    const audio = new Float32Array(maxOutLen);

    const isFmMode = FM_MODES.has(mode) && !(mode === 'DSC' && bandwidthHz <= 4000);
    const isAmMode = AM_MODES.has(mode);
    const isSsbMode = !isFmMode && !isAmMode && mode !== 'CW';
    const side = mode === 'LSB' ? -1 : 1;

    // Weaver SSB center & 8th-order Butterworth RF channel filter parameters (SDR++ / SDRangel architecture)
    let ssbCenterHz = 0;
    let chCutoff = Math.max(400, Math.min(midRate * 0.44, bandwidthHz * 0.52));
    const isHfDsc = mode === 'DSC' && !isFmMode;
    if (isSsbMode) {
      if (isHfDsc) {
        // HF DSC (F1B ±85 Hz): keep tuneFreqHz at 0 Hz baseband and mix to 1700 Hz BFO (1615/1785 Hz)
        ssbCenterHz = 0;
        chCutoff = Math.max(320, Math.min(midRate * 0.44, bandwidthHz * 0.55));
      } else if (bandwidthHz >= 1800) {
        // Center passband over [250 .. bandwidthHz] so low-frequency opposite-sideband noise is crushed >50 dB
        ssbCenterHz = Math.min(2200, (bandwidthHz + 250) * 0.5);
        chCutoff = Math.max(400, Math.min(midRate * 0.44, (bandwidthHz - 250) * 0.52));
      } else {
        ssbCenterHz =
          mode === 'HELL'
            ? 980
            : mode === 'RTTY' || mode === 'JTTY'
            ? 1360
            : mode === 'NAVTEX'
            ? 1550
            : 1500;
        chCutoff = Math.max(380, Math.min(midRate * 0.44, bandwidthHz * 0.6));
      }
    } else if (mode === 'CW') {
      chCutoff = Math.max(300, Math.min(midRate * 0.44, bandwidthHz * 0.55));
    }

    const nextChKey = `${midRate}:${Math.round(chCutoff)}`;
    if (nextChKey !== this.chKey) {
      this.chKey = nextChKey;
      this.chBq1 = designLowpassBiquad(midRate, chCutoff, 0.5097956);
      this.chBq2 = designLowpassBiquad(midRate, chCutoff, 0.6013449);
      this.chBq3 = designLowpassBiquad(midRate, chCutoff, 0.8999762);
      this.chBq4 = designLowpassBiquad(midRate, chCutoff, 2.5629154);
    }
    const c1 = this.chBq1;
    const c2 = this.chBq2;
    const c3 = this.chBq3;
    const c4 = this.chBq4;

    // Update 4th-order Butterworth MPX audio biquad (strips 19 kHz pilot + 38 kHz stereo + 57 kHz RDS)
    const isWfm = mode === 'WFM' || mode === 'DAB' || mode === 'RDS';
    const fmAudioCutoff = isWfm ? 14_500 : 4_200;
    const nextMpxKey = `${midRate}:${fmAudioCutoff}`;
    if (nextMpxKey !== this.mpxKey) {
      this.mpxKey = nextMpxKey;
      this.mpxBq1 = designLowpassBiquad(midRate, fmAudioCutoff, 0.5411961);
      this.mpxBq2 = designLowpassBiquad(midRate, fmAudioCutoff, 1.3065630);
    }
    const mq1 = this.mpxBq1;
    const mq2 = this.mpxBq2;

    const nextAmEnvKey = `${midRate}`;
    if (nextAmEnvKey !== this.amEnvKey) {
      this.amEnvKey = nextAmEnvKey;
      this.amEnvBq = designLowpassBiquad(midRate, 4_200, Math.SQRT1_2);
    }
    const ae = this.amEnvBq;
    const midScale = effectiveAudioRate / midRate;
    const amDcAlpha = 0.0018 * midScale;
    const amAgcAttack = 0.012 * midScale;
    const amAgcDecay = 0.00025 * midScale;

    const effectiveOffsetHz = tuneOffsetHz + (isSsbMode ? side * ssbCenterHz : 0);
    const hasOffset = Math.abs(effectiveOffsetHz) >= 0.5;
    const ncoStep = hasOffset ? (-2 * Math.PI * effectiveOffsetHz) / sampleRateHz : 0;
    const dCos = hasOffset ? Math.cos(ncoStep) : 1;
    const dSin = hasOffset ? Math.sin(ncoStep) : 0;

    const dtMid = 1 / midRate;
    const deemphTau = isWfm ? 50e-6 : 300e-6;
    const deemphAlpha = dtMid / (deemphTau + dtMid);
    const fmScale = isWfm ? 0.42 : 3.8;

    const bfoFreq = mode === 'CW' ? 700 : isHfDsc ? 1700 : isSsbMode ? ssbCenterHz : 0;
    const bfoStep = (2 * Math.PI * bfoFreq) / effectiveAudioRate;

    let powerSum = 0;
    let powerCount = 0;
    let outIdx = 0;

    let dcI = this.dcI;
    let dcQ = this.dcQ;
    const dcAlpha = isAmMode && Math.abs(tuneOffsetHz) < 1000 ? 0.000001 : 0.0005;
    let ncoRe = this.ncoRe;
    let ncoIm = this.ncoIm;
    let sumI = this.sumI;
    let sumQ = this.sumQ;
    let midCounter = this.midCounter;
    let prevRe = this.prevRe;
    let prevIm = this.prevIm;

    const c1b0 = c1.b0, c1b1 = c1.b1, c1b2 = c1.b2, c1a1 = c1.a1, c1a2 = c1.a2;
    const c2b0 = c2.b0, c2b1 = c2.b1, c2b2 = c2.b2, c2a1 = c2.a1, c2a2 = c2.a2;
    const c3b0 = c3.b0, c3b1 = c3.b1, c3b2 = c3.b2, c3a1 = c3.a1, c3a2 = c3.a2;
    const c4b0 = c4.b0, c4b1 = c4.b1, c4b2 = c4.b2, c4a1 = c4.a1, c4a2 = c4.a2;

    let ch1ReX1 = this.ch1ReX1, ch1ReX2 = this.ch1ReX2, ch1ReY1 = this.ch1ReY1, ch1ReY2 = this.ch1ReY2;
    let ch2ReX1 = this.ch2ReX1, ch2ReX2 = this.ch2ReX2, ch2ReY1 = this.ch2ReY1, ch2ReY2 = this.ch2ReY2;
    let ch3ReX1 = this.ch3ReX1, ch3ReX2 = this.ch3ReX2, ch3ReY1 = this.ch3ReY1, ch3ReY2 = this.ch3ReY2;
    let ch4ReX1 = this.ch4ReX1, ch4ReX2 = this.ch4ReX2, ch4ReY1 = this.ch4ReY1, ch4ReY2 = this.ch4ReY2;
    let ch1ImX1 = this.ch1ImX1, ch1ImX2 = this.ch1ImX2, ch1ImY1 = this.ch1ImY1, ch1ImY2 = this.ch1ImY2;
    let ch2ImX1 = this.ch2ImX1, ch2ImX2 = this.ch2ImX2, ch2ImY1 = this.ch2ImY1, ch2ImY2 = this.ch2ImY2;
    let ch3ImX1 = this.ch3ImX1, ch3ImX2 = this.ch3ImX2, ch3ImY1 = this.ch3ImY1, ch3ImY2 = this.ch3ImY2;
    let ch4ImX1 = this.ch4ImX1, ch4ImX2 = this.ch4ImX2, ch4ImY1 = this.ch4ImY1, ch4ImY2 = this.ch4ImY2;

    for (let i = 0; i < numIq; i++) {
      const sI = iq[i * 2];
      const sQ = iq[i * 2 + 1];

      // Remove RTL2832U ADC DC offset (ultra-slow when AM carrier sits at 0 Hz)
      if (dcAlpha > 0) {
        dcI += dcAlpha * (sI - dcI);
        dcQ += dcAlpha * (sQ - dcQ);
      }
      const rawI = sI - dcI;
      const rawQ = sQ - dcQ;

      if (hasOffset) {
        sumI += rawI * ncoRe - rawQ * ncoIm;
        sumQ += rawI * ncoIm + rawQ * ncoRe;
        const nextRe = ncoRe * dCos - ncoIm * dSin;
        const nextIm = ncoRe * dSin + ncoIm * dCos;
        ncoRe = nextRe;
        ncoIm = nextIm;
        if ((i & 63) === 63) {
          const invNorm = 1.5 - 0.5 * (ncoRe * ncoRe + ncoIm * ncoIm);
          ncoRe *= invNorm;
          ncoIm *= invNorm;
        }
      } else {
        sumI += rawI;
        sumQ += rawQ;
      }

      midCounter++;
      if (midCounter >= midStep) {
        midCounter = 0;
        const xRe = sumI * invMidStep;
        const xIm = sumQ * invMidStep;
        sumI = 0;
        sumQ = 0;

        // 8th-order Butterworth complex channel filter at midRate (~256 kHz)
        const f1Re = c1b0 * xRe + c1b1 * ch1ReX1 + c1b2 * ch1ReX2 - c1a1 * ch1ReY1 - c1a2 * ch1ReY2;
        ch1ReX2 = ch1ReX1; ch1ReX1 = xRe; ch1ReY2 = ch1ReY1; ch1ReY1 = f1Re;

        const f2Re = c2b0 * f1Re + c2b1 * ch2ReX1 + c2b2 * ch2ReX2 - c2a1 * ch2ReY1 - c2a2 * ch2ReY2;
        ch2ReX2 = ch2ReX1; ch2ReX1 = f1Re; ch2ReY2 = ch2ReY1; ch2ReY1 = f2Re;

        const f3Re = c3b0 * f2Re + c3b1 * ch3ReX1 + c3b2 * ch3ReX2 - c3a1 * ch3ReY1 - c3a2 * ch3ReY2;
        ch3ReX2 = ch3ReX1; ch3ReX1 = f2Re; ch3ReY2 = ch3ReY1; ch3ReY1 = f3Re;

        const filtRe = c4b0 * f3Re + c4b1 * ch4ReX1 + c4b2 * ch4ReX2 - c4a1 * ch4ReY1 - c4a2 * ch4ReY2;
        ch4ReX2 = ch4ReX1; ch4ReX1 = f3Re; ch4ReY2 = ch4ReY1; ch4ReY1 = filtRe;

        const f1Im = c1b0 * xIm + c1b1 * ch1ImX1 + c1b2 * ch1ImX2 - c1a1 * ch1ImY1 - c1a2 * ch1ImY2;
        ch1ImX2 = ch1ImX1; ch1ImX1 = xIm; ch1ImY2 = ch1ImY1; ch1ImY1 = f1Im;

        const f2Im = c2b0 * f1Im + c2b1 * ch2ImX1 + c2b2 * ch2ImX2 - c2a1 * ch2ImY1 - c2a2 * ch2ImY2;
        ch2ImX2 = ch2ImX1; ch2ImX1 = f1Im; ch2ImY2 = ch2ImY1; ch2ImY1 = f2Im;

        const f3Im = c3b0 * f2Im + c3b1 * ch3ImX1 + c3b2 * ch3ImX2 - c3a1 * ch3ImY1 - c3a2 * ch3ImY2;
        ch3ImX2 = ch3ImX1; ch3ImX1 = f2Im; ch3ImY2 = ch3ImY1; ch3ImY1 = f3Im;

        const filtIm = c4b0 * f3Im + c4b1 * ch4ImX1 + c4b2 * ch4ImX2 - c4a1 * ch4ImY1 - c4a2 * ch4ImY2;
        ch4ImX2 = ch4ImX1; ch4ImX1 = f3Im; ch4ImY2 = ch4ImY1; ch4ImY1 = filtIm;

        const magSq = filtRe * filtRe + filtIm * filtIm;
        powerSum += magSq;
        powerCount++;

        if (isFmMode) {
          const cross = filtIm * prevRe - filtRe * prevIm;
          const dot = filtRe * prevRe + filtIm * prevIm;
          const dPhi = Math.atan2(cross, dot + 1e-12);
          prevRe = filtRe;
          prevIm = filtIm;

          this.deemphState += deemphAlpha * (dPhi * fmScale - this.deemphState);
          const x0 = this.deemphState;

          // 4th-order Butterworth MPX anti-aliasing filter before 48 kHz resampling
          const y1 =
            mq1.b0 * x0 +
            mq1.b1 * this.mpx1X1 +
            mq1.b2 * this.mpx1X2 -
            mq1.a1 * this.mpx1Y1 -
            mq1.a2 * this.mpx1Y2;
          this.mpx1X2 = this.mpx1X1;
          this.mpx1X1 = x0;
          this.mpx1Y2 = this.mpx1Y1;
          this.mpx1Y1 = y1;

          const y2 =
            mq2.b0 * y1 +
            mq2.b1 * this.mpx2X1 +
            mq2.b2 * this.mpx2X2 -
            mq2.a1 * this.mpx2Y1 -
            mq2.a2 * this.mpx2Y2;
          this.mpx2X2 = this.mpx2X1;
          this.mpx2X1 = y1;
          this.mpx2Y2 = this.mpx2Y1;
          this.mpx2Y1 = y2;

          this.prevFmOut = this.currFmOut;
          this.currFmOut = y2;
        }

        let currAmAc = 0;
        if (isAmMode) {
          const rawEnv = Math.sqrt(magSq);
          const filtEnv =
            ae.b0 * rawEnv +
            ae.b1 * this.amEnvX1 +
            ae.b2 * this.amEnvX2 -
            ae.a1 * this.amEnvY1 -
            ae.a2 * this.amEnvY2;
          this.amEnvX2 = this.amEnvX1;
          this.amEnvX1 = rawEnv;
          this.amEnvY2 = this.amEnvY1;
          this.amEnvY1 = filtEnv;

          this.amDcState += amDcAlpha * (filtEnv - this.amDcState);
          currAmAc = filtEnv - this.amDcState;
          const agcRate = filtEnv > this.agcEnv ? amAgcAttack : amAgcDecay;
          this.agcEnv += agcRate * (filtEnv - this.agcEnv);
        }

        this.audioPhase += effectiveAudioRate;
        if (this.audioPhase >= midRate && outIdx < maxOutLen) {
          this.audioPhase -= midRate;

          let sample = 0;
          if (isFmMode) {
            const frac = 1 - this.audioPhase / effectiveAudioRate;
            sample = this.prevFmOut + frac * (this.currFmOut - this.prevFmOut);
          } else if (isAmMode) {
            const frac = this.audioPhase / effectiveAudioRate;
            const interpAc = currAmAc - frac * (currAmAc - this.prevAmAc);
            this.agcGain = Math.min(250, 0.22 / Math.max(0.0005, this.agcEnv));
            sample = interpAc * this.agcGain;
          } else if (mode === 'CW') {
            const env = Math.sqrt(magSq);
            const tone = filtRe * Math.cos(this.bfoPhase) - filtIm * Math.sin(this.bfoPhase);
            this.bfoPhase += bfoStep;
            if (this.bfoPhase > Math.PI * 2) this.bfoPhase -= Math.PI * 2;
            const agcRate = env > this.agcEnv ? 0.012 : 0.0002;
            this.agcEnv += agcRate * (env - this.agcEnv);
            this.agcGain = Math.min(35, 0.24 / Math.max(0.006, this.agcEnv));
            sample = tone * this.agcGain;
          } else {
            // Exact Weaver SSB demodulation (45+ dB opposite-sideband rejection, zero HF tone loss)
            const env = Math.sqrt(magSq);
            const ssbRaw =
              filtRe * Math.cos(this.bfoPhase) - side * filtIm * Math.sin(this.bfoPhase);
            this.bfoPhase += bfoStep;
            if (this.bfoPhase > Math.PI * 2) this.bfoPhase -= Math.PI * 2;
            const agcRate = env > this.agcEnv ? 0.012 : 0.00018;
            this.agcEnv += agcRate * (env - this.agcEnv);
            this.agcGain = Math.min(35, 0.22 / Math.max(0.006, this.agcEnv));
            sample = ssbRaw * this.agcGain;
          }

          audio[outIdx++] = Math.tanh(sample);
        }
        if (isAmMode) {
          this.prevAmAc = currAmAc;
        }
      }
    }

    this.ch1ReX1 = ch1ReX1; this.ch1ReX2 = ch1ReX2; this.ch1ReY1 = ch1ReY1; this.ch1ReY2 = ch1ReY2;
    this.ch2ReX1 = ch2ReX1; this.ch2ReX2 = ch2ReX2; this.ch2ReY1 = ch2ReY1; this.ch2ReY2 = ch2ReY2;
    this.ch3ReX1 = ch3ReX1; this.ch3ReX2 = ch3ReX2; this.ch3ReY1 = ch3ReY1; this.ch3ReY2 = ch3ReY2;
    this.ch4ReX1 = ch4ReX1; this.ch4ReX2 = ch4ReX2; this.ch4ReY1 = ch4ReY1; this.ch4ReY2 = ch4ReY2;
    this.ch1ImX1 = ch1ImX1; this.ch1ImX2 = ch1ImX2; this.ch1ImY1 = ch1ImY1; this.ch1ImY2 = ch1ImY2;
    this.ch2ImX1 = ch2ImX1; this.ch2ImX2 = ch2ImX2; this.ch2ImY1 = ch2ImY1; this.ch2ImY2 = ch2ImY2;
    this.ch3ImX1 = ch3ImX1; this.ch3ImX2 = ch3ImX2; this.ch3ImY1 = ch3ImY1; this.ch3ImY2 = ch3ImY2;
    this.ch4ImX1 = ch4ImX1; this.ch4ImX2 = ch4ImX2; this.ch4ImY1 = ch4ImY1; this.ch4ImY2 = ch4ImY2;
    this.dcI = dcI;
    this.dcQ = dcQ;
    this.ncoRe = ncoRe;
    this.ncoIm = ncoIm;
    this.sumI = sumI;
    this.sumQ = sumQ;
    this.midCounter = midCounter;
    this.prevRe = prevRe;
    this.prevIm = prevIm;

    const avgMagSq = powerSum / Math.max(1, powerCount);
    const instantDb = 10 * Math.log10(Math.max(avgMagSq, 1e-10));
    this.smoothedPower = 0.7 * this.smoothedPower + 0.3 * instantDb;

    const squelchEnabled =
      mode === 'NFM' || mode === 'AM' || mode === 'APRS' || mode === 'ACARS' || mode === 'DSC';
    const squelchOpen = !squelchEnabled || this.smoothedPower >= this.squelchDb;

    if (!squelchOpen && !isPacketDecoderMode) {
      audio.fill(0, 0, outIdx);
    }

    if (pushToAudio && squelchOpen && this.audioCtx && this.audioCtx.state === 'running' && outIdx > 0) {
      if (this.workletNode) {
        const chunk = audio.slice(0, outIdx);
        this.workletNode.port.postMessage(chunk, [chunk.buffer]);
      } else {
        const mask = this.ringSize - 1;
        for (let i = 0; i < outIdx; i++) {
          this.ringBuffer[this.writePos] = audio[i];
          this.writePos = (this.writePos + 1) & mask;
        }
        // Keep buffered audio latency <= ~450 ms (21504 samples @ 48 kHz)
        const avail = this.getBufferedCount();
        if (avail > 21504) {
          this.readPos = (this.writePos - 8192) & mask;
        }
      }
    }

    if (this.isRecording && squelchOpen && outIdx > 0) {
      this.recordedChunks.push(audio.slice(0, outIdx));
    }

    return {
      audio: audio.subarray(0, outIdx),
      signalDb: this.smoothedPower,
      squelchOpen,
    };
  }

  /**
   * Feeds external 48 kHz mono audio (e.g., PC Soundcard line-in/mic)
   * into the WebAudio monitor output and/or WAV recorder with phase-continuous
   * sample-rate & clock-drift compensation to eliminate micro-dropouts.
   */
  pushExternalAudio(samples: Float32Array, pushToSpeaker: boolean): void {
    const len = samples.length;
    if (len === 0) return;

    if (pushToSpeaker && this.audioCtx && this.audioCtx.state === 'running') {
      const audioRate = this.audioCtx.sampleRate || 48000;
      const avail = this.getBufferedCount();
      const driftErr = avail - 7168;
      const driftAdjust = Math.max(-0.004, Math.min(0.004, -driftErr / 1_500_000));
      const inStep = (48000 / audioRate) / (1 + driftAdjust);

      if (!this.extHasPrev) {
        this.extPrevSample = samples[0];
        this.extHasPrev = true;
        this.extResampPhase = 0;
      }

      const maxOut = Math.ceil((len + 4) / inStep);
      const outChunk = new Float32Array(maxOut);
      let outIdx = 0;
      let t = this.extResampPhase;

      while (t < len - 1 && outIdx < maxOut) {
        let val: number;
        if (t < 0) {
          const frac = t + 1;
          val = this.extPrevSample + frac * (samples[0] - this.extPrevSample);
        } else {
          const idx = Math.floor(t);
          const frac = t - idx;
          val = samples[idx] + frac * (samples[idx + 1] - samples[idx]);
        }
        outChunk[outIdx++] = val;
        t += inStep;
      }
      this.extResampPhase = t - len;
      this.extPrevSample = samples[len - 1];

      if (outIdx > 0) {
        const finalOut = outChunk.subarray(0, outIdx);
        if (this.workletNode) {
          const msg = finalOut.slice();
          this.workletNode.port.postMessage(msg, [msg.buffer]);
          this.remoteBufferedCount += outIdx;
        } else {
          const mask = this.ringSize - 1;
          for (let i = 0; i < outIdx; i++) {
            this.ringBuffer[this.writePos] = finalOut[i];
            this.writePos = (this.writePos + 1) & mask;
          }
          const postAvail = this.getBufferedCount();
          if (postAvail > 28672) {
            this.readPos = (this.writePos - 10240) & mask;
          }
        }
      }
    }

    if (this.isRecording) {
      this.recordedChunks.push(samples.slice());
    }
  }

  dispose(): void {
    this.workletNode?.disconnect();
    this.scriptNode?.disconnect();
    this.gainNode?.disconnect();
    if (this.audioCtx) {
      void this.audioCtx.close();
    }
    this.workletNode = null;
    this.scriptNode = null;
    this.audioCtx = null;
    this.audioInitPromise = null;
  }
}
