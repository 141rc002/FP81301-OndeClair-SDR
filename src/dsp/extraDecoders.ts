import { STATION_QTH } from '../types/sdr';

// ---------------------------------------------------------------------------
// Shared DSP helpers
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

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y =
    Math.sin(((lon2 - lon1) * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180);
  const x =
    Math.cos((lat1 * Math.PI) / 180) * Math.sin((lat2 * Math.PI) / 180) -
    Math.sin((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.cos(((lon2 - lon1) * Math.PI) / 180);
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

function utcNowStr(): string {
  const d = new Date();
  return d.toISOString().slice(11, 19);
}

// ---------------------------------------------------------------------------
// 1. CHU Canada Time Signal Decoder (3.330 / 7.850 / 14.670 MHz)
//    Bell 103 FSK 300 bd (Space = 2025 Hz = bit 0, Mark = 2225 Hz = bit 1)
//    Seconds 31–39 carry 10-byte redundant BCD time codes (8N2 UART)
//    1000 Hz tick pulses mark each second
// ---------------------------------------------------------------------------

export interface ChuTimeDecode {
  utc: string;
  format: 'A' | 'B';
  dayOfYear?: number;
  hour?: number;
  minute?: number;
  second?: number;
  year?: number;
  rawHex: string;
}

export interface ChuState {
  statusLabel: string;
  carrierLocked: boolean;
  tickSnrDb: number;
  fskSnrDb: number;
  markDb: number;
  spaceDb: number;
  tickCount: number;
  validFrames: number;
  lastDecoded: ChuTimeDecode | null;
  history: ChuTimeDecode[];
  lastBitStream: string;
}

export class ChuDecoder {
  private readonly sampleRate: number;
  private readonly spb: number; // 160 samples @ 48 kHz for 300 bd
  private readonly markHz = 2225;
  private readonly spaceHz = 2025;
  private readonly tickHz = 1000;

  // Rolling sample buffer for tone power metering
  private meterBuf: Float32Array;
  private meterIdx = 0;

  // Quadrature matched-filter correlators for 300 bd Bell 103 FSK
  private markPhase = 0;
  private spacePhase = 0;
  private readonly dMark: number;
  private readonly dSpace: number;
  private mI: number[];
  private mQ: number[];
  private sI: number[];
  private sQ: number[];
  private corrIdx = 0;
  private sumMI = 0;
  private sumMQ = 0;
  private sumSI = 0;
  private sumSQ = 0;

  // 8N2 UART state machine
  private uartState: 'IDLE' | 'START_CONFIRM' | 'DATA' | 'STOP' = 'IDLE';
  private sampleInBit = 0;
  private bitIdx = 0;
  private byteAcc = 0;
  private frameBytes: number[] = [];
  private samplesSinceLastByte = 0;
  private prevBit = 1;

  // Tick detector
  private tickHold = 0;
  private tickActive = false;
  private tickCount = 0;
  private tickSnrDb = 0;
  private fskSnrDb = 0;
  private markDb = -90;
  private spaceDb = -90;
  private fskActive = false;
  private fskHold = 0;
  private validFrames = 0;
  private lastDecoded: ChuTimeDecode | null = null;
  private history: ChuTimeDecode[] = [];
  private recentBits = '';

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.spb = Math.max(8, Math.round(sampleRate / 300));
    this.meterBuf = new Float32Array(Math.round(sampleRate * 0.05)); // 50 ms
    this.dMark = (2 * Math.PI * this.markHz) / sampleRate;
    this.dSpace = (2 * Math.PI * this.spaceHz) / sampleRate;
    this.mI = new Array(this.spb).fill(0);
    this.mQ = new Array(this.spb).fill(0);
    this.sI = new Array(this.spb).fill(0);
    this.sQ = new Array(this.spb).fill(0);
  }

  reset(): void {
    this.meterBuf.fill(0);
    this.meterIdx = 0;
    this.mI.fill(0);
    this.mQ.fill(0);
    this.sI.fill(0);
    this.sQ.fill(0);
    this.corrIdx = 0;
    this.sumMI = 0;
    this.sumMQ = 0;
    this.sumSI = 0;
    this.sumSQ = 0;
    this.uartState = 'IDLE';
    this.sampleInBit = 0;
    this.bitIdx = 0;
    this.byteAcc = 0;
    this.frameBytes = [];
    this.samplesSinceLastByte = 0;
    this.prevBit = 1;
    this.tickHold = 0;
    this.tickActive = false;
    this.tickCount = 0;
    this.tickSnrDb = 0;
    this.fskSnrDb = 0;
    this.markDb = -90;
    this.spaceDb = -90;
    this.fskActive = false;
    this.fskHold = 0;
    this.validFrames = 0;
    this.lastDecoded = null;
    this.history = [];
    this.recentBits = '';
  }

  private tryParseFrame(bytes: number[]): void {
    if (bytes.length < 10) return;
    // Try every contiguous 10-byte window in the burst
    for (let off = 0; off <= bytes.length - 10; off++) {
      const w = bytes.slice(off, off + 10);
      // Format A: bytes[5..9] === bytes[0..4] (exact duplicate)
      let matchA = true;
      let matchB = true;
      for (let i = 0; i < 5; i++) {
        if (w[i] !== w[i + 5]) matchA = false;
        if (w[i] !== ((w[i + 5] ^ 0xff) & 0xff)) matchB = false;
      }
      if (!matchA && !matchB) continue;

      const rawHex = w.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      if (matchA) {
        // CHU Format A: first nibble must be 0x6 (marker digit)
        const d0 = (w[0] >> 4) & 0x0f;
        const d1 = w[0] & 0x0f;
        const d2 = (w[1] >> 4) & 0x0f;
        const d3 = w[1] & 0x0f;
        const d4 = (w[2] >> 4) & 0x0f;
        const d5 = w[2] & 0x0f;
        const d6 = (w[3] >> 4) & 0x0f;
        const d7 = w[3] & 0x0f;
        const d8 = (w[4] >> 4) & 0x0f;
        const d9 = w[4] & 0x0f;
        // Note: CHU sends least-significant nibble first inside each byte
        const lo0 = d1;
        const hi0 = d0;
        const isMarker = hi0 === 6 || lo0 === 6;
        // Decode LSB-nibble-first canonical CHU format: b0=(d1<<4|d0) -> 6 D D D H H M M S S
        const nibs = isMarker && lo0 === 6
          ? [d1, d0, d3, d2, d5, d4, d7, d6, d9, d8]
          : [d0, d1, d2, d3, d4, d5, d6, d7, d8, d9];
        const allBcd = nibs.every((n) => n <= 9);
        if (!isMarker || !allBcd) continue;

        const dayOfYear = nibs[1] * 100 + nibs[2] * 10 + nibs[3];
        const hour = nibs[4] * 10 + nibs[5];
        const minute = nibs[6] * 10 + nibs[7];
        const second = nibs[8] * 10 + nibs[9];
        if (dayOfYear < 1 || dayOfYear > 366 || hour > 23 || minute > 59 || second > 60) {
          continue;
        }
        const entry: ChuTimeDecode = {
          utc: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')} UTC`,
          format: 'A',
          dayOfYear,
          hour,
          minute,
          second,
          rawHex,
        };
        if (
          this.history.length > 0 &&
          this.history[0].rawHex === entry.rawHex
        ) {
          return;
        }
        this.validFrames++;
        this.lastDecoded = entry;
        this.history = [entry, ...this.history].slice(0, 12);
        return;
      } else {
        // Format B (second 31): auxiliary data (DUT1, year, leap sec)
        const entry: ChuTimeDecode = {
          utc: utcNowStr() + ' UTC',
          format: 'B',
          rawHex,
        };
        this.validFrames++;
        this.lastDecoded = entry;
        this.history = [entry, ...this.history].slice(0, 12);
        return;
      }
    }
  }

  private analyzeMeter(): void {
    const n = this.meterBuf.length;
    const pTick = goertzelPower(this.meterBuf, 0, n, this.tickHz, this.sampleRate);
    const pMark = goertzelPower(this.meterBuf, 0, n, this.markHz, this.sampleRate);
    const pSpace = goertzelPower(this.meterBuf, 0, n, this.spaceHz, this.sampleRate);
    const pNoise =
      (goertzelPower(this.meterBuf, 0, n, 650, this.sampleRate) +
        goertzelPower(this.meterBuf, 0, n, 1450, this.sampleRate) +
        goertzelPower(this.meterBuf, 0, n, 1750, this.sampleRate) +
        goertzelPower(this.meterBuf, 0, n, 2600, this.sampleRate)) /
      4;

    this.markDb = toDb(pMark);
    this.spaceDb = toDb(pSpace);
    const tickSnr = toDb(pTick) - toDb(pNoise);
    const fskPeak = Math.max(pMark, pSpace);
    const fskSnr = toDb(fskPeak) - toDb(pNoise);

    this.tickSnrDb = this.tickSnrDb * 0.6 + tickSnr * 0.4;
    this.fskSnrDb = this.fskSnrDb * 0.55 + fskSnr * 0.45;

    if (tickSnr >= 13.5 && toDb(pTick) > -52) {
      if (!this.tickActive && this.tickHold === 0) {
        this.tickCount++;
      }
      this.tickActive = true;
      this.tickHold = 6;
    } else if (this.tickHold > 0) {
      this.tickHold--;
      if (this.tickHold === 0) this.tickActive = false;
    }

    if (fskSnr >= 9.0 && toDb(fskPeak) > -52) {
      this.fskActive = true;
      this.fskHold = 10;
    } else if (this.fskHold > 0) {
      this.fskHold--;
      if (this.fskHold === 0) this.fskActive = false;
    }
  }

  processAudio(audio: Float32Array): ChuState {
    const spb = this.spb;
    const halfSpb = spb >> 1;

    for (let i = 0; i < audio.length; i++) {
      const s = audio[i];
      // Feed meter buffer (50 ms cadence)
      this.meterBuf[this.meterIdx++] = s;
      if (this.meterIdx >= this.meterBuf.length) {
        this.meterIdx = 0;
        this.analyzeMeter();
      }

      // Sliding quadrature correlator for 2225 Hz (Mark/1) and 2025 Hz (Space/0)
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
      this.corrIdx = (ci + 1) % spb;

      this.markPhase += this.dMark;
      if (this.markPhase >= Math.PI * 2) this.markPhase -= Math.PI * 2;
      this.spacePhase += this.dSpace;
      if (this.spacePhase >= Math.PI * 2) this.spacePhase -= Math.PI * 2;

      const markPow = this.sumMI * this.sumMI + this.sumMQ * this.sumMQ;
      const spacePow = this.sumSI * this.sumSI + this.sumSQ * this.sumSQ;
      const bit = markPow >= spacePow ? 1 : 0;

      this.samplesSinceLastByte++;
      if (this.samplesSinceLastByte > spb * 20 && this.frameBytes.length > 0) {
        this.tryParseFrame(this.frameBytes);
        this.frameBytes = [];
      }

      // Only run UART when FSK SNR is genuinely above noise floor
      if (!this.fskActive) {
        this.uartState = 'IDLE';
        this.prevBit = bit;
        continue;
      }

      if (this.uartState === 'IDLE') {
        if (this.prevBit === 1 && bit === 0) {
          this.uartState = 'START_CONFIRM';
          this.sampleInBit = 0;
        }
      } else if (this.uartState === 'START_CONFIRM') {
        this.sampleInBit++;
        if (this.sampleInBit >= halfSpb) {
          if (bit === 0) {
            this.uartState = 'DATA';
            this.sampleInBit = 0;
            this.bitIdx = 0;
            this.byteAcc = 0;
          } else {
            this.uartState = 'IDLE';
          }
        }
      } else if (this.uartState === 'DATA') {
        this.sampleInBit++;
        if (this.sampleInBit >= spb) {
          this.sampleInBit = 0;
          this.byteAcc |= bit << this.bitIdx;
          this.bitIdx++;
          if (this.bitIdx >= 8) {
            this.uartState = 'STOP';
          }
        }
      } else if (this.uartState === 'STOP') {
        this.sampleInBit++;
        if (this.sampleInBit >= spb) {
          if (bit === 1) {
            this.frameBytes.push(this.byteAcc & 0xff);
            this.samplesSinceLastByte = 0;
            this.recentBits = (this.recentBits + this.byteAcc.toString(16).toUpperCase().padStart(2, '0') + ' ').slice(-48);
            if (this.frameBytes.length >= 10) {
              this.tryParseFrame(this.frameBytes);
              if (this.frameBytes.length > 16) this.frameBytes.shift();
            }
          }
          this.uartState = 'IDLE';
        }
      }

      this.prevBit = bit;
    }

    return this.getState();
  }

  getState(): ChuState {
    const statusLabel = this.fskActive
      ? 'CODE TEMPS FSK 300 bd DÉTECTÉ'
      : this.tickActive
        ? 'TOP SECONDE 1000 Hz DÉTECTÉ'
        : 'Attente top 1000 Hz / trame FSK 2025-2225 Hz…';
    return {
      statusLabel,
      carrierLocked: this.fskActive || this.tickActive,
      tickSnrDb: Math.round(this.tickSnrDb * 10) / 10,
      fskSnrDb: Math.round(this.fskSnrDb * 10) / 10,
      markDb: Math.round(this.markDb * 10) / 10,
      spaceDb: Math.round(this.spaceDb * 10) / 10,
      tickCount: this.tickCount,
      validFrames: this.validFrames,
      lastDecoded: this.lastDecoded,
      history: [...this.history],
      lastBitStream: this.recentBits.trim(),
    };
  }
}

// ---------------------------------------------------------------------------
// 2. MFSK32 Decoder (Shortwave Radiogram — 31.25 bd, 32 tones, 31.25 Hz step)
// ---------------------------------------------------------------------------

export interface MfskFsqState {
  mode: 'MFSK32' | 'FSQ';
  statusLabel: string;
  carrierLocked: boolean;
  centerHz: number;
  baudRate: number;
  snrDb: number;
  activeTone: number;
  toneBarsDb: Float32Array;
  decodedText: string;
  symbolCount: number;
}

const MFSK_VARICODE: Record<string, string> = {
  '1011101': ' ',
  '1011100': 'e',
  '1011011': 't',
  '1011010': 'a',
  '1011001': 'o',
  '1011000': 'i',
  '1010111': 'n',
  '1010110': 's',
  '1010101': 'r',
  '1010100': 'h',
  '1010011': 'l',
  '1010010': 'd',
  '1010001': 'c',
  '1010000': 'u',
  '1001111': 'm',
  '1001110': 'f',
  '1001101': 'p',
  '1001100': 'g',
  '1001011': 'w',
  '1001010': 'y',
  '1001001': 'b',
  '1001000': 'v',
  '1000111': 'k',
  '1000110': 'x',
  '1000101': 'j',
  '1000100': 'q',
  '1000011': 'z',
  '1100001': 'E',
  '1100010': 'T',
  '1100011': 'A',
  '1100100': 'O',
  '1100101': 'I',
  '1100110': 'N',
  '1100111': 'S',
  '1101000': 'R',
  '1101001': 'H',
  '1101010': 'L',
  '1101011': 'D',
  '1101100': 'C',
  '1101101': 'U',
  '1101110': 'M',
  '1101111': 'F',
  '1110000': 'P',
  '1110001': 'G',
  '1110010': 'W',
  '1110011': 'Y',
  '1110100': 'B',
  '1110101': 'V',
  '1110110': 'K',
  '1110111': 'X',
  '1111000': 'J',
  '1111001': 'Q',
  '1111010': 'Z',
  '1000010': '\n',
  '1111100': '0',
  '1111101': '1',
  '1111110': '2',
  '1111111': '3',
  '1111011': '.',
};

function grayToBin5(g: number): number {
  let b = g;
  b ^= b >> 4;
  b ^= b >> 2;
  b ^= b >> 1;
  return b & 0x1f;
}

export class Mfsk32Decoder {
  private readonly sampleRate: number;
  private readonly symLen: number; // 1536 @ 48 kHz for 31.25 bd
  private readonly stepHz = 31.25;
  private centerHz = 1500;
  private buf: Float32Array;
  private idx = 0;
  private toneBarsDb = new Float32Array(32).fill(-90);
  private snrDb = 0;
  private activeTone = -1;
  private lockHits = 0;
  private carrierLocked = false;
  private decodedText = '';
  private symbolCount = 0;
  private bitBuf = '';

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.symLen = Math.round(sampleRate / 31.25);
    this.buf = new Float32Array(this.symLen);
  }

  setCenterHz(hz: number): void {
    this.centerHz = clamp(Math.round(hz), 800, 2200);
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.toneBarsDb.fill(-90);
    this.snrDb = 0;
    this.activeTone = -1;
    this.lockHits = 0;
    this.carrierLocked = false;
    this.decodedText = '';
    this.symbolCount = 0;
    this.bitBuf = '';
  }

  private analyzeSymbol(): void {
    const startHz = this.centerHz - 15.5 * this.stepHz;
    let peakPow = 0;
    let peakBin = 0;
    let sumPow = 0;
    const powers = new Float32Array(32);

    for (let k = 0; k < 32; k++) {
      const f = startHz + k * this.stepHz;
      const p = goertzelPower(this.buf, 0, this.symLen, f, this.sampleRate);
      powers[k] = p;
      sumPow += p;
      if (p > peakPow) {
        peakPow = p;
        peakBin = k;
      }
      this.toneBarsDb[k] = this.toneBarsDb[k] * 0.45 + toDb(p) * 0.55;
    }

    // Out-of-band noise guards
    const nOut =
      (goertzelPower(this.buf, 0, this.symLen, Math.max(300, startHz - 220), this.sampleRate) +
        goertzelPower(this.buf, 0, this.symLen, Math.min(3400, startHz + 32 * this.stepHz + 220), this.sampleRate)) /
      2;
    const inBandNoise = Math.max(1e-12, (sumPow - peakPow) / 31);
    const noiseRef = Math.max(nOut, inBandNoise);
    const snr = toDb(peakPow) - toDb(noiseRef);
    const peakRatio = peakPow / Math.max(1e-12, inBandNoise);
    this.snrDb = this.snrDb * 0.5 + snr * 0.5;
    this.activeTone = peakBin;

    // Strict multi-symbol tonal lock (prevents noise bursts from printing characters)
    if (snr >= 10.5 && peakRatio >= 14.0 && toDb(peakPow) > -62) {
      this.lockHits = Math.min(16, this.lockHits + 1);
    } else {
      this.lockHits = Math.max(0, this.lockHits - 1);
    }
    this.carrierLocked = this.lockHits >= 4;

    if (this.carrierLocked) {
      this.symbolCount++;
      const bits5 = grayToBin5(peakBin).toString(2).padStart(5, '0');
      this.bitBuf += bits5;
      // Split on '00' varicode terminator (exact MFSK16/32 framing rule)
      let termIdx = this.bitBuf.indexOf('00');
      while (termIdx >= 0) {
        const code = this.bitBuf.slice(0, termIdx);
        this.bitBuf = this.bitBuf.slice(termIdx + 2);
        const ch = MFSK_VARICODE[code];
        if (ch) {
          this.decodedText = (this.decodedText + ch).slice(-1200);
        }
        termIdx = this.bitBuf.indexOf('00');
      }
      if (this.bitBuf.length > 24) this.bitBuf = this.bitBuf.slice(-12);
    } else {
      this.bitBuf = '';
    }
  }

  processAudio(audio: Float32Array): MfskFsqState {
    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.symLen) {
        this.idx = 0;
        this.analyzeSymbol();
      }
    }
    return this.getState();
  }

  getState(): MfskFsqState {
    return {
      mode: 'MFSK32',
      statusLabel: this.carrierLocked
        ? `PORTEUSE MFSK32 VERROUILLÉE (${this.centerHz} Hz)`
        : 'Attente signal 32 tons (Shortwave Radiogram)…',
      carrierLocked: this.carrierLocked,
      centerHz: this.centerHz,
      baudRate: 31.25,
      snrDb: Math.round(this.snrDb * 10) / 10,
      activeTone: this.carrierLocked ? this.activeTone : -1,
      toneBarsDb: this.toneBarsDb,
      decodedText: this.decodedText,
      symbolCount: this.symbolCount,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. FSQ (Fast Simple QSO) — 33-tone offset-keyed IFK HF chat
// ---------------------------------------------------------------------------

const FSQ_PRIMARY_CHARS = ' abcdefghijklmnopqrstuvwxyz0123456789.,?\r\n';
const FSQ_ALT_CHARS = ' !@#$%^&*()-_=+[]{}|;:\'"<>/"\\~`';

export class FsqDecoder {
  private readonly sampleRate: number;
  private readonly toneStepHz = 8.789; // Standard FSQ 33-tone spacing (~290 Hz BW)
  private centerHz = 1500;
  private baudRate: 2 | 3 | 4.5 | 6 = 3;
  private buf: Float32Array;
  private idx = 0;
  private symLen: number;
  private toneBarsDb = new Float32Array(33).fill(-90);
  private snrDb = 0;
  private activeTone = -1;
  private prevTone = -1;
  private lockHits = 0;
  private carrierLocked = false;
  private shiftPage = 0;
  private decodedText = '';
  private symbolCount = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.symLen = Math.round(sampleRate / this.baudRate);
    this.buf = new Float32Array(this.symLen);
  }

  setBaudRate(baud: 2 | 3 | 4.5 | 6): void {
    if (baud === this.baudRate) return;
    this.baudRate = baud;
    this.symLen = Math.max(1024, Math.round(this.sampleRate / baud));
    this.buf = new Float32Array(this.symLen);
    this.idx = 0;
  }

  setCenterHz(hz: number): void {
    this.centerHz = clamp(Math.round(hz), 800, 2200);
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.toneBarsDb.fill(-90);
    this.snrDb = 0;
    this.activeTone = -1;
    this.prevTone = -1;
    this.lockHits = 0;
    this.carrierLocked = false;
    this.shiftPage = 0;
    this.decodedText = '';
    this.symbolCount = 0;
  }

  private analyzeSymbol(): void {
    const startHz = this.centerHz - 16 * this.toneStepHz;
    let peakPow = 0;
    let peakBin = 0;
    let sumPow = 0;

    for (let k = 0; k < 33; k++) {
      const f = startHz + k * this.toneStepHz;
      const p = goertzelPower(this.buf, 0, this.symLen, f, this.sampleRate);
      sumPow += p;
      if (p > peakPow) {
        peakPow = p;
        peakBin = k;
      }
      this.toneBarsDb[k] = this.toneBarsDb[k] * 0.45 + toDb(p) * 0.55;
    }

    const nOut =
      (goertzelPower(this.buf, 0, this.symLen, startHz - 180, this.sampleRate) +
        goertzelPower(this.buf, 0, this.symLen, startHz + 33 * this.toneStepHz + 180, this.sampleRate)) /
      2;
    const inBandNoise = Math.max(1e-12, (sumPow - peakPow) / 32);
    const noiseRef = Math.max(nOut, inBandNoise);
    const snr = toDb(peakPow) - toDb(noiseRef);
    const peakRatio = peakPow / Math.max(1e-12, inBandNoise);

    this.snrDb = this.snrDb * 0.5 + snr * 0.5;
    this.activeTone = peakBin;

    if (snr >= 10.5 && peakRatio >= 14.0 && toDb(peakPow) > -62) {
      this.lockHits = Math.min(12, this.lockHits + 1);
    } else {
      this.lockHits = Math.max(0, this.lockHits - 1);
    }
    this.carrierLocked = this.lockHits >= 3;

    if (this.carrierLocked) {
      this.symbolCount++;
      if (this.prevTone >= 0) {
        const delta = (peakBin - this.prevTone + 33) % 33;
        if (delta === 0) {
          // Idle/sync tone
        } else if (delta === 30) {
          this.shiftPage = 1;
        } else if (delta === 31 || delta === 32) {
          this.shiftPage = 0;
        } else {
          const tbl = this.shiftPage === 0 ? FSQ_PRIMARY_CHARS : FSQ_ALT_CHARS;
          const idx = delta - 1;
          if (idx >= 0 && idx < tbl.length) {
            const ch = tbl[idx];
            if (ch !== '\r') {
              this.decodedText = (this.decodedText + ch).slice(-1200);
            }
          }
          this.shiftPage = 0;
        }
      }
      this.prevTone = peakBin;
    } else {
      this.prevTone = -1;
      this.shiftPage = 0;
    }
  }

  processAudio(audio: Float32Array): MfskFsqState {
    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.symLen) {
        this.idx = 0;
        this.analyzeSymbol();
      }
    }
    return this.getState();
  }

  getState(): MfskFsqState {
    return {
      mode: 'FSQ',
      statusLabel: this.carrierLocked
        ? `PORTEUSE FSQ-${this.baudRate} VERROUILLÉE`
        : `Attente signal FSQ-${this.baudRate} (33 tons IFK)…`,
      carrierLocked: this.carrierLocked,
      centerHz: this.centerHz,
      baudRate: this.baudRate,
      snrDb: Math.round(this.snrDb * 10) / 10,
      activeTone: this.carrierLocked ? this.activeTone : -1,
      toneBarsDb: this.toneBarsDb,
      decodedText: this.decodedText,
      symbolCount: this.symbolCount,
    };
  }
}

