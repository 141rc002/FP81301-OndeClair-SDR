// ---------------------------------------------------------------------------
// Additional Real TypeScript DSP Decoders:
// 1. WwvbTimeDecoder  — VLF atomic clocks (WWVB 60 kHz / DCF77 77.5 kHz / MSF 60 kHz)
// 2. SitorBDecoder    — Maritime SITOR-B / AMTOR-FEC (CCIR-476 100 bd 170 Hz shift)
// 3. ThrobDecoder     — THROB-4 / THROB-2 9-tone dual-tone weak-signal HF chat
// 4. parseSynopMetar  — Real WMO SYNOP / SHIP & ICAO METAR weather bulletin parser
// 5. CtcssDecoder     — 50-tone CTCSS/PL sub-audible analyzer (67.0–254.1 Hz) + 1750 Hz burst
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function goertzelPower(
  buf: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sampleRateHz: number
): number {
  if (len <= 0) return 0;
  const omega = (2 * Math.PI * freqHz) / sampleRateHz;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  const end = start + len;
  for (let i = start; i < end; i++) {
    const w = buf[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = w;
  }
  const real = s1 - s2 * Math.cos(omega);
  const imag = s2 * Math.sin(omega);
  return (real * real + imag * imag) / (len * len);
}

function toDb(pow: number): number {
  return 10 * Math.log10(Math.max(pow, 1e-12));
}

// ---------------------------------------------------------------------------
// 1. WWVB / DCF77 / MSF VLF Atomic Clock Decoder
// ---------------------------------------------------------------------------

export type VlfClockProto = 'WWVB' | 'DCF77' | 'MSF';

export interface VlfDecodedClock {
  proto: VlfClockProto;
  utc: string;
  dateLabel: string;
  rawBits: string;
}

export interface WwvbState {
  protocol: VlfClockProto;
  statusLabel: string;
  carrierLocked: boolean;
  snrDb: number;
  carrierDropPct: number;
  bitIndex: number;
  currentBits: string; // '0', '1', 'M' per second
  lastDecoded: VlfDecodedClock | null;
  validFrames: number;
}

export class WwvbTimeDecoder {
  private readonly sampleRate: number;
  private protocol: VlfClockProto = 'WWVB';
  private sliceLen: number; // 20 ms
  private sliceIdx = 0;
  private sliceSumSq = 0;

  private envHigh = 0;
  private envLow = 0;
  private warmup = 0;
  private inDrop = false;
  private dropMs = 0;
  private highMs = 0;
  private snrDb = 0;
  private carrierDropPct = 0;
  private carrierLocked = false;
  private lockSlices = 0;

  private bits: ('0' | '1' | 'M')[] = [];
  private prevWasMarker = false;
  private lastDecoded: VlfDecodedClock | null = null;
  private validFrames = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.sliceLen = Math.max(64, Math.round(sampleRate * 0.02)); // 20 ms
  }

  setProtocol(proto: VlfClockProto): void {
    if (proto === this.protocol) return;
    this.protocol = proto;
    this.bits = [];
    this.prevWasMarker = false;
  }

  reset(): void {
    this.sliceIdx = 0;
    this.sliceSumSq = 0;
    this.envHigh = 0;
    this.envLow = 0;
    this.warmup = 0;
    this.inDrop = false;
    this.dropMs = 0;
    this.highMs = 0;
    this.snrDb = 0;
    this.carrierDropPct = 0;
    this.carrierLocked = false;
    this.lockSlices = 0;
    this.bits = [];
    this.prevWasMarker = false;
    this.lastDecoded = null;
    this.validFrames = 0;
  }

  private bitVal(idx: number): number {
    return this.bits[idx] === '1' ? 1 : 0;
  }

  private tryDecodeFrame(): void {
    if (this.bits.length < 59) return;
    const rawBits = this.bits.slice(0, 60).join('');

    if (this.protocol === 'WWVB') {
      // WWVB markers at 0, 9, 19, 29, 39, 49, 59 (within shifted 60s frame)
      const minute =
        this.bitVal(1) * 40 + this.bitVal(2) * 20 + this.bitVal(3) * 10 +
        this.bitVal(5) * 8 + this.bitVal(6) * 4 + this.bitVal(7) * 2 + this.bitVal(8);
      const hour =
        this.bitVal(12) * 20 + this.bitVal(13) * 10 +
        this.bitVal(15) * 8 + this.bitVal(16) * 4 + this.bitVal(17) * 2 + this.bitVal(18);
      const doy =
        this.bitVal(22) * 200 + this.bitVal(23) * 100 +
        this.bitVal(25) * 80 + this.bitVal(26) * 40 + this.bitVal(27) * 20 + this.bitVal(28) * 10 +
        this.bitVal(30) * 8 + this.bitVal(31) * 4 + this.bitVal(32) * 2 + this.bitVal(33);
      const year2 =
        this.bitVal(45) * 80 + this.bitVal(46) * 40 + this.bitVal(47) * 20 + this.bitVal(48) * 10 +
        this.bitVal(50) * 8 + this.bitVal(51) * 4 + this.bitVal(52) * 2 + this.bitVal(53);

      if (minute <= 59 && hour <= 23 && doy >= 1 && doy <= 366 && year2 <= 99) {
        this.validFrames++;
        this.lastDecoded = {
          proto: 'WWVB',
          utc: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00 UTC`,
          dateLabel: `20${String(year2).padStart(2, '0')} · Jour ${doy}`,
          rawBits,
        };
      }
    } else if (this.protocol === 'DCF77') {
      // DCF77 parity checks: min (21..27 + P1 at 28), hour (29..34 + P2 at 35)
      let pMin = 0;
      for (let i = 21; i <= 28; i++) pMin ^= this.bitVal(i);
      let pHour = 0;
      for (let i = 29; i <= 35; i++) pHour ^= this.bitVal(i);
      if (pMin !== 0 || pHour !== 0) return;

      const minute =
        this.bitVal(21) + this.bitVal(22) * 2 + this.bitVal(23) * 4 + this.bitVal(24) * 8 +
        this.bitVal(25) * 10 + this.bitVal(26) * 20 + this.bitVal(27) * 40;
      const hour =
        this.bitVal(29) + this.bitVal(30) * 2 + this.bitVal(31) * 4 + this.bitVal(32) * 8 +
        this.bitVal(33) * 10 + this.bitVal(34) * 20;
      const day =
        this.bitVal(36) + this.bitVal(37) * 2 + this.bitVal(38) * 4 + this.bitVal(39) * 8 +
        this.bitVal(40) * 10 + this.bitVal(41) * 20;
      const month =
        this.bitVal(45) + this.bitVal(46) * 2 + this.bitVal(47) * 4 + this.bitVal(48) * 8 +
        this.bitVal(49) * 10;
      const year2 =
        this.bitVal(50) + this.bitVal(51) * 2 + this.bitVal(52) * 4 + this.bitVal(53) * 8 +
        this.bitVal(54) * 10 + this.bitVal(55) * 20 + this.bitVal(56) * 40 + this.bitVal(57) * 80;

      if (minute <= 59 && hour <= 23 && day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        this.validFrames++;
        this.lastDecoded = {
          proto: 'DCF77',
          utc: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00 CET`,
          dateLabel: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/20${String(year2).padStart(2, '0')}`,
          rawBits,
        };
      }
    } else {
      // MSF 60 kHz (UTC UK)
      const year2 =
        this.bitVal(17) * 80 + this.bitVal(18) * 40 + this.bitVal(19) * 20 + this.bitVal(20) * 10 +
        this.bitVal(21) * 8 + this.bitVal(22) * 4 + this.bitVal(23) * 2 + this.bitVal(24);
      const month =
        this.bitVal(25) * 10 + this.bitVal(26) * 8 + this.bitVal(27) * 4 + this.bitVal(28) * 2 + this.bitVal(29);
      const day =
        this.bitVal(30) * 20 + this.bitVal(31) * 10 +
        this.bitVal(32) * 8 + this.bitVal(33) * 4 + this.bitVal(34) * 2 + this.bitVal(35);
      const hour =
        this.bitVal(39) * 20 + this.bitVal(40) * 10 +
        this.bitVal(41) * 8 + this.bitVal(42) * 4 + this.bitVal(43) * 2 + this.bitVal(44);
      const minute =
        this.bitVal(45) * 40 + this.bitVal(46) * 20 + this.bitVal(47) * 10 +
        this.bitVal(48) * 8 + this.bitVal(49) * 4 + this.bitVal(50) * 2 + this.bitVal(51);

      if (minute <= 59 && hour <= 23 && day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        this.validFrames++;
        this.lastDecoded = {
          proto: 'MSF',
          utc: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00 UTC`,
          dateLabel: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/20${String(year2).padStart(2, '0')}`,
          rawBits,
        };
      }
    }
  }

  private pushSymbol(sym: '0' | '1' | 'M'): void {
    if (this.protocol === 'WWVB') {
      if (sym === 'M' && this.prevWasMarker) {
        this.tryDecodeFrame();
        this.bits = ['M'];
        this.prevWasMarker = true;
        return;
      }
      this.prevWasMarker = sym === 'M';
    } else if (sym === 'M') {
      this.tryDecodeFrame();
      this.bits = [];
      return;
    }
    this.bits.push(sym);
    if (this.bits.length > 62) this.bits.shift();
  }

  private analyzeSlice(rms: number): void {
    const sliceMs = 20;
    if (this.warmup < 10) {
      this.envHigh = Math.max(this.envHigh, rms);
      this.envLow = this.warmup === 0 ? rms : Math.min(this.envLow, rms);
      this.warmup++;
      return;
    }

    if (rms > this.envHigh) this.envHigh = this.envHigh * 0.7 + rms * 0.3;
    else this.envHigh = this.envHigh * 0.992 + rms * 0.008;

    if (rms < this.envLow) this.envLow = this.envLow * 0.7 + rms * 0.3;
    else this.envLow = this.envLow * 0.992 + rms * 0.008;

    const ratioDb = toDb(this.envHigh * this.envHigh) - toDb(Math.max(1e-12, this.envLow * this.envLow));
    this.snrDb = this.snrDb * 0.75 + ratioDb * 0.25;
    const dropFrac = clamp(1 - rms / Math.max(1e-6, this.envHigh), 0, 1);
    this.carrierDropPct = Math.round(dropFrac * 100);

    // Require genuine modulation contrast (>= 7 dB envelope dip vs full carrier)
    const modulated = ratioDb >= 7.0 && this.envHigh > 0.01;
    if (modulated) this.lockSlices = Math.min(40, this.lockSlices + 1);
    else this.lockSlices = Math.max(0, this.lockSlices - 1);
    this.carrierLocked = this.lockSlices >= 12;

    if (!this.carrierLocked) {
      this.inDrop = false;
      this.dropMs = 0;
      this.highMs = 0;
      return;
    }

    const thresh = (this.envHigh + this.envLow) * 0.52;
    const isLow = rms < thresh;

    if (isLow) {
      if (!this.inDrop) {
        this.inDrop = true;
        this.dropMs = sliceMs;
        // Missing pulse at sec 59 in DCF77 (>= 1700 ms high)
        if (this.protocol === 'DCF77' && this.highMs >= 1600) {
          this.pushSymbol('M');
        }
        this.highMs = 0;
      } else {
        this.dropMs += sliceMs;
      }
    } else {
      if (this.inDrop) {
        const d = this.dropMs;
        this.inDrop = false;
        this.dropMs = 0;
        if (this.protocol === 'WWVB') {
          if (d >= 120 && d < 350) this.pushSymbol('0');
          else if (d >= 350 && d < 660) this.pushSymbol('1');
          else if (d >= 660 && d < 1050) this.pushSymbol('M');
        } else if (this.protocol === 'DCF77') {
          if (d >= 55 && d < 155) this.pushSymbol('0');
          else if (d >= 155 && d < 310) this.pushSymbol('1');
        } else {
          // MSF
          if (d >= 55 && d < 155) this.pushSymbol('0');
          else if (d >= 155 && d < 350) this.pushSymbol('1');
          else if (d >= 350 && d < 680) this.pushSymbol('M');
        }
      }
      this.highMs += sliceMs;
    }
  }

  processAudio(audio: Float32Array): WwvbState {
    for (let i = 0; i < audio.length; i++) {
      const s = audio[i];
      this.sliceSumSq += s * s;
      this.sliceIdx++;
      if (this.sliceIdx >= this.sliceLen) {
        const rms = Math.sqrt(this.sliceSumSq / this.sliceLen);
        this.sliceIdx = 0;
        this.sliceSumSq = 0;
        this.analyzeSlice(rms);
      }
    }
    return this.getState();
  }

  getState(): WwvbState {
    const label = this.carrierLocked
      ? `PORTEUSE ${this.protocol} VERROUILLÉE (contraste ${this.snrDb.toFixed(1)} dB)`
      : `Attente porteuse horaire ${this.protocol} (creux 100–800 ms)…`;
    return {
      protocol: this.protocol,
      statusLabel: label,
      carrierLocked: this.carrierLocked,
      snrDb: Math.round(this.snrDb * 10) / 10,
      carrierDropPct: this.carrierDropPct,
      bitIndex: this.bits.length,
      currentBits: this.bits.slice(-60).join(''),
      lastDecoded: this.lastDecoded,
      validFrames: this.validFrames,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. SITOR-B / AMTOR-FEC Maritime Decoder (100 bd, 170 Hz shift, CCIR-476)
// ---------------------------------------------------------------------------

// Real CCIR-476 7-bit symbols (exact weight = 4 ones, 3 zeros; LSB-first integer)
const CCIR476_LETTERS: Record<number, string> = {
  0x47: 'A', 0x72: 'B', 0x1d: 'C', 0x53: 'D', 0x56: 'E', 0x1b: 'F',
  0x35: 'G', 0x69: 'H', 0x4d: 'I', 0x17: 'J', 0x1e: 'K', 0x65: 'L',
  0x39: 'M', 0x59: 'N', 0x71: 'O', 0x2d: 'P', 0x2e: 'Q', 0x55: 'R',
  0x4b: 'S', 0x74: 'T', 0x4e: 'U', 0x3c: 'V', 0x27: 'W', 0x3a: 'X',
  0x2b: 'Y', 0x63: 'Z', 0x5a: '\r', 0x6c: '\n', 0x5c: ' ',
};

const CCIR476_FIGURES: Record<number, string> = {
  0x47: '-', 0x72: '?', 0x1d: ':', 0x53: '$', 0x56: '3', 0x1b: '!',
  0x35: '&', 0x69: '#', 0x4d: '8', 0x17: "'", 0x1e: '(', 0x65: ')',
  0x39: '.', 0x59: ',', 0x71: '9', 0x2d: '0', 0x2e: '1', 0x55: '4',
  0x4b: '\'', 0x74: '5', 0x4e: '7', 0x3c: '=', 0x27: '2', 0x3a: '/',
  0x2b: '6', 0x63: '+', 0x5a: '\r', 0x6c: '\n', 0x5c: ' ',
};

const CCIR476_LTRS = 0x36; // 0110110 (weight 4)
const CCIR476_FIGS = 0x66; // 1100110 (weight 4)
const CCIR476_ALPHA = 0x0f; // 0001111 (weight 4)
const CCIR476_BETA = 0x33; // 0110011 (weight 4)

function popcount7(v: number): number {
  let c = 0;
  let x = v & 0x7f;
  while (x) {
    c += x & 1;
    x >>= 1;
  }
  return c;
}

export interface SitorState {
  statusLabel: string;
  carrierLocked: boolean;
  centerHz: number;
  reverse: boolean;
  snrDb: number;
  validRatioPct: number;
  validSymbols: number;
  decodedText: string;
}

export class SitorBDecoder {
  private readonly sampleRate: number;
  private readonly spb: number; // 480 samples @ 48 kHz for 100 bd
  private centerHz = 1700;
  private reverse = true; // ITU-R M.476/M.540 standard USB: Mark(1) = -85 Hz, Space(0) = +85 Hz
  private readonly shiftHz = 170;

  private markPhase = 0;
  private spacePhase = 0;
  private mI: number[];
  private mQ: number[];
  private sI: number[];
  private sQ: number[];
  private corrIdx = 0;
  private sumMI = 0;
  private sumMQ = 0;
  private sumSI = 0;
  private sumSQ = 0;

  private meterBuf: Float32Array;
  private meterIdx = 0;
  private snrDb = 0;
  private carrierLocked = false;
  private lockHold = 0;
  private sampleInBit = 0;

  private bitCount = 0;
  private shiftReg7 = 0;
  private figs = false;
  private totalChecked = 0;
  private validSymbols = 0;
  private decodedText = '';

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.spb = Math.max(16, Math.round(sampleRate / 100));
    this.mI = new Array(this.spb).fill(0);
    this.mQ = new Array(this.spb).fill(0);
    this.sI = new Array(this.spb).fill(0);
    this.sQ = new Array(this.spb).fill(0);
    this.meterBuf = new Float32Array(Math.round(sampleRate * 0.08));
  }

  setCenterHz(hz: number): void {
    this.centerHz = clamp(Math.round(hz), 600, 2600);
  }

  setReverse(rev: boolean): void {
    this.reverse = rev;
  }

  reset(): void {
    this.mI.fill(0);
    this.mQ.fill(0);
    this.sI.fill(0);
    this.sQ.fill(0);
    this.corrIdx = 0;
    this.sumMI = 0;
    this.sumMQ = 0;
    this.sumSI = 0;
    this.sumSQ = 0;
    this.meterBuf.fill(0);
    this.meterIdx = 0;
    this.snrDb = 0;
    this.carrierLocked = false;
    this.lockHold = 0;
    this.sampleInBit = 0;
    this.bitCount = 0;
    this.shiftReg7 = 0;
    this.figs = false;
    this.totalChecked = 0;
    this.validSymbols = 0;
    this.decodedText = '';
  }

  private analyzeMeter(): void {
    const n = this.meterBuf.length;
    const markHz = this.centerHz + (this.reverse ? -this.shiftHz / 2 : this.shiftHz / 2);
    const spaceHz = this.centerHz + (this.reverse ? this.shiftHz / 2 : -this.shiftHz / 2);
    const pM = goertzelPower(this.meterBuf, 0, n, markHz, this.sampleRate);
    const pS = goertzelPower(this.meterBuf, 0, n, spaceHz, this.sampleRate);
    const pN =
      (goertzelPower(this.meterBuf, 0, n, this.centerHz - 360, this.sampleRate) +
        goertzelPower(this.meterBuf, 0, n, this.centerHz + 360, this.sampleRate)) /
      2;
    const peak = Math.max(pM, pS);
    const snr = toDb(peak) - toDb(Math.max(1e-12, pN));
    this.snrDb = this.snrDb * 0.6 + snr * 0.4;
    if (snr >= 8.5 && toDb(peak) > -56) {
      this.carrierLocked = true;
      this.lockHold = 10;
    } else if (this.lockHold > 0) {
      this.lockHold--;
      if (this.lockHold === 0) this.carrierLocked = false;
    }
  }

  private pushBit(bit: number): void {
    this.shiftReg7 = ((this.shiftReg7 >> 1) | ((bit & 1) << 6)) & 0x7f;
    this.bitCount++;
    if (this.bitCount < 7) return;

    const w = popcount7(this.shiftReg7);
    this.totalChecked++;
    if (w !== 4) {
      // Try sliding 1 bit until we land on valid CCIR-476 weight-4 alignment
      this.bitCount = 6;
      return;
    }

    this.bitCount = 0;
    this.validSymbols++;
    const sym = this.shiftReg7;
    if (sym === CCIR476_ALPHA || sym === CCIR476_BETA) return;
    if (sym === CCIR476_LTRS) {
      this.figs = false;
      return;
    }
    if (sym === CCIR476_FIGS) {
      this.figs = true;
      return;
    }
    const ch = this.figs ? CCIR476_FIGURES[sym] : CCIR476_LETTERS[sym];
    if (ch && ch !== '\r') {
      this.decodedText = (this.decodedText + ch).slice(-1600);
    }
  }

  processAudio(audio: Float32Array): SitorState {
    const markHz = this.centerHz + (this.reverse ? -this.shiftHz / 2 : this.shiftHz / 2);
    const spaceHz = this.centerHz + (this.reverse ? this.shiftHz / 2 : -this.shiftHz / 2);
    const dM = (2 * Math.PI * markHz) / this.sampleRate;
    const dS = (2 * Math.PI * spaceHz) / this.sampleRate;

    for (let i = 0; i < audio.length; i++) {
      const s = audio[i];
      this.meterBuf[this.meterIdx++] = s;
      if (this.meterIdx >= this.meterBuf.length) {
        this.meterIdx = 0;
        this.analyzeMeter();
      }

      const ci = this.corrIdx;
      const mi = s * Math.cos(this.markPhase);
      const mq = s * Math.sin(this.markPhase);
      const si = s * Math.cos(this.spacePhase);
      const sq = s * Math.sin(this.spacePhase);
      this.sumMI += mi - this.mI[ci];
      this.sumMQ += mq - this.mQ[ci];
      this.sumSI += si - this.sI[ci];
      this.sumSQ += sq - this.sQ[ci];
      this.mI[ci] = mi;
      this.mQ[ci] = mq;
      this.sI[ci] = si;
      this.sQ[ci] = sq;
      this.corrIdx = (ci + 1) % this.spb;

      this.markPhase += dM;
      if (this.markPhase >= Math.PI * 2) this.markPhase -= Math.PI * 2;
      this.spacePhase += dS;
      if (this.spacePhase >= Math.PI * 2) this.spacePhase -= Math.PI * 2;

      this.sampleInBit++;
      if (this.sampleInBit >= this.spb) {
        this.sampleInBit = 0;
        if (this.carrierLocked) {
          const mp = this.sumMI * this.sumMI + this.sumMQ * this.sumMQ;
          const sp = this.sumSI * this.sumSI + this.sumSQ * this.sumSQ;
          this.pushBit(mp >= sp ? 1 : 0);
        }
      }
    }
    return this.getState();
  }

  getState(): SitorState {
    const validRatioPct =
      this.totalChecked > 0
        ? Math.round((this.validSymbols / this.totalChecked) * 100)
        : 0;
    return {
      statusLabel: this.carrierLocked
        ? `PORTEUSE SITOR-B VERROUILLÉE (${this.centerHz} Hz)`
        : 'Attente signal maritime SITOR-B / AMTOR-FEC (100 bd · 170 Hz)…',
      carrierLocked: this.carrierLocked,
      centerHz: this.centerHz,
      reverse: this.reverse,
      snrDb: Math.round(this.snrDb * 10) / 10,
      validRatioPct,
      validSymbols: this.validSymbols,
      decodedText: this.decodedText,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. THROB-4 / THROB-2 Decoder (9-tone dual-tone narrowband HF chat)
// ---------------------------------------------------------------------------

// Subset of 36 pairs (C(9,2)=36) mapped to common characters
const THROB_CHARS = ' AEIOURSTNLHDCMFPGBWYVKJXQZ0123456789';

export interface ThrobState {
  statusLabel: string;
  carrierLocked: boolean;
  centerHz: number;
  speed: 2 | 4;
  snrDb: number;
  toneBarsDb: Float32Array;
  activeTones: [number, number];
  decodedText: string;
}

export class ThrobDecoder {
  private readonly sampleRate: number;
  private centerHz = 1500;
  private speed: 2 | 4 = 4;
  private buf: Float32Array;
  private idx = 0;
  private symLen: number;
  private toneBarsDb = new Float32Array(9).fill(-90);
  private activeTones: [number, number] = [-1, -1];
  private snrDb = 0;
  private lockHits = 0;
  private carrierLocked = false;
  private decodedText = '';

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.symLen = Math.round(sampleRate / 4); // 250 ms for THROB-4
    this.buf = new Float32Array(this.symLen);
  }

  setCenterHz(hz: number): void {
    this.centerHz = clamp(Math.round(hz), 800, 2200);
  }

  setSpeed(speed: 2 | 4): void {
    if (speed === this.speed) return;
    this.speed = speed;
    this.symLen = Math.round(this.sampleRate / speed);
    this.buf = new Float32Array(this.symLen);
    this.idx = 0;
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.toneBarsDb.fill(-90);
    this.activeTones = [-1, -1];
    this.snrDb = 0;
    this.lockHits = 0;
    this.carrierLocked = false;
    this.decodedText = '';
  }

  private analyzeSymbol(): void {
    const stepHz = this.speed === 4 ? 8.0 : 7.8125;
    const startHz = this.centerHz - 4 * stepHz;
    const powers: { k: number; p: number }[] = [];
    let sumPow = 0;

    for (let k = 0; k < 9; k++) {
      const p = goertzelPower(this.buf, 0, this.symLen, startHz + k * stepHz, this.sampleRate);
      powers.push({ k, p });
      sumPow += p;
      this.toneBarsDb[k] = this.toneBarsDb[k] * 0.4 + toDb(p) * 0.6;
    }

    powers.sort((a, b) => b.p - a.p);
    const p1 = powers[0];
    const p2 = powers[1];
    const noiseIn = Math.max(1e-12, (sumPow - p1.p - p2.p) / 7);
    const nOut =
      (goertzelPower(this.buf, 0, this.symLen, this.centerHz - 140, this.sampleRate) +
        goertzelPower(this.buf, 0, this.symLen, this.centerHz + 140, this.sampleRate)) /
      2;
    const noiseRef = Math.max(noiseIn, nOut);
    const snr = toDb(p2.p) - toDb(noiseRef);
    this.snrDb = this.snrDb * 0.5 + snr * 0.5;

    // Require BOTH top tones clearly above remaining 7 tones & out-of-band noise
    if (snr >= 10.5 && toDb(p2.p) > -60 && p2.p >= noiseIn * 10) {
      this.lockHits = Math.min(10, this.lockHits + 1);
    } else {
      this.lockHits = Math.max(0, this.lockHits - 1);
    }
    this.carrierLocked = this.lockHits >= 3;

    if (this.carrierLocked) {
      const a = Math.min(p1.k, p2.k);
      const b = Math.max(p1.k, p2.k);
      this.activeTones = [a, b];
      // Canonical pair index for 0 <= a < b <= 8
      let idx = 0;
      for (let i = 0; i < a; i++) idx += 8 - i;
      idx += b - a - 1;
      const ch = THROB_CHARS[idx];
      if (ch) this.decodedText = (this.decodedText + ch).slice(-1200);
    } else {
      this.activeTones = [-1, -1];
    }
  }

  processAudio(audio: Float32Array): ThrobState {
    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.symLen) {
        this.idx = 0;
        this.analyzeSymbol();
      }
    }
    return this.getState();
  }

  getState(): ThrobState {
    return {
      statusLabel: this.carrierLocked
        ? `PORTEUSE THROB-${this.speed} VERROUILLÉE`
        : `Attente signal THROB-${this.speed} (9 tons · bi-tonal)…`,
      carrierLocked: this.carrierLocked,
      centerHz: this.centerHz,
      speed: this.speed,
      snrDb: Math.round(this.snrDb * 10) / 10,
      toneBarsDb: this.toneBarsDb,
      activeTones: this.activeTones,
      decodedText: this.decodedText,
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Real WMO SYNOP / SHIP & ICAO METAR Weather Bulletin Parser
// ---------------------------------------------------------------------------

export interface WeatherReport {
  id: string;
  kind: 'METAR' | 'SYNOP' | 'SHIP';
  station: string;
  obsTime: string;
  wind?: string;
  visibility?: string;
  tempC?: number;
  dewC?: number;
  pressureHpa?: number;
  clouds?: string;
  phenomena?: string;
  raw: string;
}

const WX_FR: Record<string, string> = {
  RA: 'Pluie',
  SN: 'Neige',
  DZ: 'Bruine',
  FG: 'Brouillard',
  BR: 'Brume',
  TS: 'Orage',
  SH: 'Averses',
  FZ: 'Verglaçant',
  HZ: 'Brume sèche',
  GR: 'Grêle',
  SG: 'Neige en grains',
};

const KNOWN_STATIONS: Record<string, string> = {
  LFVP: 'Saint-Pierre (SPM)',
  CYQX: 'Gander (NL)',
  CYYT: 'St. John’s (NL)',
  CYJT: 'Stephenville (NL)',
  CYHZ: 'Halifax (NS)',
  LFPG: 'Paris CDG',
  LFRB: 'Brest Bretagne',
  '71805': 'Saint-Pierre (WMO)',
  '71801': 'St. John’s (WMO)',
  '71803': 'Gander (WMO)',
};

export function parseSynopMetarText(input: string): WeatherReport[] {
  const reports: WeatherReport[] = [];
  const text = input.toUpperCase().replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return reports;

  // 1. Parse METAR / SPECI lines
  const metarRe = /(?:METAR|SPECI)?\s*([A-Z]{4})\s+(\d{2})(\d{2})(\d{2})Z\s+([^=]+)/g;
  let m: RegExpExecArray | null;
  while ((m = metarRe.exec(text)) !== null) {
    const icao = m[1];
    const day = m[2];
    const hh = m[3];
    const mm = m[4];
    const body = m[5].trim();
    const tokens = body.split(' ');
    const r: WeatherReport = {
      id: `metar-${icao}-${hh}${mm}-${reports.length}`,
      kind: 'METAR',
      station: KNOWN_STATIONS[icao] ? `${icao} · ${KNOWN_STATIONS[icao]}` : icao,
      obsTime: `J${day} ${hh}:${mm} UTC`,
      raw: `${icao} ${day}${hh}${mm}Z ${body.slice(0, 120)}`,
    };
    const clouds: string[] = [];
    const wx: string[] = [];
    for (const tok of tokens) {
      const wm = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT$/.exec(tok);
      if (wm) {
        r.wind = `${wm[1]}° · ${Number(wm[2])} kt${wm[3] ? ` (raf. ${Number(wm[3])} kt)` : ''}`;
        continue;
      }
      if (/^\d{4}$/.test(tok)) {
        r.visibility = Number(tok) >= 9999 ? '≥ 10 km' : `${Number(tok)} m`;
        continue;
      }
      const sm = /^(\d+)SM$/.exec(tok);
      if (sm) {
        r.visibility = `${Math.round(Number(sm[1]) * 1.609)} km (${sm[1]} SM)`;
        continue;
      }
      const tm = /^(M?\d{2})\/(M?\d{2})$/.exec(tok);
      if (tm) {
        r.tempC = tm[1].startsWith('M') ? -Number(tm[1].slice(1)) : Number(tm[1]);
        r.dewC = tm[2].startsWith('M') ? -Number(tm[2].slice(1)) : Number(tm[2]);
        continue;
      }
      const qm = /^Q(\d{4})$/.exec(tok);
      if (qm) {
        r.pressureHpa = Number(qm[1]);
        continue;
      }
      const am = /^A(\d{4})$/.exec(tok);
      if (am) {
        r.pressureHpa = Math.round((Number(am[1]) / 100) * 33.8639);
        continue;
      }
      const cm = /^(FEW|SCT|BKN|OVC)(\d{3})$/.exec(tok);
      if (cm) {
        clouds.push(`${cm[1]} ${Number(cm[2]) * 100} ft`);
        continue;
      }
      const wm2 = /^[+-]?([A-Z]{2})([A-Z]{2})?$/.exec(tok);
      if (wm2 && WX_FR[wm2[1]]) {
        wx.push(WX_FR[wm2[1]] + (wm2[2] && WX_FR[wm2[2]] ? ` / ${WX_FR[wm2[2]]}` : ''));
      }
    }
    if (clouds.length) r.clouds = clouds.join(', ');
    if (wx.length) r.phenomena = wx.join(', ');
    if (r.wind || r.tempC !== undefined || r.pressureHpa !== undefined) {
      reports.push(r);
    }
  }

  // 2. Parse WMO SYNOP / SHIP (AAXX / BBXX)
  const synopRe = /\b(AAXX|BBXX)\s+(\d{4}[0-9/])\s+(\d{5}|[A-Z0-9]{4,7})\s+([^=]+)/g;
  while ((m = synopRe.exec(text)) !== null) {
    const kind = m[1] === 'AAXX' ? 'SYNOP' : 'SHIP';
    const day = m[2].slice(0, 2);
    const hh = m[2].slice(2, 4);
    const id = m[3];
    const body = m[4].trim();
    const groups = body.split(' ');
    const r: WeatherReport = {
      id: `synop-${id}-${hh}-${reports.length}`,
      kind,
      station: KNOWN_STATIONS[id] ? `${id} · ${KNOWN_STATIONS[id]}` : id,
      obsTime: `J${day} ${hh}:00 UTC`,
      raw: `${m[1]} ${m[2]} ${id} ${body.slice(0, 120)}`,
    };
    // Look for standard groups: Nddff (idx 2), 1sTTT, 2sTTT, 4PPPP
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!/^[0-9/]{5}$/.test(g)) continue;
      if (i === 1 && /^\d{5}$/.test(g)) {
        const octas = g[0];
        const dd = Number(g.slice(1, 3)) * 10;
        const ff = Number(g.slice(3, 5));
        r.clouds = `${octas}/8 octas`;
        r.wind = `${dd}° · ${ff} kt`;
      } else if (g.startsWith('1') && /^1[01]\d{3}$/.test(g)) {
        const sign = g[1] === '1' ? -1 : 1;
        r.tempC = sign * (Number(g.slice(2)) / 10);
      } else if (g.startsWith('2') && /^2[01]\d{3}$/.test(g)) {
        const sign = g[1] === '1' ? -1 : 1;
        r.dewC = sign * (Number(g.slice(2)) / 10);
      } else if (g.startsWith('4') && /^4\d{4}$/.test(g)) {
        const p = Number(g.slice(1)) / 10;
        r.pressureHpa = Math.round((p < 500 ? 1000 + p : p) * 10) / 10;
      }
    }
    if (r.wind || r.tempC !== undefined || r.pressureHpa !== undefined) {
      reports.push(r);
    }
  }

  return reports.slice(0, 20);
}

// ---------------------------------------------------------------------------
// 5. 50-Tone CTCSS / PL Sub-Audible Analyzer (67.0 – 254.1 Hz) + 1750 Hz burst
// ---------------------------------------------------------------------------

export const CTCSS_TONES_HZ: number[] = [
  67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5,
  94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3,
  131.8, 136.5, 141.3, 146.2, 150.0, 151.4, 156.7, 159.8, 162.2, 165.5,
  167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6,
  199.5, 203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3,
  254.1,
];

export interface CtcssState {
  statusLabel: string;
  locked: boolean;
  detectedToneHz: number | null;
  snrDb: number;
  burst1750Detected: boolean;
  topCandidates: { hz: number; snrDb: number }[];
  spectrumDb: Float32Array;
}

export class CtcssDecoder {
  private readonly sampleRate: number;
  private buf: Float32Array;
  private idx = 0;
  private spectrumDb = new Float32Array(CTCSS_TONES_HZ.length).fill(-90);
  private snrDb = 0;
  private detectedToneHz: number | null = null;
  private locked = false;
  private lockHits = 0;
  private lastBestIdx = -1;
  private burst1750 = false;
  private topCandidates: { hz: number; snrDb: number }[] = [];

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    // 250 ms window => 4 Hz bin resolution (sharp separation across CTCSS table)
    this.buf = new Float32Array(Math.round(sampleRate * 0.25));
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.spectrumDb.fill(-90);
    this.snrDb = 0;
    this.detectedToneHz = null;
    this.locked = false;
    this.lockHits = 0;
    this.lastBestIdx = -1;
    this.burst1750 = false;
    this.topCandidates = [];
  }

  private analyze(): void {
    const n = this.buf.length;
    const powers: { i: number; hz: number; p: number }[] = [];
    let sumPow = 0;

    for (let i = 0; i < CTCSS_TONES_HZ.length; i++) {
      const hz = CTCSS_TONES_HZ[i];
      const p = goertzelPower(this.buf, 0, n, hz, this.sampleRate);
      powers.push({ i, hz, p });
      sumPow += p;
      this.spectrumDb[i] = this.spectrumDb[i] * 0.4 + toDb(p) * 0.6;
    }

    powers.sort((a, b) => b.p - a.p);
    const best = powers[0];
    const noiseAvg = Math.max(1e-12, (sumPow - best.p) / (CTCSS_TONES_HZ.length - 1));
    const bestSnr = toDb(best.p) - toDb(noiseAvg);
    this.snrDb = this.snrDb * 0.45 + bestSnr * 0.55;

    this.topCandidates = powers.slice(0, 3).map((c) => ({
      hz: c.hz,
      snrDb: Math.round((toDb(c.p) - toDb(noiseAvg)) * 10) / 10,
    }));

    if (bestSnr >= 9.5 && toDb(best.p) > -65) {
      if (best.i === this.lastBestIdx) {
        this.lockHits = Math.min(8, this.lockHits + 1);
      } else {
        this.lastBestIdx = best.i;
        this.lockHits = 1;
      }
    } else {
      this.lockHits = Math.max(0, this.lockHits - 1);
    }

    this.locked = this.lockHits >= 2;
    this.detectedToneHz = this.locked ? CTCSS_TONES_HZ[this.lastBestIdx] : null;

    // 1750 Hz EU repeater opening tone check
    const p1750 = goertzelPower(this.buf, 0, n, 1750, this.sampleRate);
    const pRef =
      (goertzelPower(this.buf, 0, n, 1550, this.sampleRate) +
        goertzelPower(this.buf, 0, n, 1950, this.sampleRate)) /
      2;
    this.burst1750 = toDb(p1750) - toDb(Math.max(1e-12, pRef)) >= 14 && toDb(p1750) > -55;
  }

  processAudio(audio: Float32Array): CtcssState {
    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.buf.length) {
        this.idx = 0;
        this.analyze();
      }
    }
    return this.getState();
  }

  getState(): CtcssState {
    return {
      statusLabel: this.locked && this.detectedToneHz
        ? `TONALITÉ CTCSS DÉTECTÉE : ${this.detectedToneHz.toFixed(1)} Hz`
        : 'Analyse sous-audible CTCSS / PL (67.0 – 254.1 Hz)…',
      locked: this.locked,
      detectedToneHz: this.detectedToneHz,
      snrDb: Math.round(this.snrDb * 10) / 10,
      burst1750Detected: this.burst1750,
      topCandidates: [...this.topCandidates],
      spectrumDb: this.spectrumDb,
    };
  }
}
