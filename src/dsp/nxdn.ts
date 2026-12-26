import { DigitalVoiceFrame, NxdnDiagTelemetry } from '../types/sdr';

// ---------------------------------------------------------------------------
// NXDN48 (6.25 kHz, 2400 sym/s, 4-FSK, TS 1-A Common Air Interface) Decoder
// ---------------------------------------------------------------------------

/** Exact 10-symbol NXDN Frame Sync Word (0xCDF59): [-3, +1, -3, +3, -3, -3, +3, +3, -1, +3] */
export const NXDN_FSW_SYMBOLS = new Float32Array([-3, 1, -3, 3, -3, -3, 3, 3, -1, 3]);
const FSW_VAR = 7.4; // mean of squares of NXDN_FSW_SYMBOLS (mean = 0.0 exactly)

const SAMPLE_RATE = 48000;
const SYMBOL_RATE = 2400;
const SPS = SAMPLE_RATE / SYMBOL_RATE; // 20 samples/symbol
const FRAME_SYMBOLS = 192; // 384 bits = 80 ms @ 2400 sym/s
const FRAME_SAMPLES = FRAME_SYMBOLS * SPS; // 3840 samples

// K=5 rate-1/2 convolutional generator polynomials (NXDN TS 1-A):
// G1(D) = 1 + D^3 + D^4 -> 0b10011 (0x13)
// G2(D) = 1 + D + D^2 + D^4 -> 0b11101 (0x1D)
const G1_MASK = 0x13;
const G2_MASK = 0x1d;
const NUM_STATES = 16; // 2^(K-1)

// Precompute Viterbi branch outputs [state * 2 + inputBit] -> (g1 << 1) | g2
const CONV_OUT = new Uint8Array(NUM_STATES * 2);
for (let s = 0; s < NUM_STATES; s++) {
  for (let b = 0; b <= 1; b++) {
    const reg = (b << 4) | s; // MSB = newest bit b, LSB = D^4
    let g1 = 0;
    let g2 = 0;
    for (let k = 0; k < 5; k++) {
      const bit = (reg >> (4 - k)) & 1;
      if ((G1_MASK >> (4 - k)) & 1) g1 ^= bit;
      if ((G2_MASK >> (4 - k)) & 1) g2 ^= bit;
    }
    CONV_OUT[s * 2 + b] = (g1 << 1) | g2;
  }
}

/**
 * Generates NXDN 9-bit PN scrambler sequence (x^9 + x^5 + 1, seed 0x0E4).
 * Standard TS 1-A starts scrambling immediately after LICH (bit 36..383).
 */
export function buildNxdnPnSequence(length = 384): Uint8Array {
  const out = new Uint8Array(length);
  let reg = 0x0e4;
  for (let i = 0; i < length; i++) {
    const bit = ((reg >> 8) ^ (reg >> 4)) & 1;
    out[i] = bit;
    reg = ((reg << 1) | bit) & 0x1ff;
  }
  return out;
}

const NXDN_PN = buildNxdnPnSequence(384);

/**
 * Designs a unit-DC-gain Root Raised Cosine matched filter for NXDN48 (alpha = 0.2).
 */
function designRrcFilter(numTaps: number, sps: number, alpha: number): Float32Array {
  const taps = new Float32Array(numTaps);
  const mid = (numTaps - 1) / 2;
  let sum = 0;
  for (let n = 0; n < numTaps; n++) {
    const t = (n - mid) / sps;
    let v: number;
    if (Math.abs(t) < 1e-8) {
      v = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(t) - 1 / (4 * alpha)) < 1e-6) {
      const a = (1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha));
      const b = (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha));
      v = (alpha / Math.SQRT2) * (a + b);
    } else {
      const num = Math.sin(Math.PI * t * (1 - alpha)) + 4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
      const den = Math.PI * t * (1 - (4 * alpha * t) * (4 * alpha * t));
      v = num / den;
    }
    taps[n] = v;
    sum += v;
  }
  const inv = sum !== 0 ? 1 / sum : 1;
  for (let n = 0; n < numTaps; n++) taps[n] *= inv;
  return taps;
}

/**
 * Computes NXDN CRC-6 (G(x) = x^6 + x^5 + x^2 + x + 1, mask 0x27, init 0x3F).
 */
