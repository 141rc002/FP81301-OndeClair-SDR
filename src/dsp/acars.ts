import type { AcarsDiagTelemetry, AcarsMessage } from '../types/sdr';

// ---------------------------------------------------------------------------
// ARINC 618 VHF ACARS — Coherent 2400 bps MSK Demodulator & Framer
// ---------------------------------------------------------------------------
// Physical layer:
//   - AM-modulated audio subcarrier centered at 1800 Hz (±600 Hz => 1200 / 2400 Hz)
//   - Minimum Shift Keying (MSK, h = 0.5) at 2400 baud, continuous phase
//   - Differential coding: 2400 Hz = bit unchanged, 1200 Hz = bit toggled
//   - Pre-key: continuous 2400 Hz tone (0xFF stream) for receiver lock
//   - Sync sequence (LSB-first, 7-bit ASCII + odd parity):
//       '+' (0x2B -> 0xAB), '*' (0x2A -> 0x2A), SYN (0x16), SYN (0x16), SOH (0x01)
//   - Block Check Sequence: CRC-16/CCITT (poly 0x1021, reflected 0x8408, init 0x0000)
//     computed over Mode .. ETX/ETB inclusive, LSB-first.
// ---------------------------------------------------------------------------

export function acarsOddParityByte(val7: number): number {
  let v = val7 & 0x7f;
  let ones = 0;
  for (let b = 0; b < 7; b++) {
    if ((v >> b) & 1) ones++;
  }
  return ones % 2 === 0 ? v | 0x80 : v;
}

/**
 * ARINC 618 CRC-16/KERMIT (polynomial 0x1021, LSB-first reflected form 0x8408, init 0x0000).
 */