// ---------------------------------------------------------------------------
// 4. NCDXF / IBP Worldwide HF Propagation Beacon Monitor
//    Exact 18-beacon UTC 3-minute schedule across 20m / 17m / 15m / 12m / 10m
// ---------------------------------------------------------------------------

export interface IbpBeaconMeta {
  slot: number;
  callsign: string;
  qth: string;
  lat: number;
  lon: number;
  distanceKm: number;
  azimuthDeg: number;
}

const RAW_IBP_BEACONS: Omit<IbpBeaconMeta, 'distanceKm' | 'azimuthDeg'>[] = [
  { slot: 0, callsign: '4U1UN', qth: 'New York, USA', lat: 40.75, lon: -73.97 },
  { slot: 1, callsign: 'VE8AT', qth: 'Eureka, Canada', lat: 79.99, lon: -85.94 },
  { slot: 2, callsign: 'W6WX', qth: 'Californie, USA', lat: 37.34, lon: -121.64 },
  { slot: 3, callsign: 'KH6RS', qth: 'Maui, Hawaï', lat: 20.80, lon: -156.47 },
  { slot: 4, callsign: 'ZL6B', qth: 'Masterton, NZ', lat: -41.06, lon: 175.60 },
  { slot: 5, callsign: 'VK6RBP', qth: 'Perth, Australie', lat: -32.16, lon: 115.86 },
  { slot: 6, callsign: 'JA2IGY', qth: 'Mt. Asama, Japon', lat: 34.46, lon: 136.78 },
  { slot: 7, callsign: 'RR9O', qth: 'Novosibirsk, Russie', lat: 55.02, lon: 82.92 },
  { slot: 8, callsign: 'VR2B', qth: 'Hong Kong', lat: 22.28, lon: 114.17 },
  { slot: 9, callsign: '4S7B', qth: 'Colombo, Sri Lanka', lat: 6.93, lon: 79.85 },
  { slot: 10, callsign: 'ZS6DN', qth: 'Pretoria, Afrique Sud', lat: -25.75, lon: 28.23 },
  { slot: 11, callsign: '5Z4B', qth: 'Kikuyu, Kenya', lat: -1.25, lon: 36.67 },
  { slot: 12, callsign: '4X6TU', qth: 'Tel Aviv, Israël', lat: 32.11, lon: 34.80 },
  { slot: 13, callsign: 'OH2B', qth: 'Espoo, Finlande', lat: 60.19, lon: 24.83 },
  { slot: 14, callsign: 'CS3B', qth: 'Madère, Portugal', lat: 32.65, lon: -16.92 },
  { slot: 15, callsign: 'LU4AA', qth: 'Buenos Aires, Arg.', lat: -34.60, lon: -58.38 },
  { slot: 16, callsign: 'OA4B', qth: 'Lima, Pérou', lat: -12.05, lon: -77.04 },
  { slot: 17, callsign: 'YV5B', qth: 'Caracas, Venezuela', lat: 10.49, lon: -66.88 },
];

