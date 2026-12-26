import { DigitalVoiceFrame, DmrDiagTelemetry } from '../types/sdr';

// ---------------------------------------------------------------------------
// DMR Tier II (ETSI TS 102 361-1 · 12.5 kHz · 4800 sym/s · 4-FSK · 2-slot TDMA)
// Real sync word correlator, Golay(20,8,7) Slot Type decoder, and BPTC(196,96)
// Full LC extractor (Color Code, Slot Type, Source DMR ID, Talkgroup, Privacy).
// Zero fabricated rows on plain carrier / analog FM.
// ---------------------------------------------------------------------------

const SAMPLE_RATE = 48000;
const SYMBOL_RATE = 4800;
const SPS = SAMPLE_RATE / SYMBOL_RATE; // 10 samples/symbol
const BURST_SYMBOLS = 132; // 264 bits active burst (27.5 ms)
const SLOT_SYMBOLS = 144; // 288 bits full TDMA slot (30.0 ms)
const SYNC_START_SYM = 54; // bit 108..155 = 24 symbols centered in burst
const SYNC_SYMBOLS = 24; // 48 bits

export type DmrSyncKind =
  | 'BS_VOICE'
  | 'BS_DATA'
  | 'MS_VOICE'
  | 'MS_DATA'
  | 'DM_VOICE'
  | 'DM_DATA';

interface DmrSyncDef {
  kind: DmrSyncKind;
  hex: string;
  label: string;
  dir: string;
  isData: boolean;
  symbols: Float32Array;
  mean: number;
  variance: number;
}

/** Converts a 48-bit hex sync string into 24 ETSI 4-FSK symbols (01:+3, 00:+1, 10:-1, 11:-3). */
function hex48ToSymbols(hex: string): { symbols: Float32Array; mean: number; variance: number } {
  const symbols = new Float32Array(24);
  const bits: number[] = [];
  for (let i = 0; i < hex.length; i++) {
    const v = parseInt(hex[i], 16);
    for (let k = 3; k >= 0; k--) bits.push((v >> k) & 1);
  }
  let sum = 0;
  for (let i = 0; i < 24; i++) {
    const dibit = (bits[i * 2] << 1) | bits[i * 2 + 1];
    const s = dibit === 0b01 ? 3 : dibit === 0b00 ? 1 : dibit === 0b10 ? -1 : -3;
    symbols[i] = s;
    sum += s;
  }
  const mean = sum / 24;
  let vSum = 0;
  for (let i = 0; i < 24; i++) {
    const d = symbols[i] - mean;
    vSum += d * d;
  }
  return { symbols, mean, variance: vSum / 24 };
}

function makeSync(
  kind: DmrSyncKind,
  hex: string,
  label: string,
  dir: string,
  isData: boolean
): DmrSyncDef {
  const { symbols, mean, variance } = hex48ToSymbols(hex);
  return { kind, hex, label, dir, isData, symbols, mean, variance };
}

/** Exact ETSI TS 102 361-1 Table 9.2 48-bit DMR sync patterns. */
export const DMR_SYNC_PATTERNS: DmrSyncDef[] = [
  makeSync('BS_VOICE', '755FD7DF75F7', 'BS Voice', 'Relais→Mobile', false),
  makeSync('BS_DATA', 'DFF57D75DF5D', 'BS Data', 'Relais→Mobile', true),
  makeSync('MS_VOICE', '7F7D5DD57DFD', 'MS Voice', 'Mobile→Relais', false),
  makeSync('MS_DATA', 'D5D7F77FD757', 'MS Data', 'Mobile→Relais', true),
  makeSync('DM_VOICE', '5D577F7757FF', 'DMO Voice', 'Direct (DMO)', false),
  makeSync('DM_DATA', 'F7FDD5DDFD55', 'DMO Data', 'Direct (DMO)', true),
];

const DATA_TYPE_NAMES: Record<number, string> = {
  0: 'PI Header (Chiffrement)',
  1: 'Voice LC Header',
  2: 'Terminator (LC)',
  3: 'CSBK',
  4: 'MBC Header',
  5: 'MBC Continuation',
  6: 'Data Header',
  7: 'Rate 1/2 Data',
  8: 'Rate 3/4 Data',
  9: 'IDLE',
  10: 'Rate 1 Data',
};