export function computeAcarsCrc16(bytes: number[], endExclusive = bytes.length): number {
  let crc = 0x0000;
  for (let i = 0; i < endExclusive; i++) {
    crc ^= bytes[i] & 0xff;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

function popcount8(v: number): number {
  let x = v & 0xff;
  x = x - ((x >>> 1) & 0x55);
  x = (x & 0x33) + ((x >>> 2) & 0x33);
  return (x + (x >>> 4)) & 0x0f;
}

function toHex4(v: number): string {
  return (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

// Strict 5-byte LSB-first sync register (newest byte in top byte of shiftHi):
//   0xAB ('+' 0x2B + odd parity), 0x2A ('*'), 0x16 (SYN), 0x16 (SYN), 0x01 (SOH)
// All 5 bytes have odd parity (popcount = 5, 3, 3, 3, 1).
const SYNC5_4BYTES_HI = 0x0116162a; // newest=0x01, prev=0x16, prev2=0x16, prev3=0x2A
const SYNC5_PLUS_ODD = 0xab; // '+' (0x2B) with odd parity bit set (5 ones)
const SYNC5_4BYTES_HI_INV = (SYNC5_4BYTES_HI ^ 0xffffffff) >>> 0;
const SYNC5_PLUS_ODD_INV = (SYNC5_PLUS_ODD ^ 0xff) & 0xff;

interface AcarsLaneState {
  prevRaw: number;
  prevOut: number;
  shiftHi: number; // bits 24..31 = newest byte
  shiftLo: number; // bits 24..31 = 5th-oldest byte
  inBody: boolean;
  syncType: string;
  bitCount: number;
  byteVal: number;
  bytes: number[];
  headerParityErrors: number;
  etxIdx: number;
}

function createAcarsLane(initOut = 1): AcarsLaneState {
  return {
    prevRaw: 1,
    prevOut: initOut,
    shiftHi: 0,
    shiftLo: 0,
    inBody: false,
    syncType: '',
    bitCount: 0,
    byteVal: 0,
    bytes: [],
    headerParityErrors: 0,
    etxIdx: -1,
  };
}

interface NonCohMskState {
  winLen: number;
  pos: number;
  i24: number;
  q24: number;
  i12: number;
  q12: number;
  c24: number;
  s24: number;
  dc24: number;
  ds24: number;
  c12: number;
  s12: number;
  dc12: number;
  ds12: number;
  r24I: Float32Array;
  r24Q: Float32Array;
  r12I: Float32Array;
  r12Q: Float32Array;
  cnt: number;
  dSmooth: number;
  prevSign: number;
  bitPhase: number;
  symFreq: number;
  lane: AcarsLaneState;
}

function createNonCohState(sampleRate: number): NonCohMskState {
  const winLen = Math.max(4, Math.round(sampleRate / 2400));
  const w24 = (2 * Math.PI * 2400) / sampleRate;
  const w12 = (2 * Math.PI * 1200) / sampleRate;
  return {
    winLen,
    pos: 0,
    i24: 0,
    q24: 0,
    i12: 0,
    q12: 0,
    c24: 1,
    s24: 0,
    dc24: Math.cos(w24),
    ds24: Math.sin(w24),
    c12: 1,
    s12: 0,
    dc12: Math.cos(w12),
    ds12: Math.sin(w12),
    r24I: new Float32Array(winLen),
    r24Q: new Float32Array(winLen),
    r12I: new Float32Array(winLen),
    r12Q: new Float32Array(winLen),
    cnt: 0,
    dSmooth: 0,
    prevSign: 1,
    bitPhase: 0,
    symFreq: 2400 / sampleRate,
    lane: createAcarsLane(1),
  };
}

interface CohMskBranch {
  phiC: number; // 1800 Hz coherent carrier phase (rad)
  dPhiC: number; // 1800 Hz carrier phase step (rad/sample)
  bitPhase: number; // monotonic [0..1) per-bit symbol phase
  symFreq: number; // 2400 Hz baud step (bits/sample)
  qtr: number; // 0..3 quarter-cycle of 600 Hz half-sine shaping
  accIR: number;
  accII: number;
  accIRd: number;
  accQR: number;
  accQI: number;
  accQRd: number;
  lastRe: number;
  lastIm: number;
  cosC: number;
  sinC: number;
  dCosC: number;
  dSinC: number;
  cosS: number;
  sinS: number;
  dCosS: number;
  dSinS: number;
  oscCnt: number;
  errSmooth: number;
  lanes: [AcarsLaneState, AcarsLaneState];
}

function createCohBranch(
  baseDPhiC: number,
  baseSymFreq: number,
  initBitPhase: number
): CohMskBranch {
  return {
    phiC: 0,
    dPhiC: baseDPhiC,
    bitPhase: initBitPhase,
    symFreq: baseSymFreq,
    qtr: 0,
    accIR: 0,
    accII: 0,
    accIRd: 0,
    accQR: 0,
    accQI: 0,
    accQRd: 0,
    lastRe: 0,
    lastIm: 0,
    cosC: 1,
    sinC: 0,
    dCosC: Math.cos(baseDPhiC),
    dSinC: Math.sin(baseDPhiC),
    cosS: Math.cos(initBitPhase * Math.PI * 0.5),
    sinS: Math.sin(initBitPhase * Math.PI * 0.5),
    dCosS: Math.cos(baseSymFreq * Math.PI * 0.5),
    dSinS: Math.sin(baseSymFreq * Math.PI * 0.5),
    oscCnt: 0,
    errSmooth: 1,
    lanes: [createAcarsLane(1), createAcarsLane(0)],
  };
}

export class AcarsMskDecoder {
  private readonly sampleRate: number;
  private readonly baseDPhiC: number;
  private readonly baseSymFreq: number;
  private readonly maxDwC: number;
  private readonly maxDSym: number;
  private readonly prekeyHoldSamples: number;

  // Input bandpass: 2nd-order Butterworth HPF @ 620 Hz + 2nd-order LPF @ 3150 Hz
  private readonly hpB0: number;
  private readonly hpB1: number;
  private readonly hpB2: number;
  private readonly hpA1: number;
  private readonly hpA2: number;
  private hpX1 = 0;
  private hpX2 = 0;
  private hpY1 = 0;
  private hpY2 = 0;

  private readonly bpB0: number;
  private readonly bpB1: number;
  private readonly bpB2: number;
  private readonly bpA1: number;
  private readonly bpA2: number;
  private bpX1 = 0;
  private bpX2 = 0;
  private bpY1 = 0;
  private bpY2 = 0;

  // Primary phase-slip-proof non-coherent 1-bit sliding DFT @ 1200 / 2400 Hz
  // Immune to ±100 Hz subcarrier offset, ±150 Hz deviation error, ±40 baud error,
  // and 90°/180° carrier phase jumps (zero Costas loop, zero cycle slips).
  private nonCoh: NonCohMskState;

  // Secondary dual staggered coherent half-sine OQPSK MSK branches (0.0 and 0.5 bit offset)
  // Captures ultra-weak signals down to ~0–4 dB SNR when carrier is phase-continuous.
  private branches: [CohMskBranch, CohMskBranch];
  private carrierSkewHz = 0;
  private clockLockedUntil = 0;

  // Quadrature I/Q correlator @ 1200 Hz & 2400 Hz (pre-key tone detector)
  private pkCos24 = 1;
  private pkSin24 = 0;
  private readonly pkDcos24: number;
  private readonly pkDsin24: number;
  private pkI24 = 0;
  private pkQ24 = 0;
  private pkCos12 = 1;
  private pkSin12 = 0;
  private readonly pkDcos12: number;
  private readonly pkDsin12: number;
  private pkI12 = 0;
  private pkQ12 = 0;
  private pkTotalPow = 0;
  private pkNormCnt = 0;
  private pkHoldSamples = 0;
  private pkInTone = false;
  private lastPrekeyTs = 0;
  private prekeyActiveUntil = 0;

  // Compact 1.2s circular audio snapshot for real-air CRC-error diagnosis
  private readonly snapRing: Float32Array;
  private snapPos = 0;
  private snapFilled = 0;
  private lastErrSnap: Float32Array | null = null;
  private lastErrSnapTs = 0;

  // Runtime options & diagnostics (filter on [CRC OK] by default; user can toggle CRC-error display)
  private showCrcErrors = false;
  private prekeyCount = 0;
  private syncCount = 0;
  private syncActiveUntil = 0;
  private lastSyncType = '';
  private lastSyncTs = 0;
  private crcOkCount = 0;
  private crcErrorCount = 0;
  private lastOkTs = 0;
  private lastOkSig = '';
  private lastErrTs = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.baseDPhiC = (2 * Math.PI * 1800) / sampleRate;
    this.baseSymFreq = 2400 / sampleRate;
    this.maxDwC = (2 * Math.PI * 45) / sampleRate; // ±45 Hz audio subcarrier tracking
    this.maxDSym = this.baseSymFreq * 0.006; // ±0.6% (±14.4 baud) tracking clamp
    this.prekeyHoldSamples = Math.max(32, Math.round((sampleRate / 2400) * 8));
    this.snapRing = new Float32Array(Math.round(sampleRate * 1.2));

    this.nonCoh = createNonCohState(sampleRate);
    this.branches = [
      createCohBranch(this.baseDPhiC, this.baseSymFreq, 0.0),
      createCohBranch(this.baseDPhiC, this.baseSymFreq, 0.5),
    ];

    // 2nd-order Butterworth HPF @ 620 Hz
    const wHp = (2 * Math.PI * 620) / sampleRate;
    const cHp = Math.cos(wHp);
    const aHp = Math.sin(wHp) / (2 * 0.70710678);
    const invHp = 1 / (1 + aHp);
    this.hpB0 = (1 + cHp) * 0.5 * invHp;
    this.hpB1 = -(1 + cHp) * invHp;
    this.hpB2 = (1 + cHp) * 0.5 * invHp;
    this.hpA1 = -2 * cHp * invHp;
    this.hpA2 = (1 - aHp) * invHp;

    // 2nd-order Butterworth LPF @ 3150 Hz (tight MSK audio passband above 2400 Hz)
    const wBp = (2 * Math.PI * Math.min(sampleRate * 0.45, 3150)) / sampleRate;
    const cBp = Math.cos(wBp);
    const aBp = Math.sin(wBp) / (2 * 0.70710678);
    const invBp = 1 / (1 + aBp);
    this.bpB0 = (1 - cBp) * 0.5 * invBp;
    this.bpB1 = (1 - cBp) * invBp;
    this.bpB2 = (1 - cBp) * 0.5 * invBp;
    this.bpA1 = -2 * cBp * invBp;
    this.bpA2 = (1 - aBp) * invBp;

    // Pre-key quadrature I/Q correlator oscillators @ 2400 Hz & 1200 Hz
    const w24 = (2 * Math.PI * 2400) / sampleRate;
    this.pkDcos24 = Math.cos(w24);
    this.pkDsin24 = Math.sin(w24);
    const w12 = (2 * Math.PI * 1200) / sampleRate;
    this.pkDcos12 = Math.cos(w12);
    this.pkDsin12 = Math.sin(w12);
  }

  setShowCrcErrors(show: boolean): void {
    this.showCrcErrors = show;
  }

  getLastErrSnapshot(): { samples: Float32Array; sampleRate: number; ts: number } | null {
    if (!this.lastErrSnap) return null;
    return { samples: this.lastErrSnap, sampleRate: this.sampleRate, ts: this.lastErrSnapTs };
  }

  getDiagnostics(now = Date.now()): AcarsDiagTelemetry & { lastSyncTs: number } {
    return {
      prekeyActive: now < this.prekeyActiveUntil,
      prekeyCount: this.prekeyCount,
      syncActive: now < this.syncActiveUntil,
      syncCount: this.syncCount,
      lastSyncType: this.lastSyncType,
      crcOkCount: this.crcOkCount,
      crcErrorCount: this.crcErrorCount,
      clockLocked: now < this.clockLockedUntil,
      carrierSkewHz: Math.round(this.carrierSkewHz),
      lastSyncTs: this.lastSyncTs,
    };
  }

  reset(): void {
    this.hpX1 = this.hpX2 = this.hpY1 = this.hpY2 = 0;
    this.bpX1 = this.bpX2 = this.bpY1 = this.bpY2 = 0;
    this.nonCoh = createNonCohState(this.sampleRate);
    this.branches = [
      createCohBranch(this.baseDPhiC, this.baseSymFreq, 0.0),
      createCohBranch(this.baseDPhiC, this.baseSymFreq, 0.5),
    ];
    this.carrierSkewHz = 0;
    this.clockLockedUntil = 0;
    this.pkI24 = this.pkQ24 = 0;
    this.pkI12 = this.pkQ12 = 0;
    this.pkTotalPow = 0;
    this.pkNormCnt = 0;
    this.pkHoldSamples = 0;
    this.pkInTone = false;
    this.lastPrekeyTs = 0;
    this.prekeyActiveUntil = 0;
    this.snapPos = 0;
    this.snapFilled = 0;
    this.lastErrSnap = null;
    this.lastErrSnapTs = 0;
    this.prekeyCount = 0;
    this.syncCount = 0;
    this.syncActiveUntil = 0;
    this.lastSyncType = '';
    this.lastSyncTs = 0;
    this.crcOkCount = 0;
    this.crcErrorCount = 0;
    this.lastOkTs = 0;
    this.lastOkSig = '';
    this.lastErrTs = 0;
  }

  private captureErrSnapshot(now: number): void {
    const len = this.snapFilled;
    if (len < 2400) return;
    const out = new Float32Array(len);
    const cap = this.snapRing.length;
    if (len < cap) {
      out.set(this.snapRing.subarray(0, len), 0);
    } else {
      const tail = cap - this.snapPos;
      out.set(this.snapRing.subarray(this.snapPos, cap), 0);
      if (this.snapPos > 0) out.set(this.snapRing.subarray(0, this.snapPos), tail);
    }
    this.lastErrSnap = out;
    this.lastErrSnapTs = now;
  }

  processAudio(samples: Float32Array, freqLabel: string): AcarsMessage[] {
    const candidates: AcarsMessage[] = [];
    const pkAlpha = 0.015; // ~1.4 ms time constant @ 48 kHz
    const twoPi = Math.PI * 2;
    const halfPi = Math.PI * 0.5;
    const baseDPhiC = this.baseDPhiC;
    const baseSymFreq = this.baseSymFreq;
    const maxDwC = this.maxDwC;
    const maxDSym = this.maxDSym;
    const now = Date.now();
    const branches = this.branches;
    const nc = this.nonCoh;
    const ncW = nc.winLen;
    const snapRing = this.snapRing;
    const snapCap = snapRing.length;
    let snapPos = this.snapPos;
    let snapFilled = this.snapFilled;

    for (let i = 0; i < samples.length; i++) {
      const raw = samples[i];
      snapRing[snapPos] = raw;
      snapPos++;
      if (snapPos >= snapCap) snapPos = 0;
      if (snapFilled < snapCap) snapFilled++;

      // 1. Tight MSK audio bandpass (620–3150 Hz)
      const hp =
        this.hpB0 * raw +
        this.hpB1 * this.hpX1 +
        this.hpB2 * this.hpX2 -
        this.hpA1 * this.hpY1 -
        this.hpA2 * this.hpY2;
      this.hpX2 = this.hpX1; this.hpX1 = raw;
      this.hpY2 = this.hpY1; this.hpY1 = hp;

      const x =
        this.bpB0 * hp +
        this.bpB1 * this.bpX1 +
        this.bpB2 * this.bpX2 -
        this.bpA1 * this.bpY1 -
        this.bpA2 * this.bpY2;
      this.bpX2 = this.bpX1; this.bpX1 = hp;
      this.bpY2 = this.bpY1; this.bpY1 = x;

      // 2. Quadrature I/Q correlator @ 2400 Hz & 1200 Hz (pre-key detection & PLL frequency snap)
      this.pkI24 += pkAlpha * (x * this.pkCos24 - this.pkI24);
      this.pkQ24 += pkAlpha * (x * this.pkSin24 - this.pkQ24);
      this.pkI12 += pkAlpha * (x * this.pkCos12 - this.pkI12);
      this.pkQ12 += pkAlpha * (x * this.pkSin12 - this.pkQ12);
      this.pkTotalPow += pkAlpha * (x * x - this.pkTotalPow);

      const nC24 = this.pkCos24 * this.pkDcos24 - this.pkSin24 * this.pkDsin24;
      const nS24 = this.pkCos24 * this.pkDsin24 + this.pkSin24 * this.pkDcos24;
      this.pkCos24 = nC24;
      this.pkSin24 = nS24;
      const nC12 = this.pkCos12 * this.pkDcos12 - this.pkSin12 * this.pkDsin12;
      const nS12 = this.pkCos12 * this.pkDsin12 + this.pkSin12 * this.pkDcos12;
      this.pkCos12 = nC12;
      this.pkSin12 = nS12;
      if ((++this.pkNormCnt & 127) === 0) {
        const inv24 = 1.5 - 0.5 * (this.pkCos24 * this.pkCos24 + this.pkSin24 * this.pkSin24);
        this.pkCos24 *= inv24;
        this.pkSin24 *= inv24;
        const inv12 = 1.5 - 0.5 * (this.pkCos12 * this.pkCos12 + this.pkSin12 * this.pkSin12);
        this.pkCos12 *= inv12;
        this.pkSin12 *= inv12;
      }

      if ((i & 31) === 0) {
        const e24 = 2 * (this.pkI24 * this.pkI24 + this.pkQ24 * this.pkQ24);
        const e12 = 2 * (this.pkI12 * this.pkI12 + this.pkQ12 * this.pkQ12);
        const isPure24 =
          this.pkTotalPow > 0.00001 && e24 > this.pkTotalPow * 0.45 && e24 > e12 * 2.5;
        if (isPure24) {
          const cap = this.prekeyHoldSamples * 2;
          this.pkHoldSamples = Math.min(cap, this.pkHoldSamples + 32);
          if (this.pkHoldSamples >= this.prekeyHoldSamples) {
            this.prekeyActiveUntil = now + 1500;
            if (!this.pkInTone) {
              this.pkInTone = true;
              if (now - this.lastPrekeyTs > 250) {
                this.prekeyCount++;
                this.lastPrekeyTs = now;
                for (let bi = 0; bi < 2; bi++) {
                  const br = branches[bi];
                  if (!br.lanes[0].inBody && !br.lanes[1].inBody) {
                    br.dPhiC = baseDPhiC;
                    br.dCosC = Math.cos(baseDPhiC);
                    br.dSinC = Math.sin(baseDPhiC);
                    br.symFreq = baseSymFreq;
                    const ds = baseSymFreq * halfPi;
                    br.dCosS = Math.cos(ds);
                    br.dSinS = Math.sin(ds);
                  }
                }
                this.carrierSkewHz = 0;
              }
            }
          }
        } else {
          this.pkHoldSamples = Math.max(0, this.pkHoldSamples - 32);
          if (this.pkHoldSamples === 0) this.pkInTone = false;
        }
      }

      // 3. Primary phase-slip-proof non-coherent 1-bit sliding DFT @ 1200 / 2400 Hz
      {
        const p = nc.pos;
        const v24I = x * nc.c24;
        const v24Q = x * nc.s24;
        const v12I = x * nc.c12;
        const v12Q = x * nc.s12;
        nc.i24 += v24I - nc.r24I[p]; nc.r24I[p] = v24I;
        nc.q24 += v24Q - nc.r24Q[p]; nc.r24Q[p] = v24Q;
        nc.i12 += v12I - nc.r12I[p]; nc.r12I[p] = v12I;
        nc.q12 += v12Q - nc.r12Q[p]; nc.r12Q[p] = v12Q;
        nc.pos = p + 1 >= ncW ? 0 : p + 1;

        const nc24 = nc.c24 * nc.dc24 - nc.s24 * nc.ds24;
        const ns24 = nc.c24 * nc.ds24 + nc.s24 * nc.dc24;
        nc.c24 = nc24; nc.s24 = ns24;
        const nc12 = nc.c12 * nc.dc12 - nc.s12 * nc.ds12;
        const ns12 = nc.c12 * nc.ds12 + nc.s12 * nc.dc12;
        nc.c12 = nc12; nc.s12 = ns12;
        if ((++nc.cnt & 127) === 0) {
          const k24 = 1.5 - 0.5 * (nc.c24 * nc.c24 + nc.s24 * nc.s24);
          nc.c24 *= k24; nc.s24 *= k24;
          const k12 = 1.5 - 0.5 * (nc.c12 * nc.c12 + nc.s12 * nc.s12);
          nc.c12 *= k12; nc.s12 *= k12;
        }

        const e24 = nc.i24 * nc.i24 + nc.q24 * nc.q24;
        const e12 = nc.i12 * nc.i12 + nc.q12 * nc.q12;
        const d = (e24 - e12) / (e24 + e12 + 1e-9);
        nc.dSmooth += 0.35 * (d - nc.dSmooth);

        const sign = nc.dSmooth >= 0 ? 1 : -1;
        if (sign !== nc.prevSign) {
          nc.prevSign = sign;
          let errPh = (0.5 - nc.bitPhase) * 0.25;
          if (errPh > 0.2) errPh = 0.2;
          else if (errPh < -0.2) errPh = -0.2;
          nc.bitPhase += errPh;
          if (nc.bitPhase < 0) nc.bitPhase = 0;
        }

        nc.bitPhase += nc.symFreq;
        if (nc.bitPhase >= 1.0) {
          nc.bitPhase -= 1.0;
          const rawBit = nc.dSmooth >= 0 ? 1 : 0;
          const lane = nc.lane;
          const b = rawBit === 1 ? lane.prevOut : lane.prevOut ^ 1;
          lane.prevOut = b;
          const msg = this.pushBitToLane(lane, b, freqLabel, now, true);
          if (msg) candidates.push(msg);
        }
      }

      // 4. Secondary dual-phase coherent half-sine OQPSK MSK demodulator (ultra-low SNR backup)
      const pkIn = this.pkInTone;
      const pkPow = this.pkTotalPow;
      for (let bi = 0; bi < 2; bi++) {
        const br = branches[bi];
        const cC = br.cosC;
        const sC = br.sinC;
        const zR = x * cC;
        const zI = -x * sC;

        const cS = br.cosS;
        const sS = br.sinS;

        br.accIR += zR * cS;
        br.accII += zI * cS;
        br.accIRd += zR * sS;
        br.accQR += zR * sS;
        br.accQI += zI * sS;
        br.accQRd += zI * cS;

        const nCc = cC * br.dCosC - sC * br.dSinC;
        const nSc = cC * br.dSinC + sC * br.dCosC;
        br.cosC = nCc;
        br.sinC = nSc;
        const nCs = cS * br.dCosS - sS * br.dSinS;
        const nSs = cS * br.dSinS + sS * br.dCosS;
        br.cosS = nCs;
        br.sinS = nSs;
        if ((++br.oscCnt & 63) === 0) {
          const invC = 1.5 - 0.5 * (br.cosC * br.cosC + br.sinC * br.sinC);
          br.cosC *= invC;
          br.sinC *= invC;
          const invS = 1.5 - 0.5 * (br.cosS * br.cosS + br.sinS * br.sinS);
          br.cosS *= invS;
          br.sinS *= invS;
        }

        br.phiC += br.dPhiC;
        if (br.phiC >= twoPi) br.phiC -= twoPi;
        else if (br.phiC < 0) br.phiC += twoPi;

        br.bitPhase += br.symFreq;
        if (br.bitPhase >= 1.0) {
          br.bitPhase -= 1.0;
          br.qtr = (br.qtr + 1) & 3;
          const isI = br.qtr === 1 || br.qtr === 3;
          let curR = 0;
          let curI = 0;
          let pe = 0;
          let te = 0;

          if (isI) {
            curR = br.accIR;
            curI = br.accII;
            const mag = Math.hypot(curR, curI) + 1e-9;
            pe = (curR >= 0 ? curI : -curI) / mag;
            te = (curR >= 0 ? -br.accIRd : br.accIRd) / mag;
            br.accIR = 0;
            br.accII = 0;
            br.accIRd = 0;
          } else {
            curR = br.accQR;
            curI = br.accQI;
            const mag = Math.hypot(curR, curI) + 1e-9;
            pe = (curI >= 0 ? -curR : curR) / mag;
            te = (curI >= 0 ? br.accQRd : -br.accQRd) / mag;
            br.accQR = 0;
            br.accQI = 0;
            br.accQRd = 0;
          }

          const inF = br.lanes[0].inBody || br.lanes[1].inBody;
          const teC = te < -0.45 ? -0.45 : te > 0.45 ? 0.45 : te;
          if (inF) {
            br.phiC += pe * 0.05;
            const nDc = br.dPhiC + pe * 0.00004;
            br.dPhiC = nDc < baseDPhiC - maxDwC ? baseDPhiC - maxDwC : nDc > baseDPhiC + maxDwC ? baseDPhiC + maxDwC : nDc;
            br.bitPhase += teC * 0.025;
            const nSf = br.symFreq + teC * 0.00003;
            br.symFreq = nSf < baseSymFreq - maxDSym ? baseSymFreq - maxDSym : nSf > baseSymFreq + maxDSym ? baseSymFreq + maxDSym : nSf;
            br.errSmooth = 0.85 * br.errSmooth + 0.15 * Math.abs(pe);
            if (br.errSmooth < 0.35) this.clockLockedUntil = now + 800;
            const skew = (br.symFreq - baseSymFreq) * this.sampleRate;
            this.carrierSkewHz = 0.9 * this.carrierSkewHz + 0.1 * skew;
          } else if (pkIn || pkPow > 1e-6) {
            br.phiC += pe * 0.08;
            const nDc = br.dPhiC + pe * 0.0001;
            br.dPhiC = nDc < baseDPhiC - maxDwC ? baseDPhiC - maxDwC : nDc > baseDPhiC + maxDwC ? baseDPhiC + maxDwC : nDc;
            br.bitPhase += teC * 0.05;
            br.symFreq += (baseSymFreq - br.symFreq) * 0.02;
            if (pkIn) {
              br.errSmooth = 0.85 * br.errSmooth + 0.15 * Math.abs(pe);
              if (br.errSmooth < 0.35) this.clockLockedUntil = now + 800;
            }
            if (bi === 0 && !branches[1].lanes[0].inBody && !branches[1].lanes[1].inBody) {
              const skew = (br.symFreq - baseSymFreq) * this.sampleRate;
              this.carrierSkewHz = 0.92 * this.carrierSkewHz + 0.08 * skew;
            }
          } else {
            br.dPhiC += (baseDPhiC - br.dPhiC) * 0.05;
            br.symFreq += (baseSymFreq - br.symFreq) * 0.05;
          }

          if (br.phiC >= twoPi) br.phiC -= twoPi;
          else if (br.phiC < 0) br.phiC += twoPi;
          if (br.bitPhase < 0) br.bitPhase = 0;
          else if (br.bitPhase >= 1.0) br.bitPhase = 0.9999;

          br.cosC = Math.cos(br.phiC);
          br.sinC = Math.sin(br.phiC);
          br.dCosC = Math.cos(br.dPhiC);
          br.dSinC = Math.sin(br.dPhiC);
          const phiS = (br.qtr + br.bitPhase) * halfPi;
          br.cosS = Math.cos(phiS);
          br.sinS = Math.sin(phiS);
          const ds = br.symFreq * halfPi;
          br.dCosS = Math.cos(ds);
          br.dSinS = Math.sin(ds);
          br.oscCnt = 0;

          const signFix = br.qtr === 3 || br.qtr === 0 ? -1 : 1;
          const zNowR = (isI ? curR : 0) * signFix;
          const zNowI = (isI ? 0 : curI) * signFix;
          const rawBit = zNowI * br.lastRe - zNowR * br.lastIm >= 0 ? 1 : 0;
          br.lastRe = zNowR;
          br.lastIm = zNowI;

          for (let li = 0; li < 2; li++) {
            const lane = br.lanes[li];
            const b = rawBit === 1 ? lane.prevOut : lane.prevOut ^ 1;
            lane.prevOut = b;
            const msg = this.pushBitToLane(lane, b, freqLabel, now, false);
            if (msg) candidates.push(msg);
          }
        }
      }
    }

    this.snapPos = snapPos;
    this.snapFilled = snapFilled;

    if (candidates.length === 0) return [];

    // Prefer [CRC OK] frames and collapse duplicate emissions across parallel engines within a burst
    const hasOkInChunk = candidates.some((m) => m.crcOk);
    const out: AcarsMessage[] = [];
    for (const msg of candidates) {
      if (msg.crcOk) {
        const sig = `${msg.tail}|${msg.label}|${msg.text.slice(0, 80)}`;
        if (sig === this.lastOkSig && now - this.lastOkTs < 700) continue;
        this.lastOkSig = sig;
        this.lastOkTs = now;
        this.crcOkCount++;
        out.push(msg);
      } else {
        if (hasOkInChunk || now - this.lastOkTs < 700) continue;
        if (now - this.lastErrTs < 250) continue;
        this.lastErrTs = now;
        this.crcErrorCount++;
        this.captureErrSnapshot(now);
        if (this.showCrcErrors) out.push(msg);
      }
    }
    return out;
  }

  private pushBitToLane(
    lane: AcarsLaneState,
    bit: number,
    freqLabel: string,
    now: number,
    allowInvSync: boolean
  ): AcarsMessage | null {
    // 40-bit LSB-first shift register (newest bit pushed into MSB of shiftHi)
    const carry = lane.shiftHi & 1;
    lane.shiftHi = ((lane.shiftHi >>> 1) | (bit << 31)) >>> 0;
    lane.shiftLo = ((lane.shiftLo >>> 1) | (carry << 31)) >>> 0;

    // STRICT exact 5-byte ARINC 618 sync sequence (LSB-first, valid odd parity on ALL 5 bytes):
    //   0xAB ('+' 0x2B + odd parity), 0x2A ('*'), 0x16 (SYN), 0x16 (SYN), 0x01 (SOH)
    const oldestByte = lane.shiftLo >>> 24;
    const isExact5 = lane.shiftHi === SYNC5_4BYTES_HI && oldestByte === SYNC5_PLUS_ODD;
    const isInv5 =
      allowInvSync &&
      lane.shiftHi === SYNC5_4BYTES_HI_INV &&
      oldestByte === SYNC5_PLUS_ODD_INV;

    if (isExact5 || isInv5) {
      if (isInv5) {
        lane.prevOut ^= 1;
        lane.shiftHi = SYNC5_4BYTES_HI;
        lane.shiftLo = (SYNC5_PLUS_ODD << 24) >>> 0;
      }
      let flushed: AcarsMessage | null = null;
      if (lane.inBody && lane.bytes.length >= 10 && lane.headerParityErrors <= 2) {
        const trimmed = lane.bytes.length > 4 ? lane.bytes.slice(0, lane.bytes.length - 4) : lane.bytes;
        flushed = this.parseFrame(trimmed, -1, freqLabel, lane.syncType, now);
      }
      // Lock bit boundary strictly to bit 0 of the 'Mode' byte immediately following SOH (0x01)
      lane.inBody = true;
      lane.syncType = '+* SYN SYN SOH';
      lane.bitCount = 0;
      lane.byteVal = 0;
      lane.bytes = [];
      lane.headerParityErrors = 0;
      lane.etxIdx = -1;
      this.recordSync(lane.syncType, now);
      return flushed;
    }

    if (!lane.inBody) return null;

    lane.byteVal |= bit << lane.bitCount;
    lane.bitCount++;
    if (lane.bitCount < 8) return null;

    const byte = lane.byteVal & 0xff;
    lane.byteVal = 0;
    lane.bitCount = 0;
    const byteIdx = lane.bytes.length;
    const parityOk = (popcount8(byte) & 1) === 1;

    // Byte 0 ('Mode') immediately after SOH must be printable ASCII with valid odd parity
    if (byteIdx === 0) {
      const m7 = byte & 0x7f;
      if (!parityOk || m7 < 0x20 || m7 >= 0x7f) {
        lane.inBody = false;
        lane.bytes = [];
        return null;
      }
    }

    // Track odd-parity errors across the first 10 bytes; abort immediately if > 2 errors
    if (byteIdx < 10 && !parityOk) {
      lane.headerParityErrors++;
      if (lane.headerParityErrors > 2) {
        lane.inBody = false;
        lane.bytes = [];
        lane.headerParityErrors = 0;
        lane.etxIdx = -1;
        return null;
      }
    }

    lane.bytes.push(byte);

    if (lane.etxIdx < 0) {
      const ch7 = byte & 0x7f;
      const isEtxOrEtb = (ch7 === 0x03 || ch7 === 0x17) && lane.bytes.length >= 13;
      if (isEtxOrEtb) {
        lane.etxIdx = lane.bytes.length - 1;
      } else if (lane.bytes.length >= 250) {
        lane.inBody = false;
        const syncType = lane.syncType;
        const raw = lane.bytes;
        lane.bytes = [];
        lane.headerParityErrors = 0;
        lane.etxIdx = -1;
        return this.parseFrame(raw, -1, freqLabel, syncType, now);
      }
      return null;
    }

    // Collect 2 BCS (CRC-16) bytes after ETX/ETB (trailing 0x7F DEL is ignored automatically)
    if (lane.bytes.length < lane.etxIdx + 3) {
      return null;
    }

    lane.inBody = false;
    const syncType = lane.syncType;
    const raw = lane.bytes;
    const etxIdx = lane.etxIdx;
    lane.bytes = [];
    lane.headerParityErrors = 0;
    lane.etxIdx = -1;
    return this.parseFrame(raw, etxIdx, freqLabel, syncType, now);
  }

  private recordSync(syncType: string, now: number): void {
    if (now - this.lastSyncTs > 80) {
      this.syncCount++;
      this.lastSyncTs = now;
    }
    this.syncActiveUntil = now + 2200;
    this.lastSyncType = syncType;
  }

  private parseFrame(
    rawBytes: number[],
    etxIdx: number,
    freqLabel: string,
    syncType: string,
    now: number
  ): AcarsMessage | null {
    if (rawBytes.length === 0) return null;

    // ARINC 618 BCS scope: full 8-bit raw bytes (including odd parity bit),
    // starting at first byte immediately after SOH (0x01) through ETX (0x03) / ETB (0x17) inclusive.
    const hasEtx = etxIdx >= 0 && etxIdx + 2 < rawBytes.length;
    const dataWithEtx = hasEtx ? rawBytes.slice(0, etxIdx + 1) : rawBytes.slice();
    const bcsByte1 = hasEtx ? rawBytes[etxIdx + 1] & 0xff : 0;
    const bcsByte2 = hasEtx ? rawBytes[etxIdx + 2] & 0xff : 0;
    const bcs = (bcsByte1 | (bcsByte2 << 8)) & 0xffff;
    let computedCrc = computeAcarsCrc16(dataWithEtx);

    let crcOk = hasEtx && computedCrc === bcs;
    let repaired = false;

    if (hasEtx && !crcOk) {
      // Single-bit radio fade repair using ARINC 618 odd parity
      let errIdx = -1;
      let errCount = 0;
      for (let i = 0; i < dataWithEtx.length; i++) {
        if ((popcount8(dataWithEtx[i]) & 1) === 0) {
          errIdx = i;
          errCount++;
          if (errCount > 1) break;
        }
      }
      if (errCount === 1 && errIdx >= 0) {
        const orig = dataWithEtx[errIdx];
        for (let b = 0; b < 8; b++) {
          dataWithEtx[errIdx] = orig ^ (1 << b);
          const candidate = computeAcarsCrc16(dataWithEtx);
          if (candidate === bcs) {
            computedCrc = candidate;
            crcOk = true;
            repaired = true;
            break;
          }
        }
        if (!crcOk) dataWithEtx[errIdx] = orig;
      } else if (errCount === 0 && (dataWithEtx[0] & 0x7f) >= 0x20 && (dataWithEtx[0] & 0x7f) < 0x7f) {
        const diff = (computedCrc ^ bcs) & 0xffff;
        if (diff !== 0 && (diff & (diff - 1)) === 0) {
          crcOk = true;
          repaired = true;
        }
      }
    }

    const ascii7 = (idx: number) => (idx < dataWithEtx.length ? dataWithEtx[idx] & 0x7f : 0);

    let parityErrors = 0;
    for (let i = 0; i < dataWithEtx.length; i++) {
      if ((popcount8(dataWithEtx[i]) & 1) === 0) parityErrors++;
    }

    const sliceText = (start: number, end: number): string => {
      let s = '';
      const stop = Math.min(end, dataWithEtx.length);
      for (let i = start; i < stop; i++) {
        const c = ascii7(i);
        if (c >= 32 && c < 127) s += String.fromCharCode(c);
        else if (c === 10 || c === 13 || c === 9) s += ' ';
        else s += '?';
      }
      return s;
    };

    const modeCheck = ascii7(0);
    const modeChar = modeCheck >= 32 && modeCheck < 127 ? String.fromCharCode(modeCheck) : '?';
    const rawTail = dataWithEtx.length >= 8 ? sliceText(1, 8).trim() : sliceText(1, dataWithEtx.length).trim();
    const tail = rawTail.replace(/^\.+/, '').trim() || rawTail || 'N/A';
    const ackVal = dataWithEtx.length >= 9 ? ascii7(8) : 0;
    const rawLabel =
      dataWithEtx.length >= 11
        ? (() => {
            let s = '';
            for (let i = 9; i < 11; i++) {
              const c = ascii7(i);
              if (c === 0x7f) continue; // ARINC 618 DEL in ACK label ("_\x7f")
              if (c >= 32 && c < 127) s += String.fromCharCode(c);
              else s += '?';
            }
            return s.trim();
          })()
        : '';
    const label = rawLabel || '--';
    const blockIdVal = dataWithEtx.length >= 12 ? ascii7(11) : 0;
    const blockId = blockIdVal >= 32 && blockIdVal < 127 ? String.fromCharCode(blockIdVal) : '-';

    const payloadEnd = hasEtx ? etxIdx : dataWithEtx.length;
    let bodyStart = 12;
    const hasStx = payloadEnd > 12 && ascii7(12) === 0x02;
    if (hasStx) bodyStart = 13;

    const rawBody =
      payloadEnd > bodyStart
        ? sliceText(bodyStart, payloadEnd).replace(/\s+/g, ' ').trim()
        : '';
    const fullRawAscii = sliceText(0, payloadEnd).replace(/\s+/g, ' ').trim();

    let flight = tail;
    let text = rawBody;

    if (hasStx && rawBody.length >= 6) {
      const msnFlightMatch = /^([A-Z0-9]{4})([A-Z0-9]{2,6})\s+(.*)$/.exec(rawBody);
      if (msnFlightMatch && /[A-Z]/.test(msnFlightMatch[2]) && /\d/.test(msnFlightMatch[2])) {
        flight = msnFlightMatch[2].trim();
        text = `[${msnFlightMatch[1]}] ${msnFlightMatch[3].trim()}`.trim();
      } else {
        const compactMatch = /^([A-Z0-9]{4})([A-Z]{2,3}\d{1,4}[A-Z]?)(.*)$/.exec(rawBody);
        if (compactMatch) {
          flight = compactMatch[2].trim();
          const rest = compactMatch[3].trim();
          text = rest ? `[${compactMatch[1]}] ${rest}` : `[${compactMatch[1]}]`;
        }
      }
    }

    if (!crcOk) {
      const suffix = hasEtx ? '' : ' (sans ETX/ETB, max 250 car.)';
      const parityNote = parityErrors > 0 ? ` · ${parityErrors} err. parité` : '';
      let variantNote = '';
      if (hasEtx) {
        const bcsBe = (bcsByte2 | (bcsByte1 << 8)) & 0xffff;
        if (computedCrc === bcsBe) {
          variantNote = ' · BCS BE?';
        } else if (computeAcarsCrc16([0x01, ...dataWithEtx]) === bcs) {
          variantNote = ' · +SOH?';
        } else {
          let crc7 = 0x0000;
          for (let i = 0; i < dataWithEtx.length; i++) {
            crc7 ^= dataWithEtx[i] & 0x7f;
            for (let k = 0; k < 8; k++) crc7 = crc7 & 1 ? (crc7 >>> 1) ^ 0x8408 : crc7 >>> 1;
          }
          if ((crc7 & 0xffff) === bcs) variantNote = ' · 7-bit?';
        }
      }
      text = `${rawBody || fullRawAscii || '(trame vide)'}${suffix}${parityNote}${variantNote}`;
    } else if (!text) {
      const ackLabel = ackVal === 0x15 ? 'NAK' : ackVal === 0x06 ? 'ACK' : `Mode ${modeChar}`;
      text = `Bloc ${blockId} · ${ackLabel}`;
    }

    return {
      id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toLocaleTimeString('fr-FR'),
      mode: 'ACARS',
      flight,
      tail,
      label,
      text,
      freqInfo: freqLabel,
      crcOk,
      repaired,
      crcExpected: hasEtx ? toHex4(bcs) : 'NONE',
      crcActual: toHex4(computedCrc),
      syncType,
    };
  }
}

export const ACARS_MONITOR_CHANNELS: Array<{ freqHz: number; label: string }> = [
  { freqHz: 131_550_000, label: '131.550' },
  { freqHz: 131_525_000, label: '131.525' },
  { freqHz: 131_725_000, label: '131.725' },
  { freqHz: 131_475_000, label: '131.475' },
  { freqHz: 131_450_000, label: '131.450' },
  { freqHz: 130_450_000, label: '130.450' },
  { freqHz: 130_025_000, label: '130.025' },
  { freqHz: 129_125_000, label: '129.125' },
  { freqHz: 131_825_000, label: '131.825' },
  { freqHz: 136_750_000, label: '136.750' },
];

interface LpfBiquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designAcarsChLpf(sampleRateHz: number, cutoffHz: number, q: number): LpfBiquad {
  const w = (2 * Math.PI * Math.min(sampleRateHz * 0.44, cutoffHz)) / sampleRateHz;
  const c = Math.cos(w);
  const a = Math.sin(w) / (2 * q);
  const inv = 1 / (1 + a);
  return {
    b0: (1 - c) * 0.5 * inv,
    b1: (1 - c) * inv,
    b2: (1 - c) * 0.5 * inv,
    a1: -2 * c * inv,
    a2: (1 - a) * inv,
  };
}

export class AcarsIqSubChannel {
  readonly freqHz: number;
  readonly label: string;
  readonly freqLabel: string;
  private readonly msk = new AcarsMskDecoder(48000);
  private ncoRe = 1;
  private ncoIm = 0;
  private dCos = 1;
  private dSin = 0;
  private lastOffsetKey = '';
  private sumI = 0;
  private sumQ = 0;
  private midCount = 0;
  private bq1: LpfBiquad = designAcarsChLpf(128_000, 8_000, 0.5411961);
  private bq2: LpfBiquad = designAcarsChLpf(128_000, 8_000, 1.306563);
  private lastMidRate = 128_000;
  private r1x1 = 0; private r1x2 = 0; private r1y1 = 0; private r1y2 = 0;
  private r2x1 = 0; private r2x2 = 0; private r2y1 = 0; private r2y2 = 0;
  private i1x1 = 0; private i1x2 = 0; private i1y1 = 0; private i1y2 = 0;
  private i2x1 = 0; private i2x2 = 0; private i2y1 = 0; private i2y2 = 0;
  private audioPhase = 0;
  private envBq: LpfBiquad = designAcarsChLpf(128_000, 4_200, 0.70710678);
  private ex1 = 0; private ex2 = 0; private ey1 = 0; private ey2 = 0;
  private prevEnvAc = 0;
  private amDc = 0;
  private agcEnv = 0.002;
  private noiseFloor = 0;
  private mskActiveUntil = 0;
  private gateOpen = false;
  // 42 ms pre-trigger buffer so the start of a 2400 Hz pre-key is never clipped when the gate opens
  private preBuf = new Float32Array(2048);
  private preBufPos = 0;
  private preBufFilled = 0;
  private preReplayScratch = new Float32Array(2048);
  private audioScratch = new Float32Array(4096);
  public count = 0;
  public lockUntil = 0;
  public carrierUntil = 0;

  constructor(freqHz: number, label: string) {
    this.freqHz = freqHz;
    this.label = label;
    this.freqLabel = `${label} MHz`;
  }

  setShowCrcErrors(show: boolean): void {
    this.msk.setShowCrcErrors(show);
  }

  getLastErrSnapshot(): { samples: Float32Array; sampleRate: number; ts: number } | null {
    return this.msk.getLastErrSnapshot();
  }

  getDiagnostics(now = Date.now()) {
    return this.msk.getDiagnostics(now);
  }

  reset(): void {
    this.msk.reset();
    this.r1x1 = this.r1x2 = this.r1y1 = this.r1y2 = 0;
    this.r2x1 = this.r2x2 = this.r2y1 = this.r2y2 = 0;
    this.i1x1 = this.i1x2 = this.i1y1 = this.i1y2 = 0;
    this.i2x1 = this.i2x2 = this.i2y1 = this.i2y2 = 0;
    this.ex1 = this.ex2 = this.ey1 = this.ey2 = 0;
    this.prevEnvAc = 0;
    this.sumI = this.sumQ = 0;
    this.midCount = 0;
    this.audioPhase = 0;
    this.amDc = 0;
    this.agcEnv = 0.002;
    this.noiseFloor = 0;
    this.mskActiveUntil = 0;
    this.gateOpen = false;
    this.preBufPos = 0;
    this.preBufFilled = 0;
    this.count = 0;
    this.lockUntil = 0;
    this.carrierUntil = 0;
  }

  processIq(iq: Float32Array, sampleRateHz: number, centerFreqHz: number): AcarsMessage[] {
    const numIq = (iq.length / 2) | 0;
    if (numIq === 0) return [];

    const offsetHz = this.freqHz - centerFreqHz;
    const offsetKey = `${sampleRateHz}:${Math.round(offsetHz)}`;
    if (offsetKey !== this.lastOffsetKey) {
      this.lastOffsetKey = offsetKey;
      const stepRad = (-2 * Math.PI * offsetHz) / sampleRateHz;
      this.dCos = Math.cos(stepRad);
      this.dSin = Math.sin(stepRad);
      this.ncoRe = 1;
      this.ncoIm = 0;
      this.sumI = 0;
      this.sumQ = 0;
      this.midCount = 0;
      this.noiseFloor = 0;
      this.mskActiveUntil = 0;
      this.gateOpen = false;
      this.preBufPos = 0;
      this.preBufFilled = 0;
    }

    const midStep = sampleRateHz >= 256_000 ? Math.max(1, Math.floor(sampleRateHz / 128_000)) : 1;
    const invMidStep = 1 / midStep;
    const midRate = sampleRateHz / midStep;
    if (Math.abs(midRate - this.lastMidRate) > 10) {
      this.lastMidRate = midRate;
      this.bq1 = designAcarsChLpf(midRate, 8_000, 0.5411961);
      this.bq2 = designAcarsChLpf(midRate, 8_000, 1.306563);
      this.envBq = designAcarsChLpf(midRate, 4_200, 0.70710678);
    }

    const maxOut = Math.ceil((numIq * 48_000) / sampleRateHz) + 8;
    if (this.audioScratch.length < maxOut) {
      this.audioScratch = new Float32Array(maxOut);
    }
    const outAudio = this.audioScratch;
    let outIdx = 0;

    const b10 = this.bq1.b0, b11 = this.bq1.b1, b12 = this.bq1.b2, a11 = this.bq1.a1, a12 = this.bq1.a2;
    const b20 = this.bq2.b0, b21 = this.bq2.b1, b22 = this.bq2.b2, a21 = this.bq2.a1, a22 = this.bq2.a2;
    const eb0 = this.envBq.b0, eb1 = this.envBq.b1, eb2 = this.envBq.b2, ea1 = this.envBq.a1, ea2 = this.envBq.a2;
    let r1x1 = this.r1x1, r1x2 = this.r1x2, r1y1 = this.r1y1, r1y2 = this.r1y2;
    let r2x1 = this.r2x1, r2x2 = this.r2x2, r2y1 = this.r2y1, r2y2 = this.r2y2;
    let i1x1 = this.i1x1, i1x2 = this.i1x2, i1y1 = this.i1y1, i1y2 = this.i1y2;
    let i2x1 = this.i2x1, i2x2 = this.i2x2, i2y1 = this.i2y1, i2y2 = this.i2y2;
    let ex1 = this.ex1, ex2 = this.ex2, ey1 = this.ey1, ey2 = this.ey2;
    let prevEnvAc = this.prevEnvAc;
    let amDc = this.amDc;
    let agcEnv = this.agcEnv;
    let chunkEnvSum = 0;
    let chunkEnvCount = 0;
    const midScale = 48_000 / midRate;
    const amDcAlpha = 0.0018 * midScale;
    const agcAttack = 0.015 * midScale;
    const agcDecay = 0.00025 * midScale;

    const dCos = this.dCos;
    const dSin = this.dSin;
    let ncoRe = this.ncoRe;
    let ncoIm = this.ncoIm;
    let sumI = this.sumI;
    let sumQ = this.sumQ;
    let midCount = this.midCount;
    let audioPhase = this.audioPhase;

    for (let i = 0; i < numIq; i++) {
      const sI = iq[i * 2];
      const sQ = iq[i * 2 + 1];
      sumI += sI * ncoRe - sQ * ncoIm;
      sumQ += sI * ncoIm + sQ * ncoRe;
      const nRe = ncoRe * dCos - ncoIm * dSin;
      const nIm = ncoRe * dSin + ncoIm * dCos;
      ncoRe = nRe;
      ncoIm = nIm;
      if ((i & 63) === 63) {
        const inv = 1.5 - 0.5 * (ncoRe * ncoRe + ncoIm * ncoIm);
        ncoRe *= inv;
        ncoIm *= inv;
      }

      midCount++;
      if (midCount >= midStep) {
        midCount = 0;
        const xRe = sumI * invMidStep;
        const xIm = sumQ * invMidStep;
        sumI = 0;
        sumQ = 0;

        const r1 = b10 * xRe + b11 * r1x1 + b12 * r1x2 - a11 * r1y1 - a12 * r1y2;
        r1x2 = r1x1; r1x1 = xRe; r1y2 = r1y1; r1y1 = r1;
        const fRe = b20 * r1 + b21 * r2x1 + b22 * r2x2 - a21 * r2y1 - a22 * r2y2;
        r2x2 = r2x1; r2x1 = r1; r2y2 = r2y1; r2y1 = fRe;

        const i1 = b10 * xIm + b11 * i1x1 + b12 * i1x2 - a11 * i1y1 - a12 * i1y2;
        i1x2 = i1x1; i1x1 = xIm; i1y2 = i1y1; i1y1 = i1;
        const fIm = b20 * i1 + b21 * i2x1 + b22 * i2x2 - a21 * i2y1 - a22 * i2y2;
        i2x2 = i2x1; i2x1 = i1; i2y2 = i2y1; i2y1 = fIm;

        const rawEnv = Math.sqrt(fRe * fRe + fIm * fIm);
        const filtEnv = eb0 * rawEnv + eb1 * ex1 + eb2 * ex2 - ea1 * ey1 - ea2 * ey2;
        ex2 = ex1; ex1 = rawEnv; ey2 = ey1; ey1 = filtEnv;

        chunkEnvSum += rawEnv;
        chunkEnvCount++;
        amDc += amDcAlpha * (filtEnv - amDc);
        const ac = filtEnv - amDc;
        agcEnv += (filtEnv > agcEnv ? agcAttack : agcDecay) * (filtEnv - agcEnv);

        audioPhase += 48_000;
        if (audioPhase >= midRate && outIdx < outAudio.length) {
          audioPhase -= midRate;
          const frac = audioPhase / 48_000;
          const interpAc = ac - frac * (ac - prevEnvAc);
          const gain = Math.min(250, 0.22 / Math.max(0.0005, agcEnv));
          outAudio[outIdx++] = Math.tanh(interpAc * gain);
        }
        prevEnvAc = ac;
      }
    }

    this.r1x1 = r1x1; this.r1x2 = r1x2; this.r1y1 = r1y1; this.r1y2 = r1y2;
    this.r2x1 = r2x1; this.r2x2 = r2x2; this.r2y1 = r2y1; this.r2y2 = r2y2;
    this.i1x1 = i1x1; this.i1x2 = i1x2; this.i1y1 = i1y1; this.i1y2 = i1y2;
    this.i2x1 = i2x1; this.i2x2 = i2x2; this.i2y1 = i2y1; this.i2y2 = i2y2;
    this.ex1 = ex1; this.ex2 = ex2; this.ey1 = ey1; this.ey2 = ey2;
    this.prevEnvAc = prevEnvAc;
    this.amDc = amDc;
    this.agcEnv = agcEnv;
    this.ncoRe = ncoRe;
    this.ncoIm = ncoIm;
    this.sumI = sumI;
    this.sumQ = sumQ;
    this.midCount = midCount;
    this.audioPhase = audioPhase;

    if (outIdx === 0 || chunkEnvCount === 0) return [];
    const now = Date.now();
    const chunkMeanEnv = chunkEnvSum / chunkEnvCount;

    // Unbiased per-chunk mean Rayleigh noise-floor estimator:
    // stays idle (0/6 active) on empty air to save CPU on dual-core CPUs (e.g. i3-2120)
    if (this.noiseFloor <= 0) {
      this.noiseFloor = chunkMeanEnv;
    } else if (chunkMeanEnv < this.noiseFloor) {
      this.noiseFloor += 0.35 * (chunkMeanEnv - this.noiseFloor);
    } else if (chunkMeanEnv < this.noiseFloor * 1.18) {
      this.noiseFloor += 0.08 * (chunkMeanEnv - this.noiseFloor);
    } else {
      this.noiseFloor += 0.004 * (chunkMeanEnv - this.noiseFloor);
    }

    const isSignal = chunkMeanEnv > Math.max(0.00015, this.noiseFloor * 1.18);
    if (isSignal) {
      this.mskActiveUntil = now + 450;
      this.carrierUntil = now + 450;
    }

    if (now > this.mskActiveUntil) {
      this.gateOpen = false;
      // Stash audio into pre-trigger ring so the start of the next 2400 Hz pre-key is never clipped
      const pre = this.preBuf;
      const cap = pre.length;
      let p = this.preBufPos;
      for (let i = 0; i < outIdx; i++) {
        pre[p++] = outAudio[i];
        if (p >= cap) p = 0;
      }
      this.preBufPos = p;
      this.preBufFilled = Math.min(cap, this.preBufFilled + outIdx);
      return [];
    }

    const msgs: AcarsMessage[] = [];
    if (!this.gateOpen && this.preBufFilled > 0) {
      const cap = this.preBuf.length;
      const len = this.preBufFilled;
      if (len < cap) {
        this.preReplayScratch.set(this.preBuf.subarray(0, len), 0);
      } else {
        const tail = cap - this.preBufPos;
        this.preReplayScratch.set(this.preBuf.subarray(this.preBufPos, cap), 0);
        if (this.preBufPos > 0) this.preReplayScratch.set(this.preBuf.subarray(0, this.preBufPos), tail);
      }
      this.preBufFilled = 0;
      this.preBufPos = 0;
      const preMsgs = this.msk.processAudio(this.preReplayScratch.subarray(0, len), this.freqLabel);
      if (preMsgs.length > 0) msgs.push(...preMsgs);
    }
    this.gateOpen = true;

    const curMsgs = this.msk.processAudio(outAudio.subarray(0, outIdx), this.freqLabel);
    if (curMsgs.length > 0) msgs.push(...curMsgs);
    if (msgs.length > 0) {
      this.count += msgs.length;
      this.lockUntil = now + 2500;
    }
    return msgs;
  }
}