export const IBP_BEACONS: IbpBeaconMeta[] = RAW_IBP_BEACONS.map((b) => ({
  ...b,
  distanceKm: haversineKm(STATION_QTH.lat, STATION_QTH.lon, b.lat, b.lon),
  azimuthDeg: bearingDeg(STATION_QTH.lat, STATION_QTH.lon, b.lat, b.lon),
}));

export const IBP_BANDS = [
  { label: '20m', freqHz: 14_100_000, usbDialHz: 14_099_300, offset: 0 },
  { label: '17m', freqHz: 18_110_000, usbDialHz: 18_109_300, offset: 1 },
  { label: '15m', freqHz: 21_150_000, usbDialHz: 21_149_300, offset: 2 },
  { label: '12m', freqHz: 24_930_000, usbDialHz: 24_929_300, offset: 3 },
  { label: '10m', freqHz: 28_200_000, usbDialHz: 28_199_300, offset: 4 },
] as const;

export interface IbpHeardEntry {
  id: string;
  utc: string;
  band: string;
  callsign: string;
  qth: string;
  distanceKm: number;
  peakSnrDb: number;
  toneHz: number;
}

export interface IbpBandStatus {
  label: string;
  freqHz: number;
  beacon: IbpBeaconMeta;
}

export interface IbpState {
  utcNow: string;
  slotIndex: number;
  secRemaining: number;
  tunedBand: string | null;
  liveSnrDb: number;
  peakToneHz: number;
  signalHeard: boolean;
  inputSilent: boolean;
  humRejected: boolean;
  bands: IbpBandStatus[];
  heardLog: IbpHeardEntry[];
}