export function nxdnCrc6(bits: Uint8Array, len: number): number {
  let crc = 0x3f;
  for (let i = 0; i < len; i++) {
    const inv = (bits[i] ^ ((crc >> 5) & 1)) & 1;
    crc = (crc << 1) & 0x3f;
    if (inv) crc ^= 0x27;
  }
  return crc;
}

/**
 * Computes NXDN CRC-12 (G(x) = x^12 + x^11 + x^3 + x^2 + x + 1, mask 0x80F, init 0xFFF).
 */
export function nxdnCrc12(bits: Uint8Array, len: number): number {
  let crc = 0xfff;
  for (let i = 0; i < len; i++) {
    const inv = (bits[i] ^ ((crc >> 11) & 1)) & 1;
    crc = (crc << 1) & 0xfff;
    if (inv) crc ^= 0x80f;
  }
  return crc;
}

/**
 * Convolutional encoder helper (exported for round-trip verification tests).
 */
export function nxdnConvEncode(inBits: Uint8Array): Uint8Array {
  const out = new Uint8Array(inBits.length * 2);
  let state = 0;
  for (let i = 0; i < inBits.length; i++) {
    const b = inBits[i] & 1;
    const pair = CONV_OUT[state * 2 + b];
    out[i * 2] = (pair >> 1) & 1;
    out[i * 2 + 1] = pair & 1;
    state = ((b << 3) | (state >> 1)) & 0x0f;
  }
  return out;
}

/**
 * 16-state Viterbi decoder supporting erasures (-1 for punctured bits).
 * Returns decoded bits (length = pairCount) and normalized Hamming error metric.
 */
function viterbiDecode(coded: Int8Array): { bits: Uint8Array; metric: number } {
  const steps = Math.floor(coded.length / 2);
  const INF = 1e6;
  let prev = new Int32Array(NUM_STATES);
  let next = new Int32Array(NUM_STATES);
  prev.fill(INF);
  prev[0] = 0;

  const traceState = new Uint8Array(steps * NUM_STATES);
  const traceBit = new Uint8Array(steps * NUM_STATES);

  for (let t = 0; t < steps; t++) {
    const r0 = coded[t * 2];
    const r1 = coded[t * 2 + 1];
    next.fill(INF);
    const row = t * NUM_STATES;

    for (let s = 0; s < NUM_STATES; s++) {
      const base = prev[s];
      if (base >= INF) continue;
      for (let b = 0; b <= 1; b++) {
        const pair = CONV_OUT[s * 2 + b];
        const e0 = (pair >> 1) & 1;
        const e1 = pair & 1;
        let dist = 0;
        if (r0 !== -1 && r0 !== e0) dist++;
        if (r1 !== -1 && r1 !== e1) dist++;
        const ns = ((b << 3) | (s >> 1)) & 0x0f;
        const cand = base + dist;
        if (cand < next[ns]) {
          next[ns] = cand;
          traceState[row + ns] = s;
          traceBit[row + ns] = b;
        }
      }
    }
    const tmp = prev;
    prev = next;
    next = tmp;
  }

  // Zero-terminated tail favors state 0, fallback to best state if needed
  let bestState = 0;
  let bestMetric = prev[0];
  for (let s = 1; s < NUM_STATES; s++) {
    if (prev[s] < bestMetric) {
      bestMetric = prev[s];
      bestState = s;
    }
  }

  const bits = new Uint8Array(steps);
  let st = bestState;
  for (let t = steps - 1; t >= 0; t--) {
    const row = t * NUM_STATES + st;
    bits[t] = traceBit[row];
    st = traceState[row];
  }
  return { bits, metric: bestMetric };
}

// SACCH: 60 wire bits -> deinterleave (12 cols x 5 rows) -> depuncture 60 -> 72 (drop G2 every 3rd pair)
function decodeSacch(wire60: Uint8Array): { ok: boolean; bits: Uint8Array; metric: number } {
  const deint = new Uint8Array(60);
  // Writer fills 12x5 row-major or col-major; inverse of 5-row x 12-col interleave
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 12; c++) {
      deint[c * 5 + r] = wire60[r * 12 + c];
    }
  }

  // Depuncture 60 -> 72 (rate 1/2 -> 10/12: drop 2nd bit of pairs 2, 5, 8, ...)
  const dep = new Int8Array(72);
  let src = 0;
  for (let p = 0; p < 36; p++) {
    dep[p * 2] = src < 60 ? deint[src++] : -1;
    if (p % 3 === 2) {
      dep[p * 2 + 1] = -1;
    } else {
      dep[p * 2 + 1] = src < 60 ? deint[src++] : -1;
    }
  }

  const { bits, metric } = viterbiDecode(dep);
  const rxCrc =
    (bits[26] << 5) | (bits[27] << 4) | (bits[28] << 3) | (bits[29] << 2) | (bits[30] << 1) | bits[31];
  const calcCrc = nxdnCrc6(bits, 26);
  return { ok: rxCrc === calcCrc, bits, metric };
}