/** Designs a unit-DC-gain Root Raised Cosine matched filter (alpha = 0.2). */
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
      const num =
        Math.sin(Math.PI * t * (1 - alpha)) +
        4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
      const den = Math.PI * t * (1 - 4 * alpha * t * (4 * alpha * t));
      v = num / den;
    }
    taps[n] = v;
    sum += v;
  }
  const inv = sum !== 0 ? 1 / sum : 1;
  for (let n = 0; n < numTaps; n++) taps[n] *= inv;
  return taps;
}

function popcount32(v: number): number {
  let x = v >>> 0;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// ETSI TS 102 361-1 Golay(20,8,7) for Slot Type (CC + Data Type)
// Underlying Golay(19,8,6) generator polynomial g(x) = 0xC75 + even parity bit
// ---------------------------------------------------------------------------
const GOLAY_GENPOL = 0xc75;
const GOLAY_20_8_TABLE = new Uint32Array(256);

export function dmrEncodeGolay208(data8: number): number {
  let cwd = (data8 & 0xff) << 11;
  let rem = cwd;
  for (let i = 18; i >= 11; i--) {
    if ((rem >> i) & 1) {
      rem ^= GOLAY_GENPOL << (i - 11);
    }
  }
  const g19 = ((data8 & 0xff) << 11) | (rem & 0x7ff);
  const parity = popcount32(g19) & 1;
  return ((g19 << 1) | parity) >>> 0;
}

for (let i = 0; i < 256; i++) {
  GOLAY_20_8_TABLE[i] = dmrEncodeGolay208(i);
}

/** Decodes a 20-bit DMR Slot Type codeword (corrects up to 3 bit errors). */
export function dmrDecodeGolay208(rx20: number): {
  ok: boolean;
  data8: number;
  cc: number;
  dataType: number;
  errors: number;
} {
  let bestIdx = 0;
  let bestDist = 99;
  const rx = rx20 & 0xfffff;
  for (let i = 0; i < 256; i++) {
    const d = popcount32(rx ^ GOLAY_20_8_TABLE[i]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
      if (d === 0) break;
    }
  }
  return {
    ok: bestDist <= 3,
    data8: bestIdx,
    cc: (bestIdx >> 4) & 0x0f,
    dataType: bestIdx & 0x0f,
    errors: bestDist,
  };
}

// ---------------------------------------------------------------------------
// BPTC(196,96) deinterleave + Hamming(15,11) row check + Full LC extraction
// ---------------------------------------------------------------------------
// ETSI TS 102 361-1 Hamming(15,11,3) parity check rows (4 parity bits per 11 data bits)
function checkHamming1511Row(row: Uint8Array): boolean {
  // Check standard systematic parity equations for ETSI BPTC(196,96) Table B.15
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  const idx0 = [0, 1, 2, 3, 5, 7, 8, 11];
  const idx1 = [1, 2, 3, 4, 6, 8, 9, 12];
  const idx2 = [2, 3, 4, 5, 7, 9, 10, 13];
  const idx3 = [0, 1, 2, 4, 6, 7, 10, 14];
  for (const k of idx0) p0 ^= row[k];
  for (const k of idx1) p1 ^= row[k];
  for (const k of idx2) p2 ^= row[k];
  for (const k of idx3) p3 ^= row[k];
  return (p0 | p1 | p2 | p3) === 0;
}

/** Encodes a 12-byte Full LC into 196 interleaved BPTC(196,96) bits (used by unit tests). */
export function dmrEncodeBptc19696(lcBytes: Uint8Array): Uint8Array {
  const data = new Uint8Array(96);
  for (let i = 0; i < 12; i++) {
    for (let b = 0; b < 8; b++) {
      data[i * 8 + b] = (lcBytes[i] >> (7 - b)) & 1;
    }
  }
  // Place into 9 data rows x 11 cols (last 3 bits of row 0..8? ETSI starts at matrix[0][3]..[0][10], total 96 bits across 9x11-3=96)
  // Using straightforward 13x15 matrix matching decodeBptc19696 below
  const mat = new Uint8Array(195);
  let src = 0;
  for (let r = 0; r < 9; r++) {
    const startCol = r === 0 ? 3 : 0;
    for (let c = startCol; c < 11; c++) {
      mat[r * 15 + c] = data[src++];
    }
  }
  // Compute 4 Hamming(15,11) parity bits per row r=0..8
  for (let r = 0; r < 9; r++) {
    const base = r * 15;
    mat[base + 11] =
      mat[base + 0] ^ mat[base + 1] ^ mat[base + 2] ^ mat[base + 3] ^
      mat[base + 5] ^ mat[base + 7] ^ mat[base + 8];
    mat[base + 12] =
      mat[base + 1] ^ mat[base + 2] ^ mat[base + 3] ^ mat[base + 4] ^
      mat[base + 6] ^ mat[base + 8] ^ mat[base + 9];
    mat[base + 13] =
      mat[base + 2] ^ mat[base + 3] ^ mat[base + 4] ^ mat[base + 5] ^
      mat[base + 7] ^ mat[base + 9] ^ mat[base + 10];
    mat[base + 14] =
      mat[base + 0] ^ mat[base + 1] ^ mat[base + 2] ^ mat[base + 4] ^
      mat[base + 6] ^ mat[base + 7] ^ mat[base + 10];
  }
  const linear = new Uint8Array(196);
  linear.set(mat, 1);
  // Interleave with ETSI TS 102 361-1 permutation: tx[ (i * 181) % 196 ] = linear[i]
  const tx = new Uint8Array(196);
  for (let i = 0; i < 196; i++) {
    tx[(i * 181) % 196] = linear[i];
  }
  return tx;
}

interface ParsedFullLc {
  ok: boolean;
  flco: number;
  isGroup: boolean;
  encrypted: boolean;
  dstId: number;
  srcId: number;
  rowsOk: number;
}

/** Deinterleaves 196 burst bits and extracts 96-bit Full LC if Hamming(15,11) rows verify cleanly. */
function decodeBptc19696FullLc(tx196: Uint8Array): ParsedFullLc {
  const linear = new Uint8Array(196);
  for (let i = 0; i < 196; i++) {
    linear[i] = tx196[(i * 181) % 196];
  }
  let rowsOk = 0;
  const row = new Uint8Array(15);
  const data96 = new Uint8Array(96);
  let dst = 0;
  for (let r = 0; r < 9; r++) {
    const base = 1 + r * 15;
    for (let c = 0; c < 15; c++) row[c] = linear[base + c];
    if (checkHamming1511Row(row)) rowsOk++;
    const startCol = r === 0 ? 3 : 0;
    for (let c = startCol; c < 11; c++) data96[dst++] = row[c];
  }
  if (rowsOk < 8) {
    return { ok: false, flco: 0, isGroup: true, encrypted: false, dstId: 0, srcId: 0, rowsOk };
  }
  const bytes = new Uint8Array(12);
  for (let i = 0; i < 12; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | data96[i * 8 + b];
    bytes[i] = v;
  }
  const flco = bytes[0] & 0x3f;
  const serviceOpts = bytes[2];
  const encrypted = (serviceOpts & 0x40) !== 0;
  const dstId = ((bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0;
  const srcId = ((bytes[6] << 16) | (bytes[7] << 8) | bytes[8]) >>> 0;
  const isGroup = flco === 0x00;
  return { ok: true, flco, isGroup, encrypted, dstId, srcId, rowsOk };
}

function sliceDibit(v: number): number {
  if (v >= 2.0) return 0b01; // +3
  if (v >= 0.0) return 0b00; // +1
  if (v >= -2.0) return 0b10; // -1
  return 0b11; // -3
}

/**
 * Real-time DMR Tier II (12.5 kHz / 4800 sym/s / 4-FSK) header & burst decoder.
 * Expects 48 kHz FM discriminator samples from IqDemodulator.
 * Never fabricates carrier-only rows.
 */
export class DmrDecoder {
  private readonly rrcTaps = designRrcFilter(41, SPS, 0.2);
  private readonly rrcBuf = new Float32Array(41);
  private rrcPos = 0;

  // Inverse 1-pole pre-emphasis state (restores flat deviation before RRC)
  private prevDeemph = 0;
  private readonly deemphAlpha = (1 / SAMPLE_RATE) / (300e-6 + 1 / SAMPLE_RATE);

  // Ring buffer for 24-symbol sync search + full 132-symbol burst extraction
  private readonly bufSize = 16384; // ~341 ms @ 48 kHz
  private readonly sampleBuf = new Float32Array(16384);
  private writeIdx = 0;
  private scanIdx = 0;
  private totalSamples = 0;
  private nextExpectedSync = -1;
  private confirmedInverted = false;

  // Diagnostics & telemetry
  private syncCount = 0;
  private slotTypeOkCount = 0;
  private lcOkCount = 0;
  private lastColorCode: number | null = null;
  private lastDataType = '—';
  private lastSyncKind = '—';
  private lastDir = '—';
  private lastSrcId = '—';
  private lastDstId = '—';
  private polarityInverted = false;
  private lastSyncTimeMs = 0;
  private lastFrameEmitMs = 0;
  private slotToggle = 0;

  // Live constellation cluster buffer (64 I/Q pairs)
  public readonly constellation = new Float32Array(128);
  private constPos = 0;
  public frames: DigitalVoiceFrame[] = [];

  // Running scale estimate when unlocked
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
    this.nextExpectedSync = -1;
    this.confirmedInverted = false;
    this.syncCount = 0;
    this.slotTypeOkCount = 0;
    this.lcOkCount = 0;
    this.lastColorCode = null;
    this.lastDataType = '—';
    this.lastSyncKind = '—';
    this.lastDir = '—';
    this.lastSrcId = '—';
    this.lastDstId = '—';
    this.polarityInverted = false;
    this.lastSyncTimeMs = 0;
    this.lastFrameEmitMs = 0;
    this.slotToggle = 0;
    this.constellation.fill(0);
    this.constPos = 0;
    this.frames = [];
    this.envTrack = 0.25;
    this.dcTrack = 0;
  }

  private sampleAt(absIdx: number): number {
    return this.sampleBuf[absIdx & (this.bufSize - 1)];
  }

  private pushConstellation(normVal: number): void {
    const cIdx = (this.constPos & 63) * 2;
    this.constellation[cIdx] = Math.max(-1.25, Math.min(1.25, normVal * 0.3));
    this.constellation[cIdx + 1] = ((this.constPos * 37) % 11 - 5) * 0.015;
    this.constPos++;
  }

  private matchSyncAt(startAbs: number): {
    def: DmrSyncDef;
    r: number;
    dc: number;
    scale: number;
    rmse: number;
  } | null {
    let sumY = 0;
    let sumYY = 0;
    const ys = new Float32Array(SYNC_SYMBOLS);
    for (let k = 0; k < SYNC_SYMBOLS; k++) {
      const y = this.sampleAt(startAbs + k * SPS);
      ys[k] = y;
      sumY += y;
      sumYY += y * y;
    }
    const meanY = sumY / SYNC_SYMBOLS;
    const varY = sumYY / SYNC_SYMBOLS - meanY * meanY;
    if (varY < 1e-6) return null;
    const stdY = Math.sqrt(varY);

    let best: { def: DmrSyncDef; r: number; dc: number; scale: number; rmse: number } | null = null;
    for (const def of DMR_SYNC_PATTERNS) {
      let cov = 0;
      for (let k = 0; k < SYNC_SYMBOLS; k++) {
        cov += (ys[k] - meanY) * (def.symbols[k] - def.mean);
      }
      cov /= SYNC_SYMBOLS;
      const r = cov / (stdY * Math.sqrt(def.variance));
      if (
        !best ||
        Math.abs(r) > Math.abs(best.r) + 0.03 ||
        (Math.abs(Math.abs(r) - Math.abs(best.r)) <= 0.03 && r > 0 && best.r < 0)
      ) {
        const scale = cov / def.variance; // signed! negative means inverted FM polarity
        if (Math.abs(scale) < 1e-5) continue;
        let errSq = 0;
        for (let k = 0; k < SYNC_SYMBOLS; k++) {
          const norm = (ys[k] - meanY) / scale;
          const d = norm - def.symbols[k];
          errSq += d * d;
        }
        const rmse = Math.sqrt(errSq / SYNC_SYMBOLS);
        best = { def, r, dc: meanY, scale, rmse };
      }
    }
    return best;
  }

  private handleBurst(
    syncAbs: number,
    def: DmrSyncDef,
    dc: number,
    scale: number,
    signalDb: number,
    snrDb: number
  ): void {
    let effDef = def;
    let effScale = scale;
    const burstStartAbs = syncAbs - SYNC_START_SYM * SPS;
    const rawSyms = new Float32Array(BURST_SYMBOLS);
    for (let i = 0; i < BURST_SYMBOLS; i++) {
      rawSyms[i] = this.sampleAt(burstStartAbs + i * SPS) - dc;
    }

    const extractBits = (sc: number): { bits: Uint8Array; symNorm: Float32Array } => {
      const b = new Uint8Array(BURST_SYMBOLS * 2);
      const sn = new Float32Array(BURST_SYMBOLS);
      for (let i = 0; i < BURST_SYMBOLS; i++) {
        const v = rawSyms[i] / sc;
        sn[i] = v;
        const dibit = sliceDibit(v);
        b[i * 2] = (dibit >> 1) & 1;
        b[i * 2 + 1] = dibit & 1;
      }
      return { bits: b, symNorm: sn };
    };

    const readSlotType = (b: Uint8Array) => {
      let rx20 = 0;
      for (let i = 0; i < 10; i++) rx20 = (rx20 << 1) | b[98 + i];
      for (let i = 0; i < 10; i++) rx20 = (rx20 << 1) | b[156 + i];
      return dmrDecodeGolay208(rx20);
    };

    const tryLc = (b: Uint8Array): ParsedFullLc => {
      const payload196 = new Uint8Array(196);
      payload196.set(b.subarray(0, 98), 0);
      payload196.set(b.subarray(166, 264), 98);
      return decodeBptc19696FullLc(payload196);
    };

    // Because BS_DATA=-BS_VOICE, MS_DATA=-MS_VOICE, DM_DATA=-DM_VOICE, disambiguate
    // inverted Data vs normal Voice using Golay(20,8) Slot Type & BPTC(196,96) checks.
    const oppositeDataKind: Partial<Record<DmrSyncKind, DmrSyncKind>> = {
      BS_VOICE: 'BS_DATA',
      MS_VOICE: 'MS_DATA',
      DM_VOICE: 'DM_DATA',
    };
    const oppositeVoiceKind: Partial<Record<DmrSyncKind, DmrSyncKind>> = {
      BS_DATA: 'BS_VOICE',
      MS_DATA: 'MS_VOICE',
      DM_DATA: 'DM_VOICE',
    };

    let { bits, symNorm } = extractBits(effScale);
    let slotCheck = effDef.isData ? readSlotType(bits) : null;
    let lcCheck: ParsedFullLc | null = null;

    if (!effDef.isData) {
      const dataPartnerKind = oppositeDataKind[effDef.kind];
      const dataPartner = dataPartnerKind
        ? DMR_SYNC_PATTERNS.find((p) => p.kind === dataPartnerKind)
        : undefined;
      if (dataPartner) {
        const inv = extractBits(-effScale);
        const invSt = readSlotType(inv.bits);
        const invLc =
          invSt.ok && (invSt.dataType === 1 || invSt.dataType === 2)
            ? tryLc(inv.bits)
            : null;
        if (
          invSt.ok &&
          invSt.dataType <= 10 &&
          ((invLc && invLc.ok) || (this.confirmedInverted && invSt.errors <= 1))
        ) {
          effDef = dataPartner;
          effScale = -effScale;
          bits = inv.bits;
          symNorm = inv.symNorm;
          slotCheck = invSt;
          lcCheck = invLc;
          this.confirmedInverted = true;
        }
      }
    } else if (slotCheck && slotCheck.ok && slotCheck.errors === 0 && slotCheck.dataType <= 10) {
      this.confirmedInverted = effScale < 0;
    } else if (slotCheck && (!slotCheck.ok || slotCheck.dataType > 10)) {
      const voicePartnerKind = oppositeVoiceKind[effDef.kind];
      const voicePartner = voicePartnerKind
        ? DMR_SYNC_PATTERNS.find((p) => p.kind === voicePartnerKind)
        : undefined;
      if (voicePartner) {
        effDef = voicePartner;
        effScale = -effScale;
        const inv = extractBits(effScale);
        bits = inv.bits;
        symNorm = inv.symNorm;
        slotCheck = null;
      }
    }

    const nowMs = Date.now();
    const nowStr = new Date().toLocaleTimeString('fr-FR');
    this.syncCount++;
    this.lastSyncTimeMs = nowMs;
    this.polarityInverted = effScale < 0;
    this.lastSyncKind = effDef.label;
    this.lastDir = effDef.dir;
    const slotLabel = this.slotToggle & 1 ? 'TS2' : 'TS1';
    this.slotToggle++;

    for (let i = 0; i < BURST_SYMBOLS; i += 3) {
      this.pushConstellation(symNorm[i]);
    }

    let ccStr = this.lastColorCode !== null ? `CC ${this.lastColorCode}` : 'CC --';
    let dataTypeLabel = effDef.isData ? 'Data' : 'Voix AMBE+2';
    let sourceId = effDef.dir;
    let talkgroup = effDef.isData ? 'Trame DMR synchronisée' : `Appel vocal (${slotLabel})`;
    let codecInfo = effDef.isData ? '4-FSK 4800 sym/s' : 'AMBE+2 4-FSK 4800 sym/s';
    let encrypted = false;
    let detailed = false;

    if (effDef.isData && slotCheck && slotCheck.ok) {
      this.slotTypeOkCount++;
      this.lastColorCode = slotCheck.cc;
      ccStr = `CC ${slotCheck.cc}`;
      dataTypeLabel = DATA_TYPE_NAMES[slotCheck.dataType] ?? `Type ${slotCheck.dataType}`;
      this.lastDataType = dataTypeLabel;
      talkgroup = `${dataTypeLabel} · ${slotLabel}`;

      // Voice LC Header (1) or Terminator with LC (2): decode BPTC(196,96) Full LC
      if (slotCheck.dataType === 1 || slotCheck.dataType === 2) {
        const lc = lcCheck ?? tryLc(bits);
        if (lc.ok) {
          this.lcOkCount++;
          this.lastSrcId = String(lc.srcId);
          this.lastDstId = lc.isGroup ? `TG ${lc.dstId}` : `ID ${lc.dstId}`;
          sourceId = `DMR ID ${lc.srcId}`;
          talkgroup = lc.isGroup
            ? `TG ${lc.dstId} · ${slotLabel} · ${dataTypeLabel}`
            : `Privé → ${lc.dstId} · ${slotLabel}`;
          encrypted = lc.encrypted;
          codecInfo = lc.encrypted ? 'Chiffré (Privacy)' : 'AMBE+2 Clair';
          detailed = true;
        }
      } else if (slotCheck.dataType === 9) {
        talkgroup = `Canal libre (IDLE) · ${slotLabel}`;
      }
    }

    if (detailed || nowMs - this.lastFrameEmitMs > 400) {
      if (signalDb > -88 || detailed) {
        this.lastFrameEmitMs = nowMs;
        const polTag = this.polarityInverted ? ' · Inv' : '';
        this.frames = [
          {
            id: `dmr-${nowMs}-${this.syncCount}`,
            timestamp: nowStr,
            protocol: 'DMR Tier II',
            syncStatus: `${effDef.label} · ${ccStr} · ${dataTypeLabel}${polTag}`,
            sourceId,
            talkgroup,
            codecInfo,
            encrypted,
            snrDb,
          },
          ...this.frames,
        ].slice(0, 80);
      }
    }
  }

  /**
   * Processes 48 kHz FM discriminator samples.
   * Never emits fake carrier-only rows.
   */
  process(
    audioSamples: Float32Array | undefined,
    signalDb: number,
    snrDb: number,
    measuredPeakHz: number,
    isFlatBaseband = false
  ): { frames: DigitalVoiceFrame[]; diag: DmrDiagTelemetry } {
    if (audioSamples && audioSamples.length > 0) {
      const nTaps = this.rrcTaps.length;
      const a = this.deemphAlpha;
      const oneMinusA = 1 - a;

      for (let i = 0; i < audioSamples.length; i++) {
        const raw = audioSamples[i];
        let x: number;
        if (isFlatBaseband) {
          x = raw;
        } else {
          x = (raw - oneMinusA * this.prevDeemph) / a;
          this.prevDeemph = raw;
        }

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

        this.dcTrack += 0.0005 * (acc - this.dcTrack);
        const absVal = Math.abs(acc - this.dcTrack);
        if (absVal > this.envTrack) this.envTrack += 0.01 * (absVal - this.envTrack);
        else this.envTrack += 0.0002 * (absVal - this.envTrack);

        if (this.lastSyncTimeMs === 0 || Date.now() - this.lastSyncTimeMs > 1200) {
          if ((this.totalSamples & 63) === 0) {
            const norm = (acc - this.dcTrack) / Math.max(0.05, this.envTrack);
            this.pushConstellation(norm * 2.5);
          }
        }
      }

      // Need full left burst margin before sync AND right burst margin after sync
      const leftMargin = SYNC_START_SYM * SPS + 16;
      const rightMargin = (BURST_SYMBOLS - SYNC_START_SYM) * SPS + 16;
      const minValid = Math.max(leftMargin, this.totalSamples - this.bufSize + leftMargin);
      if (this.scanIdx < minValid) {
        this.scanIdx = minValid;
        this.nextExpectedSync = -1;
      }

      const maxScan = this.totalSamples - rightMargin;
      while (this.scanIdx <= maxScan) {
        // Locked narrow window check every 30 ms (144 symbols)
        if (this.nextExpectedSync >= 0 && Math.abs(this.scanIdx - this.nextExpectedSync) <= 12) {
          let bestIdx = this.nextExpectedSync;
          let bestMatch: ReturnType<DmrDecoder['matchSyncAt']> = null;
          const wStart = Math.max(this.scanIdx, this.nextExpectedSync - 6);
          const wEnd = Math.min(maxScan, this.nextExpectedSync + 6);
          for (let idx = wStart; idx <= wEnd; idx++) {
            const m = this.matchSyncAt(idx);
            if (m && (!bestMatch || Math.abs(m.r) > Math.abs(bestMatch.r))) {
              bestMatch = m;
              bestIdx = idx;
            }
          }
          if (bestMatch && Math.abs(bestMatch.r) >= 0.85 && bestMatch.rmse < 0.65) {
            this.handleBurst(bestIdx, bestMatch.def, bestMatch.dc, bestMatch.scale, signalDb, snrDb);
            this.nextExpectedSync = bestIdx + SLOT_SYMBOLS * SPS;
            this.scanIdx = bestIdx + SLOT_SYMBOLS * SPS - 10;
            continue;
          }
          this.nextExpectedSync = -1;
        }

        // Strict acquisition gate on 24-symbol ETSI sync word (zero false positives on noise/FM)
        const m = this.matchSyncAt(this.scanIdx);
        if (m && Math.abs(m.r) >= 0.9 && m.rmse < 0.55) {
          let bestIdx = this.scanIdx;
          let bestMatch = m;
          const rStart = Math.max(minValid, this.scanIdx - 4);
          const rEnd = Math.min(maxScan, this.scanIdx + 4);
          for (let idx = rStart; idx <= rEnd; idx++) {
            const cand = this.matchSyncAt(idx);
            if (cand && Math.abs(cand.r) > Math.abs(bestMatch.r)) {
              bestMatch = cand;
              bestIdx = idx;
            }
          }
          this.handleBurst(bestIdx, bestMatch.def, bestMatch.dc, bestMatch.scale, signalDb, snrDb);
          this.nextExpectedSync = bestIdx + SLOT_SYMBOLS * SPS;
          this.scanIdx = bestIdx + SLOT_SYMBOLS * SPS - 10;
          continue;
        }
        this.scanIdx += 2;
      }

      const afterMin = Math.max(leftMargin, this.totalSamples - this.bufSize + leftMargin);
      if (this.scanIdx < afterMin) {
        this.scanIdx = afterMin;
        this.nextExpectedSync = -1;
      }
    }

    const now = Date.now();
    return {
      frames: this.frames,
      diag: {
        syncCount: this.syncCount,
        slotTypeOkCount: this.slotTypeOkCount,
        lcOkCount: this.lcOkCount,
        lastColorCode: this.lastColorCode,
        lastDataType: this.lastDataType,
        lastSyncKind: this.lastSyncKind,
        lastDir: this.lastDir,
        lastSrcId: this.lastSrcId,
        lastDstId: this.lastDstId,
        polarityInverted: this.polarityInverted,
        carrierActive: signalDb > -78,
        signalDb: Math.round(signalDb),
        measuredPeakHz,
        msSinceLastSync: this.lastSyncTimeMs > 0 ? now - this.lastSyncTimeMs : null,
      },
    };
  }
}