export function getIbpScheduleNow(nowMs = Date.now()): {
  slotIndex: number;
  secRemaining: number;
  bands: IbpBandStatus[];
  utcNow: string;
} {
  const secTotal = Math.floor(nowMs / 1000);
  const secInCycle = secTotal % 180;
  const slotIndex = Math.floor(secInCycle / 10);
  const secRemaining = 10 - (secInCycle % 10);
  const bands: IbpBandStatus[] = IBP_BANDS.map((b) => {
    const idx = (slotIndex - b.offset + 18) % 18;
    return { label: b.label, freqHz: b.freqHz, beacon: IBP_BEACONS[idx] };
  });
  return {
    slotIndex,
    secRemaining,
    bands,
    utcNow: new Date(nowMs).toISOString().slice(11, 19),
  };
}

interface IbpSlotCandidate {
  slotKey: string;
  band: string;
  callsign: string;
  qth: string;
  distanceKm: number;
  toneHz: number;
  hitBlocks: number;
  totalSnrDb: number;
  maxSnrDb: number;
  minPeakDb: number;
  maxPeakDb: number;
  lastWasHit: boolean;
  keyingTransitions: number;
  flatBlocks: number;
  logged: boolean;
  rejectedFlat: boolean;
}

export class IbpBeaconMonitor {
  private readonly sampleRate: number;
  private buf: Float32Array;
  private idx = 0;
  private liveSnrDb = 0;
  private peakToneHz = 700;
  private heardLog: IbpHeardEntry[] = [];
  private inputSilent = false;
  private humRejected = false;
  private candidate: IbpSlotCandidate | null = null;
  private globalFlatHz = 0;
  private globalFlatMinDb = 0;
  private globalFlatMaxDb = -120;
  private globalFlatBlocks = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.buf = new Float32Array(Math.round(sampleRate * 0.1)); // 100 ms
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.liveSnrDb = 0;
    this.peakToneHz = 700;
    this.heardLog = [];
    this.inputSilent = false;
    this.humRejected = false;
    this.candidate = null;
    this.globalFlatHz = 0;
    this.globalFlatMinDb = 0;
    this.globalFlatMaxDb = -120;
    this.globalFlatBlocks = 0;
  }

  private resolveTunedBand(tuneFreqHz: number): IbpBandStatus | null {
    const sched = getIbpScheduleNow();
    for (const b of sched.bands) {
      if (Math.abs(tuneFreqHz - b.freqHz) <= 6000) return b;
    }
    return null;
  }

  processAudio(audio: Float32Array, tuneFreqHz: number, rawSignalDb?: number): IbpState {
    const silent = rawSignalDb !== undefined && rawSignalDb < -68;
    this.inputSilent = silent;

    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.buf.length) {
        this.idx = 0;
        let peakPow = 0;
        let bestF = 700;
        const powers: number[] = [];
        for (let f = 450; f <= 1150; f += 25) {
          const p = goertzelPower(this.buf, 0, this.buf.length, f, this.sampleRate);
          powers.push(p);
          if (p > peakPow) {
            peakPow = p;
            bestF = f;
          }
        }
        // Use median noise floor so a single stray spike or adjacent lobe doesn't skew SNR
        const sorted = [...powers].sort((a, b) => a - b);
        const medianPow = Math.max(1e-12, sorted[Math.floor(sorted.length * 0.5)] ?? 1e-12);
        const peakDb = toDb(peakPow);
        const snr = peakDb - toDb(medianPow);
        this.liveSnrDb = this.liveSnrDb * 0.5 + snr * 0.5;
        this.peakToneHz = bestF;

        const sched = getIbpScheduleNow();
        const tuned = this.resolveTunedBand(tuneFreqHz);
        const slotKey = tuned
          ? `${sched.slotIndex}:${tuned.label}:${Math.floor(Date.now() / 10000)}`
          : '';

        if (!tuned || (this.candidate && this.candidate.slotKey !== slotKey)) {
          this.candidate = null;
        }

        const isToneHit = !silent && peakDb > -50 && snr >= 13.0;

        if (!isToneHit) {
          if (silent || peakDb <= -55) {
            this.globalFlatBlocks = Math.max(0, this.globalFlatBlocks - 2);
            if (this.globalFlatBlocks < 15) this.humRejected = false;
          }
          if (this.candidate && this.candidate.hitBlocks > 0) {
            if (this.candidate.lastWasHit) {
              this.candidate.keyingTransitions++;
            }
            this.candidate.lastWasHit = false;
            this.candidate.flatBlocks = 0;
          }
          continue;
        }

        // Track continuous dead-flat hum / spurious carriers across slots
        if (Math.abs(bestF - this.globalFlatHz) <= 25 && this.globalFlatBlocks > 0) {
          this.globalFlatMinDb = Math.min(this.globalFlatMinDb, peakDb);
          this.globalFlatMaxDb = Math.max(this.globalFlatMaxDb, peakDb);
          if (this.globalFlatMaxDb - this.globalFlatMinDb <= 3.5) {
            this.globalFlatBlocks++;
          } else {
            this.globalFlatBlocks = 1;
            this.globalFlatMinDb = peakDb;
            this.globalFlatMaxDb = peakDb;
            this.humRejected = false;
          }
        } else {
          this.globalFlatHz = bestF;
          this.globalFlatMinDb = peakDb;
          this.globalFlatMaxDb = peakDb;
          this.globalFlatBlocks = 1;
          this.humRejected = false;
        }

        if (this.globalFlatBlocks >= 30) {
          this.humRejected = true;
          if (this.candidate) {
            this.candidate.rejectedFlat = true;
            if (this.candidate.logged) {
              this.heardLog = this.heardLog.filter((e) => !e.id.startsWith(`${this.candidate!.slotKey}-`));
              this.candidate.logged = false;
            }
          }
          continue;
        }

        if (!tuned) continue;

        if (!this.candidate) {
          this.candidate = {
            slotKey,
            band: tuned.label,
            callsign: tuned.beacon.callsign,
            qth: tuned.beacon.qth,
            distanceKm: tuned.beacon.distanceKm,
            toneHz: bestF,
            hitBlocks: 1,
            totalSnrDb: snr,
            maxSnrDb: snr,
            minPeakDb: peakDb,
            maxPeakDb: peakDb,
            lastWasHit: true,
            keyingTransitions: 0,
            flatBlocks: 1,
            logged: false,
            rejectedFlat: false,
          };
          continue;
        }

        const c = this.candidate;
        if (Math.abs(bestF - c.toneHz) <= 25) {
          if (!c.lastWasHit) {
            c.keyingTransitions++;
          }
          c.lastWasHit = true;
          c.hitBlocks++;
          c.totalSnrDb += snr;
          c.maxSnrDb = Math.max(c.maxSnrDb, snr);
          c.minPeakDb = Math.min(c.minPeakDb, peakDb);
          c.maxPeakDb = Math.max(c.maxPeakDb, peakDb);
          if (c.maxPeakDb - c.minPeakDb <= 3.5 && c.keyingTransitions === 0) {
            c.flatBlocks++;
          } else {
            c.flatBlocks = 0;
          }

          // Reject dead-flat unkeyed carrier inside the slot
          if (c.flatBlocks >= 30) {
            c.rejectedFlat = true;
            this.humRejected = true;
            if (c.logged) {
              this.heardLog = this.heardLog.filter((e) => !e.id.startsWith(`${c.slotKey}-`));
              c.logged = false;
            }
            continue;
          }

          // Require real duration (>=1.0s at same pitch) AND real CW keying/power stepping
          const hasCwSignature =
            c.keyingTransitions >= 2 || c.maxPeakDb - c.minPeakDb >= 5.0;
          if (!c.rejectedFlat && !this.humRejected && c.hitBlocks >= 10 && hasCwSignature) {
            const entryId = `${c.slotKey}-${Date.now()}`;
            const peakRounded = Math.round(c.maxSnrDb * 10) / 10;
            if (!c.logged) {
              c.logged = true;
              this.heardLog = [
                {
                  id: entryId,
                  utc: sched.utcNow,
                  band: c.band,
                  callsign: c.callsign,
                  qth: c.qth,
                  distanceKm: c.distanceKm,
                  peakSnrDb: peakRounded,
                  toneHz: c.toneHz,
                },
                ...this.heardLog,
              ].slice(0, 24);
            } else if (this.heardLog.length > 0 && this.heardLog[0].id.startsWith(`${c.slotKey}-`)) {
              this.heardLog[0] = {
                ...this.heardLog[0],
                peakSnrDb: peakRounded,
              };
            }
          }
        } else if (!c.logged && c.hitBlocks < 4) {
          // Pitch drifted before enough hits: noise spike, start tracking the new stronger pitch
          c.toneHz = bestF;
          c.hitBlocks = 1;
          c.totalSnrDb = snr;
          c.maxSnrDb = snr;
          c.minPeakDb = peakDb;
          c.maxPeakDb = peakDb;
          c.lastWasHit = true;
          c.keyingTransitions = 0;
          c.flatBlocks = 1;
        } else {
          // Different pitch mid-slot -> QRM or noise jump; treat as gap for candidate tone
          if (c.lastWasHit) {
            c.keyingTransitions++;
          }
          c.lastWasHit = false;
        }
      }
    }
    return this.getState(tuneFreqHz);
  }

  getState(tuneFreqHz: number): IbpState {
    const sched = getIbpScheduleNow();
    const tuned = this.resolveTunedBand(tuneFreqHz);
    const c = this.candidate;
    const verified =
      !this.inputSilent &&
      !this.humRejected &&
      Boolean(c && c.logged && c.hitBlocks >= 10 && !c.rejectedFlat);
    return {
      utcNow: sched.utcNow,
      slotIndex: sched.slotIndex,
      secRemaining: sched.secRemaining,
      tunedBand: tuned ? tuned.label : null,
      liveSnrDb: Math.round(this.liveSnrDb * 10) / 10,
      peakToneHz: this.peakToneHz,
      signalHeard: verified,
      inputSilent: this.inputSilent,
      humRejected: this.humRejected,
      bands: sched.bands,
      heardLog: [...this.heardLog],
    };
  }
}