// FACCH1: 144 wire bits -> deinterleave (16 rows x 9 cols) -> depuncture 144 -> 192 (drop G2 every 2nd pair)
function decodeFacch1(wire144: Uint8Array): { ok: boolean; bits: Uint8Array; metric: number } {
  const deint = new Uint8Array(144);
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 9; c++) {
      deint[c * 16 + r] = wire144[r * 9 + c];
    }
  }

  // Depuncture 144 -> 192 (rate 1/2 -> 3/4: keep G1 always, drop G2 on odd pairs)
  const dep = new Int8Array(192);
  let src = 0;
  for (let p = 0; p < 96; p++) {
    dep[p * 2] = src < 144 ? deint[src++] : -1;
    if ((p & 1) === 1) {
      dep[p * 2 + 1] = -1;
    } else {
      dep[p * 2 + 1] = src < 144 ? deint[src++] : -1;
    }
  }

  const { bits, metric } = viterbiDecode(dep);
  let rxCrc = 0;
  for (let i = 0; i < 12; i++) rxCrc = (rxCrc << 1) | bits[80 + i];
  const calcCrc = nxdnCrc12(bits, 80);
  return { ok: rxCrc === calcCrc, bits, metric };
}

// Encode helpers exported for deterministic Node round-trip unit testing
export function nxdnEncodeSacch(data26: Uint8Array): Uint8Array {
  const payload = new Uint8Array(36);
  payload.set(data26.subarray(0, 26), 0);
  const crc = nxdnCrc6(payload, 26);
  for (let i = 0; i < 6; i++) payload[26 + i] = (crc >> (5 - i)) & 1;
  // 4 tail zero bits at [32..35]
  const coded = nxdnConvEncode(payload); // 72 bits
  const punc = new Uint8Array(60);
  let dst = 0;
  for (let p = 0; p < 36; p++) {
    punc[dst++] = coded[p * 2];
    if (p % 3 !== 2) punc[dst++] = coded[p * 2 + 1];
  }
  const inter = new Uint8Array(60);
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 12; c++) {
      inter[r * 12 + c] = punc[c * 5 + r];
    }
  }
  return inter;
}

export function nxdnEncodeFacch1(data80: Uint8Array): Uint8Array {
  const payload = new Uint8Array(96);
  payload.set(data80.subarray(0, 80), 0);
  const crc = nxdnCrc12(payload, 80);
  for (let i = 0; i < 12; i++) payload[80 + i] = (crc >> (11 - i)) & 1;
  // 4 tail zero bits at [92..95]
  const coded = nxdnConvEncode(payload); // 192 bits
  const punc = new Uint8Array(144);
  let dst = 0;
  for (let p = 0; p < 96; p++) {
    punc[dst++] = coded[p * 2];
    if ((p & 1) === 0) punc[dst++] = coded[p * 2 + 1];
  }
  const inter = new Uint8Array(144);
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 9; c++) {
      inter[r * 9 + c] = punc[c * 16 + r];
    }
  }
  return inter;
}

function bitsToInt(bits: Uint8Array, start: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | (bits[start + i] & 1);
  return v >>> 0;
}

function popcount8(v: number): number {
  let c = 0;
  let x = v & 0xff;
  while (x) {
    c += x & 1;
    x >>= 1;
  }
  return c;
}

const RFCT_NAMES = ['RCCH (Contrôle)', 'RTCH (Trafic)', 'RDCH (Direct)', 'Réservé'];
const FCT_NAMES = ['CAC', 'FACCH1/SACCH', 'Voix/SACCH', 'Données/SACCH'];
const CIPHER_NAMES = ['Clair', 'Scrambler 15-bit', 'DES', 'AES'];