// ---------------------------------------------------------------------------
// 5. FM Broadcast RDS Decoder (57 kHz BPSK subcarrier from IQ)
//    Includes real CRC-10 syndrome verification with exact RDS offset words
// ---------------------------------------------------------------------------

const RDS_PTY_FR = [
  'Indéfini', 'Infos', 'Affaires cour.', 'Information', 'Sport', 'Éducation',
  'Fiction', 'Culture', 'Science', 'Variétés', 'Pop', 'Rock',
  'Chanson', 'Classique léger', 'Classique', 'Autre musique', 'Météo', 'Finance',
  'Enfants', 'Société', 'Religion', 'Tribune', 'Voyage', 'Loisirs',
  'Jazz', 'Country', 'Nationale', 'Rétro', 'Folk', 'Documentaire',
  'Test alerte', 'Alerte !',
];

const RDS_OFFSET_WORDS: Record<'A' | 'B' | 'C' | 'Cp' | 'D', number> = {
  A: 0x0fc,
  B: 0x198,
  C: 0x168,
  Cp: 0x350,
  D: 0x1b4,
};

function rdsSyndrome(word26: number): number {
  // Generator polynomial: g(x) = x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1 => 0x5B9
  let reg = 0;
  for (let i = 25; i >= 0; i--) {
    const bit = (word26 >>> i) & 1;
    const msb = (reg >>> 9) & 1;
    reg = ((reg << 1) | bit) & 0x3ff;
    if (msb) reg ^= 0x1b9;
  }
  return reg;
}

export interface RdsState {
  statusLabel: string;
  iqRateOk: boolean;
  pilotSnrDb: number;
  rdsSnrDb: number;
  synced: boolean;
  piCode: string;
  psName: string;
  radioText: string;
  ptyLabel: string;
  clockTime: string;
  altFreqsMhz: number[];
  validBlocks: number;
  validGroups: number;
}

export class RdsDecoder {
  private prevI = 0;
  private prevQ = 0;
  private nco57 = 0;
  private nco19 = 0;
  private symPhase = 0;
  private prevChip = 0;
  private chipAcc = 0;
  private chipCount = 0;
  private lastDiffSample = 0;
  private lpState = 0;
  private lpStateQ = 0;
  private shiftReg = 0;
  private bitsSinceSync = 0;
  private synced = false;
  private blockIdx = 0;
  private groupWords = [0, 0, 0, 0];
  private groupGood = [false, false, false, false];
  private validBlocks = 0;
  private validGroups = 0;

  private pilotSnrDb = 0;
  private rdsSnrDb = 0;
  private iqRateOk = false;