const MSG_TYPE_NAMES: Record<number, string> = {
  0x01: 'VCALL',
  0x03: 'VCALL_IV',
  0x04: 'DCALL_HEADER',
  0x08: 'TX_REL',
  0x09: 'TX_REL_EX',
  0x10: 'IDLE',
  0x11: 'DISC',
  0x17: 'SITE_INFO',
  0x18: 'SRV_INFO',
  0x19: 'CCH_INFO',
  0x1a: 'ADJ_SITE_INFO',
  0x32: 'STAT_REQ',
  0x38: 'SDCALL_REQ_HEADER',
  0x39: 'SDCALL_REQ_DATA',
  0x3f: 'ACK',
};

interface ParsedLayer3 {
  msgName: string;
  sourceId: string;
  talkgroup: string;
  cipherLabel: string;
  encrypted: boolean;
  summary: string;
}

function parseLayer3(bits: Uint8Array): ParsedLayer3 {
  const msgType = bitsToInt(bits, 2, 6);
  const msgName = MSG_TYPE_NAMES[msgType] ?? `L3 0x${msgType.toString(16).toUpperCase().padStart(2, '0')}`;

  if (msgType === 0x01 && bits.length >= 64) {
    // VCALL (Voice Call Header)
    const callType = bitsToInt(bits, 16, 3);
    const srcId = bitsToInt(bits, 24, 16);
    const dstId = bitsToInt(bits, 40, 16);
    const cipherType = bitsToInt(bits, 56, 2);
    const keyId = bitsToInt(bits, 58, 6);
    const isGroup = callType === 1 || callType === 0;
    const cipherBase = CIPHER_NAMES[cipherType] ?? 'Inconnu';
    const cipherLabel = cipherType > 0 ? `${cipherBase} (Key ${keyId})` : 'Clair';
    return {
      msgName: isGroup ? 'VCALL Groupe' : 'VCALL Privé',
      sourceId: `UID ${srcId}`,
      talkgroup: isGroup ? `GID ${dstId}` : `UID ${dstId} (privé)`,
      cipherLabel,
      encrypted: cipherType > 0,
      summary: `${isGroup ? 'Appel groupe' : 'Appel privé'} · ${cipherLabel}`,
    };
  }

  if ((msgType === 0x08 || msgType === 0x11) && bits.length >= 56) {
    const srcId = bitsToInt(bits, 24, 16);
    const dstId = bitsToInt(bits, 40, 16);
    return {
      msgName,
      sourceId: `UID ${srcId}`,
      talkgroup: `GID ${dstId}`,
      cipherLabel: 'Clair',
      encrypted: false,
      summary: msgType === 0x08 ? 'Fin de transmission (TX_REL)' : 'Déconnexion (DISC)',
    };
  }

  if (msgType === 0x10) {
    return {
      msgName: 'IDLE',
      sourceId: '—',
      talkgroup: 'Canal libre (IDLE)',
      cipherLabel: '—',
      encrypted: false,
      summary: 'Trame de veille',
    };
  }

  if (bits.length >= 56) {
    const srcId = bitsToInt(bits, 24, 16);
    const dstId = bitsToInt(bits, 40, 16);
    return {
      msgName,
      sourceId: srcId > 0 ? `UID ${srcId}` : '—',
      talkgroup: dstId > 0 ? `GID ${dstId}` : msgName,
      cipherLabel: '—',
      encrypted: false,
      summary: msgName,
    };
  }

  return {
    msgName,
    sourceId: '—',
    talkgroup: msgName,
    cipherLabel: '—',
    encrypted: false,
    summary: msgName,
  };
}

function sliceDibit(v: number): number {
  if (v >= 2.0) return 0b01; // +3
  if (v >= 0.0) return 0b00; // +1
  if (v >= -2.0) return 0b10; // -1
  return 0b11; // -3
}

/**
 * Real-time NXDN48 (6.25 kHz / 2400 sym/s / 4-FSK) header & frame decoder.
 * Expects 48 kHz FM discriminator audio from IqDemodulator (300 us de-emphasis inverted internally).
 */
export class NxdnDecoder {
  private readonly rrcTaps = designRrcFilter(81, SPS, 0.2);
  private readonly rrcBuf = new Float32Array(81);
  private rrcPos = 0;

  // Inverse 1-pole pre-emphasis state (restores flat deviation before RRC)
  private prevDeemph = 0;
  private readonly deemphAlpha = (1 / SAMPLE_RATE) / (300e-6 + 1 / SAMPLE_RATE);

  // Sample buffer for FSW search + full 192-symbol frame extraction
  private readonly bufSize = 16384; // power of 2 (~341 ms)
  private readonly sampleBuf = new Float32Array(16384);
  private writeIdx = 0;
  private scanIdx = 0;
  private totalSamples = 0;
  private nextExpectedFsw = -1;
  private isLocked = false;

  // Diagnostics & telemetry
  private fswCount = 0;
  private lichOkCount = 0;
  private crcOkCount = 0;
  private crcErrCount = 0;
  private lastRan: number | null = null;
  private lastRfct = '—';
  private lastDir = '—';
  private lastCipher = '—';
  private lastMsgType = '—';
  private polarityInverted = false;
  private lastFswTimeMs = 0;
  private lastFrameEmitMs = 0;

  // SACCH 4-block superframe reassembly (SR = 3 -> 2 -> 1 -> 0)
  private sacchParts: Array<Uint8Array | null> = [null, null, null, null];
  private sacchMask = 0;

  // Live constellation cluster buffer (64 I/Q pairs)
  public readonly constellation = new Float32Array(128);
  private constPos = 0;

  // Output frames
  public frames: DigitalVoiceFrame[] = [];

  // Running scale estimate when unlocked (for honest constellation preview)
  private envTrack = 0.25;
  private dcTrack = 0;

  reset(): void {
    this.rrcBuf.fill(0);
    this.rrcPos = 0;
    this.prevDeemph = 0;
    this.sampleBuf.fill(0);
    this.writeIdx = 0;
    this.scanIdx = 0;
    this.totalSamples = 0;
    this.nextExpectedFsw = -1;
    this.isLocked = false;
    this.fswCount = 0;
    this.lichOkCount = 0;
    this.crcOkCount = 0;
    this.crcErrCount = 0;
    this.lastRan = null;
    this.lastRfct = '—';
    this.lastDir = '—';
    this.lastCipher = '—';
    this.lastMsgType = '—';
    this.polarityInverted = false;
    this.lastFswTimeMs = 0;
    this.lastFrameEmitMs = 0;
    this.sacchParts = [null, null, null, null];
    this.sacchMask = 0;
    this.constellation.fill(0);
    this.constPos = 0;
    this.frames = [];
    this.envTrack = 0.25;
    this.dcTrack = 0;
  }

  private sampleAt(absIdx: number): number {
    return this.sampleBuf[absIdx & (this.bufSize - 1)];
  }

  private correlateFsw(startAbs: number): { r: number; dc: number; scale: number; rmse: number } {
    let sumY = 0;
    let sumYY = 0;
    let sumYS = 0;
    for (let k = 0; k < 10; k++) {
      const y = this.sampleAt(startAbs + k * SPS);
      const s = NXDN_FSW_SYMBOLS[k];
      sumY += y;
      sumYY += y * y;
      sumYS += y * s;
    }
    const meanY = sumY * 0.1;
    const varY = Math.max(1e-9, sumYY * 0.1 - meanY * meanY);
    const cov = sumYS * 0.1; // mean(s) === 0
    const r = cov / Math.sqrt(varY * FSW_VAR);
    const scale = cov / FSW_VAR; // signed! negative means inverted FM polarity
    let errSq = 0;
    if (Math.abs(scale) > 1e-5) {
      for (let k = 0; k < 10; k++) {
        const norm = (this.sampleAt(startAbs + k * SPS) - meanY) / scale;
        const d = norm - NXDN_FSW_SYMBOLS[k];
        errSq += d * d;
      }
    } else {
      errSq = 100;
    }
    return { r, dc: meanY, scale, rmse: Math.sqrt(errSq * 0.1) };
  }

  private pushConstellation(normVal: number): void {
    const cIdx = (this.constPos & 63) * 2;
    this.constellation[cIdx] = Math.max(-1.25, Math.min(1.25, normVal * 0.3));
    this.constellation[cIdx + 1] = ((this.constPos * 37) % 11 - 5) * 0.015;
    this.constPos++;
  }