  private piCode = '';
  private psChars = new Array(8).fill(' ');
  private rtChars = new Array(64).fill(' ');
  private ptyIndex = 0;
  private clockTime = '';
  private altFreqs = new Set<number>();

  reset(): void {
    this.prevI = 0;
    this.prevQ = 0;
    this.nco57 = 0;
    this.nco19 = 0;
    this.symPhase = 0;
    this.prevChip = 0;
    this.chipAcc = 0;
    this.chipCount = 0;
    this.lastDiffSample = 0;
    this.lpState = 0;
    this.lpStateQ = 0;
    this.shiftReg = 0;
    this.bitsSinceSync = 0;
    this.synced = false;
    this.blockIdx = 0;
    this.groupWords = [0, 0, 0, 0];
    this.groupGood = [false, false, false, false];
    this.validBlocks = 0;
    this.validGroups = 0;
    this.pilotSnrDb = 0;
    this.rdsSnrDb = 0;
    this.piCode = '';
    this.psChars.fill(' ');
    this.rtChars.fill(' ');
    this.ptyIndex = 0;
    this.clockTime = '';
    this.altFreqs.clear();
  }

  private pushBit(bit: number): void {
    this.shiftReg = ((this.shiftReg << 1) | (bit & 1)) & 0x03ffffff;
    this.bitsSinceSync++;

    if (!this.synced) {
      const syn = rdsSyndrome(this.shiftReg);
      if (syn === RDS_OFFSET_WORDS.A) {
        this.synced = true;
        this.bitsSinceSync = 0;
        this.blockIdx = 1;
        this.groupWords[0] = (this.shiftReg >>> 10) & 0xffff;
        this.groupGood = [true, false, false, false];
        this.validBlocks++;
      }
      return;
    }

    if (this.bitsSinceSync < 26) return;
    this.bitsSinceSync = 0;
    const syn = rdsSyndrome(this.shiftReg);
    const data = (this.shiftReg >>> 10) & 0xffff;
    const expected =
      this.blockIdx === 0
        ? [RDS_OFFSET_WORDS.A]
        : this.blockIdx === 1
          ? [RDS_OFFSET_WORDS.B]
          : this.blockIdx === 2
            ? [RDS_OFFSET_WORDS.C, RDS_OFFSET_WORDS.Cp]
            : [RDS_OFFSET_WORDS.D];
    const ok = expected.includes(syn);

    this.groupWords[this.blockIdx] = data;
    this.groupGood[this.blockIdx] = ok;
    if (ok) this.validBlocks++;

    if (this.blockIdx === 3) {
      if (this.groupGood[0] && this.groupGood[1]) {
        this.decodeGroup();
        this.validGroups++;
      }
      if (!this.groupGood.some(Boolean)) {
        this.synced = false;
      }
      this.blockIdx = 0;
    } else {
      this.blockIdx++;
    }
  }