  private processFrame(
    fswAbs: number,
    dc: number,
    scale: number,
    signalDb: number,
    snrDb: number,
    confirmed: boolean
  ): boolean {
    // Extract 192 normalized 4-FSK symbols and dibits
    const bits = new Uint8Array(FRAME_SYMBOLS * 2);
    const symNorm = new Float32Array(FRAME_SYMBOLS);
    for (let i = 0; i < FRAME_SYMBOLS; i++) {
      const v = (this.sampleAt(fswAbs + i * SPS) - dc) / scale;
      symNorm[i] = v;
      const dibit = sliceDibit(v);
      bits[i * 2] = (dibit >> 1) & 1;
      bits[i * 2 + 1] = dibit & 1;
    }

    // LICH: symbols 10..17 (8 symbols -> 1 data bit per symbol via MSB, invariant to {±1} vs {±3})
    let lichByte = 0;
    for (let i = 0; i < 8; i++) {
      const bit = symNorm[10 + i] >= 0 ? 0 : 1;
      lichByte = (lichByte << 1) | bit;
    }
    const lichParityOk = (popcount8(lichByte) & 1) === 0;
    const rfct = (lichByte >> 6) & 3;
    const fct = (lichByte >> 4) & 3;
    const dir = (lichByte >> 1) & 1;

    // Reject reserved RFCT on unconfirmed candidates
    if (!confirmed && (!lichParityOk || rfct === 3)) {
      return false;
    }

    const rfctLabel = RFCT_NAMES[rfct] ?? 'Inconnu';
    const fctLabel = FCT_NAMES[fct] ?? '';
    const dirLabel = dir === 1 ? 'Relais→Mobile' : 'Mobile→Relais';

    // Descramble payload bits 36..383 with NXDN PN9 sequence
    const descr = new Uint8Array(FRAME_SYMBOLS * 2);
    for (let i = 36; i < FRAME_SYMBOLS * 2; i++) {
      descr[i] = bits[i] ^ NXDN_PN[i - 36];
    }

    const nowMs = Date.now();
    const nowStr = new Date().toLocaleTimeString('fr-FR');
    let anyCrcOk = false;
    let emittedDetailed = false;
    let sacchRes: { ok: boolean; bits: Uint8Array; metric: number } | null = null;
    const facchHits: Array<{ offset: number; bits: Uint8Array }> = [];

    if (rfct === 1 || rfct === 2) {
      sacchRes = decodeSacch(descr.subarray(36, 96));
      if (sacchRes.ok) anyCrcOk = true;
      for (const offset of [96, 240]) {
        const fRes = decodeFacch1(descr.subarray(offset, offset + 144));
        if (fRes.ok) {
          anyCrcOk = true;
          facchHits.push({ offset, bits: fRes.bits });
        }
      }
    }

    // Require either a valid CRC OR a confirmed 2nd consecutive 80 ms frame before counting/emitting
    if (!confirmed && !anyCrcOk) {
      return false;
    }

    this.fswCount++;
    this.lastFswTimeMs = nowMs;
    this.polarityInverted = scale < 0;
    if (lichParityOk) this.lichOkCount++;
    this.lastRfct = rfctLabel;
    this.lastDir = dirLabel;

    for (let i = 0; i < FRAME_SYMBOLS; i += 4) {
      this.pushConstellation(symNorm[i]);
    }

    if (sacchRes) {
      if (sacchRes.ok) {
        this.crcOkCount++;
        const sr = bitsToInt(sacchRes.bits, 0, 2); // 3, 2, 1, 0
        const ran = bitsToInt(sacchRes.bits, 2, 6);
        this.lastRan = ran;
        const frag = sacchRes.bits.slice(8, 26); // 18-bit L3 fragment

        if (sr === 3) {
          this.sacchParts = [null, null, null, frag];
          this.sacchMask = 0b1000;
        } else if (sr < 3) {
          this.sacchParts[sr] = frag;
          this.sacchMask |= 1 << sr;
        }

        if (this.sacchMask === 0b1111) {
          const l3 = new Uint8Array(72);
          l3.set(this.sacchParts[3]!, 0);
          l3.set(this.sacchParts[2]!, 18);
          l3.set(this.sacchParts[1]!, 36);
          l3.set(this.sacchParts[0]!, 54);
          this.sacchMask = 0;
          const parsed = parseLayer3(l3);
          this.lastCipher = parsed.cipherLabel;
          this.lastMsgType = parsed.msgName;
          this.frames = [
            {
              id: `nxdn-${nowMs}-${this.crcOkCount}`,
              timestamp: nowStr,
              protocol: 'NXDN48 6.25 kHz',
              syncStatus: `CRC OK · RAN ${ran} · ${parsed.msgName}`,
              sourceId: parsed.sourceId,
              talkgroup: `${parsed.talkgroup} · ${dirLabel}`,
              codecInfo: `AMBE+2 · ${parsed.cipherLabel}`,
              encrypted: parsed.encrypted,
              snrDb,
            },
            ...this.frames,
          ].slice(0, 80);
          this.lastFrameEmitMs = nowMs;
          emittedDetailed = true;
        }
      } else {
        this.crcErrCount++;
      }
    }

    for (const hit of facchHits) {
      this.crcOkCount++;
      const parsed = parseLayer3(hit.bits.subarray(0, 80));
      this.lastCipher = parsed.cipherLabel;
      this.lastMsgType = parsed.msgName;
      const ranStr = this.lastRan !== null ? `RAN ${this.lastRan}` : 'FACCH1';
      this.frames = [
        {
          id: `nxdn-f-${nowMs}-${hit.offset}-${this.crcOkCount}`,
          timestamp: nowStr,
          protocol: 'NXDN48 6.25 kHz',
          syncStatus: `CRC OK · ${ranStr} · ${parsed.msgName}`,
          sourceId: parsed.sourceId,
          talkgroup: `${parsed.talkgroup} · ${dirLabel}`,
          codecInfo: `AMBE+2 · ${parsed.cipherLabel}`,
          encrypted: parsed.encrypted,
          snrDb,
        },
        ...this.frames,
      ].slice(0, 80);
      this.lastFrameEmitMs = nowMs;
      emittedDetailed = true;
    }

    // Confirmed FSW lock without complete CRC-OK L3 message
    if (!emittedDetailed && nowMs - this.lastFrameEmitMs > 450 && signalDb > -82) {
      this.lastFrameEmitMs = nowMs;
      const ranInfo = this.lastRan !== null ? ` · RAN ${this.lastRan}` : '';
      const polInfo = this.polarityInverted ? ' · Inv' : '';
      const lichStr = lichParityOk ? `LICH OK (${rfctLabel}${fctLabel ? ` / ${fctLabel}` : ''})` : 'LICH err. parité';
      this.frames = [
        {
          id: `nxdn-h-${nowMs}-${this.fswCount}`,
          timestamp: nowStr,
          protocol: 'NXDN48 6.25 kHz',
          syncStatus: `FSW OK · ${lichStr}${ranInfo}${polInfo}`,
          sourceId: dirLabel,
          talkgroup: lichParityOk ? 'Trame synchronisée (attente CRC L3)' : 'Sync FSW confirmée (signal bruité)',
          codecInfo: 'AMBE+2 4-FSK 2400 sym/s',
          encrypted: false,
          snrDb,
        },
        ...this.frames,
      ].slice(0, 80);
    }

    return true;
  }

  /**
   * Processes a chunk of 48 kHz FM discriminator samples and returns real telemetry.
   * Never emits fake carrier-only rows.
   */
  process(
    audioSamples: Float32Array | undefined,
    signalDb: number,
    snrDb: number,
    measuredPeakHz: number,
    isFlatBaseband = false
  ): { frames: DigitalVoiceFrame[]; diag: NxdnDiagTelemetry } {
    if (audioSamples && audioSamples.length > 0) {
      const nTaps = this.rrcTaps.length;
      const a = this.deemphAlpha;
      const oneMinusA = 1 - a;

      for (let i = 0; i < audioSamples.length; i++) {
        const raw = audioSamples[i];
        // Undo 300 us FM de-emphasis from IqDemodulator (skip in flat synthetic tests)
        let x: number;
        if (isFlatBaseband) {
          x = raw;
        } else {
          x = (raw - oneMinusA * this.prevDeemph) / a;
          this.prevDeemph = raw;
        }

        // RRC matched filter @ 48 kHz (sps = 20, alpha = 0.2)
        this.rrcBuf[this.rrcPos] = x;
        let acc = 0;
        let p = this.rrcPos;
        for (let k = 0; k < nTaps; k++) {
          acc += this.rrcBuf[p] * this.rrcTaps[k];
          p = p === 0 ? nTaps - 1 : p - 1;
        }
        this.rrcPos = this.rrcPos + 1 >= nTaps ? 0 : this.rrcPos + 1;

        this.sampleBuf[this.writeIdx & (this.bufSize - 1)] = acc;
        this.writeIdx++;
        this.totalSamples++;

        // Track DC and approximate outer level for live eye/constellation preview when unlocked
        this.dcTrack += 0.0005 * (acc - this.dcTrack);
        const absVal = Math.abs(acc - this.dcTrack);
        if (absVal > this.envTrack) this.envTrack += 0.01 * (absVal - this.envTrack);
        else this.envTrack += 0.0002 * (absVal - this.envTrack);

        if (this.lastFswTimeMs === 0 || Date.now() - this.lastFswTimeMs > 1200) {
          if ((this.totalSamples & 63) === 0) {
            const norm = (acc - this.dcTrack) / Math.max(0.05, this.envTrack);
            this.pushConstellation(norm * 2.5);
          }
        }
      }

      // Prevent scanIdx from ever lagging behind overwritten ring slots
      const minValid = Math.max(0, this.totalSamples - this.bufSize + 32);
      if (this.scanIdx < minValid) {
        this.scanIdx = minValid;
        this.nextExpectedFsw = -1;
        this.isLocked = false;
      }

      // Scan available samples with enough lookahead for one complete 192-symbol frame
      const maxScan = this.totalSamples - FRAME_SAMPLES;
      while (this.scanIdx <= maxScan) {
        // When locked to a prior FSW, inspect narrow window around expected next frame
        if (this.nextExpectedFsw >= 0 && Math.abs(this.scanIdx - this.nextExpectedFsw) <= 18) {
          let bestR = 0;
          let bestIdx = this.nextExpectedFsw;
          let bestFit = { r: 0, dc: 0, scale: 1, rmse: 10 };
          const wStart = Math.max(this.scanIdx, this.nextExpectedFsw - 12);
          const wEnd = Math.min(maxScan, this.nextExpectedFsw + 12);
          for (let idx = wStart; idx <= wEnd; idx++) {
            const fit = this.correlateFsw(idx);
            if (Math.abs(fit.r) > Math.abs(bestR)) {
              bestR = fit.r;
              bestIdx = idx;
              bestFit = fit;
            }
          }
          if (Math.abs(bestR) >= 0.88 && bestFit.rmse < 0.55) {
            this.isLocked = true;
            this.processFrame(bestIdx, bestFit.dc, bestFit.scale, signalDb, snrDb, true);
            this.nextExpectedFsw = bestIdx + FRAME_SAMPLES;
            this.scanIdx = bestIdx + FRAME_SAMPLES - 16;
            continue;
          } else {
            this.nextExpectedFsw = -1;
            this.isLocked = false;
          }
        }

        // Strict acquisition gate eliminates random 10-symbol FSW false positives on noise/non-NXDN carriers
        const fit = this.correlateFsw(this.scanIdx);
        if (Math.abs(fit.r) >= 0.94 && fit.rmse < 0.42) {
          let bestIdx = this.scanIdx;
          let bestFit = fit;
          const rStart = Math.max(this.scanIdx - 6, 0);
          const rEnd = Math.min(this.scanIdx + 6, maxScan);
          for (let idx = rStart; idx <= rEnd; idx++) {
            const cand = this.correlateFsw(idx);
            if (Math.abs(cand.r) > Math.abs(bestFit.r)) {
              bestFit = cand;
              bestIdx = idx;
            }
          }
          const confirmedNow = this.processFrame(bestIdx, bestFit.dc, bestFit.scale, signalDb, snrDb, false);
          if (confirmedNow) {
            this.isLocked = true;
          }
          this.nextExpectedFsw = bestIdx + FRAME_SAMPLES;
          this.scanIdx = bestIdx + FRAME_SAMPLES - 16;
          continue;
        }
        this.scanIdx += 2;
      }

      // Prevent scanIdx from ever lagging behind overwritten ring slots
      const afterMinValid = Math.max(0, this.totalSamples - this.bufSize + 32);
      if (this.scanIdx < afterMinValid) {
        this.scanIdx = afterMinValid;
        this.nextExpectedFsw = -1;
        this.isLocked = false;
      }
    }

    const now = Date.now();
    return {
      frames: this.frames,
      diag: {
        fswCount: this.fswCount,
        lichOkCount: this.lichOkCount,
        crcOkCount: this.crcOkCount,
        crcErrCount: this.crcErrCount,
        lastRan: this.lastRan,
        lastRfct: this.lastRfct,
        lastDir: this.lastDir,
        lastCipher: this.lastCipher,
        lastMsgType: this.lastMsgType,
        polarityInverted: this.polarityInverted,
        carrierActive: signalDb > -78,
        signalDb: Math.round(signalDb),
        measuredPeakHz,
        msSinceLastFsw: this.lastFswTimeMs > 0 ? now - this.lastFswTimeMs : null,
      },
    };
  }
}