  private decodeGroup(): void {
    const [A, B, C, D] = this.groupWords;
    if (this.groupGood[0]) {
      this.piCode = A.toString(16).toUpperCase().padStart(4, '0');
    }
    const groupType = (B >>> 12) & 0x0f;
    const versionB = ((B >>> 11) & 1) === 1;
    this.ptyIndex = (B >>> 5) & 0x1f;

    if (groupType === 0 && this.groupGood[3]) {
      // Group 0A/0B: PS name (2 chars per group)
      const seg = B & 0x03;
      const c1 = (D >>> 8) & 0xff;
      const c2 = D & 0xff;
      if (c1 >= 32 && c1 <= 126) this.psChars[seg * 2] = String.fromCharCode(c1);
      if (c2 >= 32 && c2 <= 126) this.psChars[seg * 2 + 1] = String.fromCharCode(c2);
      // Group 0A: Alternative Frequencies
      if (!versionB && this.groupGood[2]) {
        for (const afByte of [(C >>> 8) & 0xff, C & 0xff]) {
          if (afByte >= 1 && afByte <= 204) {
            this.altFreqs.add(Math.round((87.5 + afByte * 0.1) * 10) / 10);
          }
        }
      }
    } else if (groupType === 2) {
      // Group 2A/2B: RadioText
      const seg = B & 0x0f;
      if (!versionB && this.groupGood[2] && this.groupGood[3]) {
        const chars = [(C >>> 8) & 0xff, C & 0xff, (D >>> 8) & 0xff, D & 0xff];
        chars.forEach((cc, k) => {
          if (cc >= 32 && cc <= 126) this.rtChars[seg * 4 + k] = String.fromCharCode(cc);
        });
      } else if (versionB && this.groupGood[3]) {
        const chars = [(D >>> 8) & 0xff, D & 0xff];
        chars.forEach((cc, k) => {
          if (cc >= 32 && cc <= 126) this.rtChars[seg * 2 + k] = String.fromCharCode(cc);
        });
      }
    } else if (groupType === 4 && !versionB && this.groupGood[2] && this.groupGood[3]) {
      // Group 4A: Clock-Time UTC
      const hour = ((C & 1) << 4) | ((D >>> 12) & 0x0f);
      const minute = (D >>> 6) & 0x3f;
      if (hour <= 23 && minute <= 59) {
        this.clockTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} UTC`;
      }
    }
  }

  processIq(iq: Float32Array, rateHz: number, tuneOffsetHz: number): RdsState {
    if (rateHz < 150_000) {
      this.iqRateOk = false;
      this.pilotSnrDb = 0;
      this.rdsSnrDb = 0;
      return this.getState();
    }
    this.iqRateOk = true;

    const pairs = iq.length >> 1;
    const mpx = new Float32Array(Math.min(pairs, 4096));
    const ncoStep = (-2 * Math.PI * tuneOffsetHz) / rateHz;
    let loPhase = 0;
    const hasOff = Math.abs(tuneOffsetHz) >= 1;

    // FM discriminator on current chunk
    for (let i = 0; i < mpx.length; i++) {
      let ri = iq[i * 2];
      let rq = iq[i * 2 + 1];
      if (hasOff) {
        const c = Math.cos(loPhase);
        const s = Math.sin(loPhase);
        const ni = ri * c - rq * s;
        const nq = ri * s + rq * c;
        ri = ni;
        rq = nq;
        loPhase += ncoStep;
      }
      const cross = this.prevI * rq - this.prevQ * ri;
      const dot = this.prevI * ri + this.prevQ * rq;
      mpx[i] = Math.atan2(cross, dot) * (rateHz / (2 * Math.PI * 75_000));
      this.prevI = ri;
      this.prevQ = rq;
    }

    // Measure 19 kHz pilot & 57 kHz RDS SNR against nearby noise bins
    const p19 = goertzelPower(mpx, 0, mpx.length, 19_000, rateHz);
    const p57 = goertzelPower(mpx, 0, mpx.length, 57_000, rateHz);
    const pN1 = goertzelPower(mpx, 0, mpx.length, 24_000, rateHz);
    const pN2 = goertzelPower(mpx, 0, mpx.length, 64_000, rateHz);
    const pPilotSnr = toDb(p19) - toDb(Math.max(1e-12, pN1));
    const pRdsSnr = toDb(p57) - toDb(Math.max(1e-12, pN2));
    this.pilotSnrDb = this.pilotSnrDb * 0.6 + pPilotSnr * 0.4;
    this.rdsSnrDb = this.rdsSnrDb * 0.6 + pRdsSnr * 0.4;

    // Coherent 57 kHz BPSK demod -> 1187.5 bps differential Manchester decode
    if (this.rdsSnrDb >= 4.0) {
      const w57 = (2 * Math.PI * 57_000) / rateHz;
      const w19 = (2 * Math.PI * 19_000) / rateHz;
      const alpha = clamp(2400 / rateHz, 0.01, 0.25);
      const samplesPerChip = rateHz / 2375;

      for (let i = 0; i < mpx.length; i++) {
        const x = mpx[i];
        this.lpState += alpha * (x * Math.cos(this.nco57) - this.lpState);
        this.lpStateQ += alpha * (x * Math.sin(this.nco57) - this.lpStateQ);
        this.nco57 += w57;
        this.nco19 += w19;
        if (this.nco57 >= Math.PI * 2) this.nco57 -= Math.PI * 2;
        if (this.nco19 >= Math.PI * 2) this.nco19 -= Math.PI * 2;

        this.chipAcc += this.lpState;
        this.symPhase += 1;
        if (this.symPhase >= samplesPerChip) {
          this.symPhase -= samplesPerChip;
          const val = this.chipAcc;
          this.chipAcc = 0;
          const chip = val >= 0 ? 1 : 0;
          this.chipCount++;
          if (this.chipCount % 2 === 0) {
            // Bi-phase symbol difference
            const sym = this.lastDiffSample * val < 0 ? 1 : 0;
            const diffBit = sym ^ this.prevChip;
            this.prevChip = sym;
            this.pushBit(diffBit);
          }
          this.lastDiffSample = val;
          void chip;
        }
      }
    }

    return this.getState();
  }

  getState(): RdsState {
    const psName = this.psChars.join('').trim();
    const radioText = this.rtChars.join('').trim();
    const statusLabel = !this.iqRateOk
      ? 'RTL-SDR large bande requis (≥ 180 kHz IQ)'
      : this.synced
        ? `RDS SYNCHRONISÉ${this.piCode ? ` · PI ${this.piCode}` : ''}`
        : this.pilotSnrDb >= 8
          ? 'Pilote stéréo 19 kHz détecté — synchro RDS…'
          : 'Attente station FM avec sous-porteuse 57 kHz…';

    return {
      statusLabel,
      iqRateOk: this.iqRateOk,
      pilotSnrDb: Math.round(this.pilotSnrDb * 10) / 10,
      rdsSnrDb: Math.round(this.rdsSnrDb * 10) / 10,
      synced: this.synced,
      piCode: this.piCode,
      psName,
      radioText,
      ptyLabel: this.validGroups > 0 ? RDS_PTY_FR[this.ptyIndex] ?? 'Indéfini' : '',
      clockTime: this.clockTime,
      altFreqsMhz: Array.from(this.altFreqs).sort((a, b) => a - b).slice(0, 10),
      validBlocks: this.validBlocks,
      validGroups: this.validGroups,
    };
  }
}

// ---------------------------------------------------------------------------
// 6. NDB & Maritime DGPS LF/MF Decoder (190–535 kHz)
// ---------------------------------------------------------------------------

const NDB_MORSE: Record<string, string> = {
  '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F',
  '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L',
  '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
  '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
  '-.--': 'Y', '--..': 'Z', '-----': '0', '.----': '1', '..---': '2',
  '...--': '3', '....-': '4', '.....': '5', '-....': '6', '--...': '7',
  '---..': '8', '----.': '9',
};

export interface NdbDgpsState {
  statusLabel: string;
  signalKind: 'NONE' | 'NDB_CW' | 'DGPS_MSK';
  peakToneHz: number;
  snrDb: number;
  wpm: number;
  dgpsBaud: 0 | 100 | 200;
  decodedId: string;
  recentIds: string[];
  toneActive: boolean;
}

export class NdbDgpsDecoder {
  private readonly sampleRate: number;
  private buf: Float32Array;
  private idx = 0;
  private peakToneHz = 1020;
  private snrDb = 0;
  private signalKind: 'NONE' | 'NDB_CW' | 'DGPS_MSK' = 'NONE';
  private dgpsBaud: 0 | 100 | 200 = 0;
  private cwHits = 0;
  private dgpsHits = 0;

  // Simple Morse key state on 25 ms blocks
  private keyOn = false;
  private keyMs = 0;
  private offMs = 0;
  private ditMs = 130; // NDBs are typically ~7–10 WPM (100–160 ms dit)
  private pattern = '';
  private decodedId = '';
  private recentIds: string[] = [];

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.buf = new Float32Array(Math.round(sampleRate * 0.025)); // 25 ms
  }

  reset(): void {
    this.buf.fill(0);
    this.idx = 0;
    this.peakToneHz = 1020;
    this.snrDb = 0;
    this.signalKind = 'NONE';
    this.dgpsBaud = 0;
    this.cwHits = 0;
    this.dgpsHits = 0;
    this.keyOn = false;
    this.keyMs = 0;
    this.offMs = 0;
    this.pattern = '';
    this.decodedId = '';
    this.recentIds = [];
  }

  private flushChar(): void {
    if (!this.pattern) return;
    const ch = NDB_MORSE[this.pattern];
    this.pattern = '';
    if (ch) {
      this.decodedId = (this.decodedId + ch).slice(-32);
    }
  }

  private analyzeBlock(): void {
    const n = this.buf.length;
    let peakPow = 0;
    let bestF = 1020;
    let sumPow = 0;
    let count = 0;
    const spec: { f: number; p: number }[] = [];

    for (let f = 320; f <= 1360; f += 40) {
      const p = goertzelPower(this.buf, 0, n, f, this.sampleRate);
      spec.push({ f, p });
      sumPow += p;
      count++;
      if (p > peakPow) {
        peakPow = p;
        bestF = f;
      }
    }

    const noiseAvg = Math.max(1e-12, (sumPow - peakPow) / Math.max(1, count - 1));
    const snr = toDb(peakPow) - toDb(noiseAvg);
    this.snrDb = this.snrDb * 0.6 + snr * 0.4;
    const active = snr >= 10.0 && toDb(peakPow) > -62;

    if (active) {
      this.peakToneHz = bestF;
      // Check for DGPS MSK twin-lobe spectrum (±50 Hz = 100 bd, ±100 Hz = 200 bd)
      const pM100 = goertzelPower(this.buf, 0, n, bestF - 100, this.sampleRate);
      const pP100 = goertzelPower(this.buf, 0, n, bestF + 100, this.sampleRate);
      const pM50 = goertzelPower(this.buf, 0, n, bestF - 50, this.sampleRate);
      const pP50 = goertzelPower(this.buf, 0, n, bestF + 50, this.sampleRate);
      const lobes200 = Math.min(pM100, pP100) / Math.max(1e-12, noiseAvg);
      const lobes100 = Math.min(pM50, pP50) / Math.max(1e-12, noiseAvg);

      if (lobes200 >= 4.0) {
        this.dgpsHits = Math.min(10, this.dgpsHits + 1);
        this.cwHits = Math.max(0, this.cwHits - 1);
        if (this.dgpsHits >= 3) {
          this.signalKind = 'DGPS_MSK';
          this.dgpsBaud = 200;
        }
      } else if (lobes100 >= 4.0 && lobes100 > lobes200) {
        this.dgpsHits = Math.min(10, this.dgpsHits + 1);
        this.cwHits = Math.max(0, this.cwHits - 1);
        if (this.dgpsHits >= 3) {
          this.signalKind = 'DGPS_MSK';
          this.dgpsBaud = 100;
        }
      } else {
        this.cwHits = Math.min(10, this.cwHits + 1);
        this.dgpsHits = Math.max(0, this.dgpsHits - 1);
        if (this.cwHits >= 3) {
          this.signalKind = 'NDB_CW';
          this.dgpsBaud = 0;
        }
      }
    } else {
      this.cwHits = Math.max(0, this.cwHits - 1);
      this.dgpsHits = Math.max(0, this.dgpsHits - 1);
      if (this.cwHits === 0 && this.dgpsHits === 0 && this.snrDb < 6.0) {
        this.signalKind = 'NONE';
        this.dgpsBaud = 0;
      }
    }

    // CW Morse keyer for NDB callsigns
    const blockMs = 25;
    if (this.signalKind !== 'DGPS_MSK' && active) {
      if (!this.keyOn) {
        if (this.offMs >= this.ditMs * 2.1 && this.pattern) {
          this.flushChar();
        }
        if (this.offMs >= this.ditMs * 5.8 && this.decodedId.trim().length >= 2) {
          const id = this.decodedId.trim().slice(-4);
          if (!this.recentIds.includes(id)) {
            this.recentIds = [id, ...this.recentIds].slice(0, 12);
          }
          this.decodedId += ' ';
        }
        this.keyOn = true;
        this.keyMs = blockMs;
        this.offMs = 0;
      } else {
        this.keyMs += blockMs;
      }
    } else {
      if (this.keyOn) {
        if (this.keyMs >= 45 && this.keyMs < this.ditMs * 1.9) {
          this.pattern += '.';
          this.ditMs = clamp(this.ditMs * 0.8 + this.keyMs * 0.2, 65, 220);
        } else if (this.keyMs >= this.ditMs * 1.9 && this.keyMs < 1400) {
          this.pattern += '-';
        }
        this.keyOn = false;
        this.keyMs = 0;
        this.offMs = blockMs;
      } else {
        this.offMs += blockMs;
        if (this.offMs >= this.ditMs * 3.0 && this.pattern) {
          this.flushChar();
        }
      }
    }
    void spec;
  }

  processAudio(audio: Float32Array): NdbDgpsState {
    for (let i = 0; i < audio.length; i++) {
      this.buf[this.idx++] = audio[i];
      if (this.idx >= this.buf.length) {
        this.idx = 0;
        this.analyzeBlock();
      }
    }
    return this.getState();
  }

  getState(): NdbDgpsState {
    const wpm = Math.round(1200 / Math.max(60, this.ditMs));
    const statusLabel =
      this.signalKind === 'DGPS_MSK'
        ? `BALISE DGPS MSK DÉTECTÉE (${this.dgpsBaud} bd)`
        : this.signalKind === 'NDB_CW'
          ? `BALISE NDB CW DÉTECTÉE (${this.peakToneHz} Hz)`
          : 'Attente balise LF/MF NDB (190–435 kHz) ou DGPS (285–325 kHz)…';

    return {
      statusLabel,
      signalKind: this.signalKind,
      peakToneHz: this.peakToneHz,
      snrDb: Math.round(this.snrDb * 10) / 10,
      wpm,
      dgpsBaud: this.dgpsBaud,
      decodedId: this.decodedId.trim(),
      recentIds: [...this.recentIds],
      toneActive: this.keyOn && this.signalKind === 'NDB_CW',
    };
  }
}

// ---------------------------------------------------------------------------
// 7. LoRa / Meshtastic Chirp Spread Spectrum Burst Detector (IQ)
//    Detects real linear up/down chirps, estimates bandwidth & SF
// ---------------------------------------------------------------------------

export interface LoraBurst {
  id: string;
  utc: string;
  offsetHz: number;
  bandwidthKhz: number;
  sfEstimate: string;
  direction: 'UP' | 'DOWN' | 'MIXTE';
  snrDb: number;
  durationMs: number;
}

export interface LoraState {
  statusLabel: string;
  iqRateOk: boolean;
  noiseFloorDb: number;
  lastPeakSnrDb: number;
  burstCount: number;
  activeBurst: boolean;
  bursts: LoraBurst[];
}

export class LoraDetector {
  private noisePow = 0;
  private warmupBlocks = 0;
  private lastPeakSnrDb = 0;
  private burstCount = 0;
  private activeBurst = false;
  private bursts: LoraBurst[] = [];
  private iqRateOk = false;
  private lastBurstMs = 0;

  reset(): void {
    this.noisePow = 0;
    this.warmupBlocks = 0;
    this.lastPeakSnrDb = 0;
    this.burstCount = 0;
    this.activeBurst = false;
    this.bursts = [];
    this.lastBurstMs = 0;
  }

  processIq(iq: Float32Array, rateHz: number): LoraState {
    if (rateHz < 200_000) {
      this.iqRateOk = false;
      return this.getState();
    }
    this.iqRateOk = true;

    const pairs = iq.length >> 1;
    if (pairs < 256) return this.getState();

    // Split chunk into 8 time slices and compute instantaneous frequency + power
    const slices = 8;
    const sliceLen = Math.floor(pairs / slices);
    const instFreq: number[] = [];
    const slicePow: number[] = [];
    let maxPow = 0;
    let avgPow = 0;

    for (let s = 0; s < slices; s++) {
      const base = s * sliceLen;
      let pSum = 0;
      let reSum = 0;
      let imSum = 0;
      for (let i = 1; i < sliceLen; i++) {
        const idx0 = (base + i - 1) * 2;
        const idx1 = (base + i) * 2;
        const i0 = iq[idx0];
        const q0 = iq[idx0 + 1];
        const i1 = iq[idx1];
        const q1 = iq[idx1 + 1];
        pSum += i1 * i1 + q1 * q1;
        // Complex conjugate product z[n] * conj(z[n-1])
        reSum += i1 * i0 + q1 * q0;
        imSum += q1 * i0 - i1 * q0;
      }
      const p = pSum / Math.max(1, sliceLen - 1);
      const f = (Math.atan2(imSum, reSum) * rateHz) / (2 * Math.PI);
      slicePow.push(p);
      instFreq.push(f);
      avgPow += p;
      if (p > maxPow) maxPow = p;
    }
    avgPow /= slices;

    // Initialize & adapt noise floor safely (prevents first-block false burst)
    if (this.warmupBlocks < 2 || this.noisePow <= 0) {
      this.noisePow = this.noisePow <= 0 ? avgPow : Math.min(this.noisePow, avgPow) * 0.6 + avgPow * 0.4;
      this.warmupBlocks++;
      this.activeBurst = false;
      return this.getState();
    }
    if (avgPow < this.noisePow * 3.0) {
      this.noisePow = this.noisePow * 0.9 + avgPow * 0.1;
    }

    const snrDb = toDb(maxPow) - toDb(Math.max(1e-12, this.noisePow));
    this.lastPeakSnrDb = this.lastPeakSnrDb * 0.5 + snrDb * 0.5;

    // Linear regression (R^2) + phase-vector coherence check for true chirp
    const activePts: { x: number; y: number }[] = [];
    let fMin = Infinity;
    let fMax = -Infinity;

    for (let s = 0; s < slices; s++) {
      if (slicePow[s] > this.noisePow * 5.0) {
        activePts.push({ x: s, y: instFreq[s] });
        if (instFreq[s] < fMin) fMin = instFreq[s];
        if (instFreq[s] > fMax) fMax = instFreq[s];
      }
    }

    let slope = 0;
    let r2 = 0;
    if (activePts.length >= 4) {
      const n = activePts.length;
      const mx = activePts.reduce((acc, p) => acc + p.x, 0) / n;
      const my = activePts.reduce((acc, p) => acc + p.y, 0) / n;
      let num = 0;
      let dx2 = 0;
      let dy2 = 0;
      for (const p of activePts) {
        const dx = p.x - mx;
        const dy = p.y - my;
        num += dx * dy;
        dx2 += dx * dx;
        dy2 += dy * dy;
      }
      if (dx2 > 0 && dy2 > 0) {
        slope = num / dx2;
        r2 = (num * num) / (dx2 * dy2);
      }
    }

    // Slice duration and total span inferred from fitted linear chirp
    const activeSlices = activePts.length;
    const fittedSpanHz = Math.abs(slope) * Math.max(1, activeSlices);
    const spanHz = Math.max(fMax > fMin ? fMax - fMin : 0, fittedSpanHz);
    const isLinearChirp =
      activeSlices >= 5 &&
      snrDb >= 8.0 &&
      r2 >= 0.88 &&
      fittedSpanHz >= 45_000 &&
      fittedSpanHz <= 650_000;

    const nowMs = Date.now();
    this.activeBurst = isLinearChirp;

    if (isLinearChirp && nowMs - this.lastBurstMs >= 350) {
      this.lastBurstMs = nowMs;
      const bwKhz =
        fittedSpanHz < 180_000 ? 125 : fittedSpanHz < 360_000 ? 250 : 500;
      const direction: LoraBurst['direction'] = slope > 0 ? 'UP' : 'DOWN';
      const durationMs = Math.round(((activeSlices * sliceLen) / rateHz) * 1000 * 10) / 10;
      const centerOff = Math.round((fMin + fMax) / 2);
      const slopeHzPerSec =
        fittedSpanHz / Math.max(0.0005, (activeSlices * sliceLen) / rateHz);
      // Estimate SF: chirpRate = BW^2 / 2^SF => SF = log2(BW^2 / chirpRate)
      const bwHz = bwKhz * 1000;
      const sfRaw = Math.log2(Math.max(1, (bwHz * bwHz) / Math.max(1, slopeHzPerSec)));
      const sfNum = clamp(Math.round(sfRaw), 7, 12);

      this.burstCount++;
      this.bursts = [
        {
          id: `lora-${nowMs}-${this.burstCount}`,
          utc: utcNowStr(),
          offsetHz: centerOff,
          bandwidthKhz: bwKhz,
          sfEstimate: `SF${sfNum}`,
          direction,
          snrDb: Math.round(snrDb * 10) / 10,
          durationMs,
        },
        ...this.bursts,
      ].slice(0, 30);
    }
    void spanHz;

    return this.getState();
  }

  getState(): LoraState {
    return {
      statusLabel: !this.iqRateOk
        ? 'RTL-SDR large bande requis (≥ 200 kHz IQ)'
        : this.activeBurst
          ? 'CHIRP LORA / MESHTASTIC DÉTECTÉ'
          : 'Veille rafales chirp CSS (125 / 250 / 500 kHz)…',
      iqRateOk: this.iqRateOk,
      noiseFloorDb: Math.round(toDb(this.noisePow) * 10) / 10,
      lastPeakSnrDb: Math.round(this.lastPeakSnrDb * 10) / 10,
      burstCount: this.burstCount,
      activeBurst: this.activeBurst,
      bursts: [...this.bursts],
    };
  }
}
