/**
 * Pure TypeScript WSPR (Weak Signal Propagation Reporter) Type 1 Encoder & Fano Decoder
 * Implements K1JT's WSPR-2 specification:
 *  - 50-bit source encoding (28-bit callsign, 15-bit Maidenhead 4-char grid, 7-bit power dBm)
 *  - Rate 1/2, K = 32 convolutional FEC (Layland-Lushbaugh 0xF2D05351 / 0xE4613C47) + 31 zero flush bits
 *  - 162-bit bit-reversal interleaver (< 162)
 *  - 162-symbol PR3 sync vector + 4-FSK modulation (1.46484375 Hz spacing, 12000 / 8192 Bd)
 *  - Baseband 375 Hz IQ decimator + PR3 sync search + multi-candidate Fano sequential decoder
 */

export const WSPR_SAMPLE_RATE = 12_000;
export const WSPR_NSPS = 8_192; // 0.6826667 s per symbol
export const WSPR_NSYM = 162;
export const WSPR_TONE_SPACING_HZ = WSPR_SAMPLE_RATE / WSPR_NSPS; // 1.46484375 Hz
export const WSPR_TX_SAMPLES_12K = WSPR_NSPS * WSPR_NSYM; // 1,327,104 samples (110.592 s)

const POLY1 = 0xf2d05351 >>> 0;
const POLY2 = 0xe4613c47 >>> 0;

// Official WSJT / wsprd 162-bit pseudo-random synchronization vector (pr3)
export const WSPR_PR3 = new Uint8Array([
  1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0,
  0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1,
  0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1,
  1, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 1,
  0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0,
  0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1,
  0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1,
  0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0,
  0, 0,
]);

// Bit-reversal interleaver table: INTERLEAVE_PERM[convBitIdx] = txSymbolIdx
const INTERLEAVE_PERM = new Uint8Array(WSPR_NSYM);
(() => {
  let k = 0;
  for (let i = 0; i < 256 && k < WSPR_NSYM; i++) {
    let rev = 0;
    for (let b = 0; b < 8; b++) {
      if ((i >> b) & 1) rev |= 1 << (7 - b);
    }
    if (rev < WSPR_NSYM) {
      INTERLEAVE_PERM[k++] = rev;
    }
  }
})();

// Precomputed 8-bit popcount lookup for fast 32-bit parity
const POPCOUNT8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let c = 0;
  let v = i;
  while (v) {
    c += v & 1;
    v >>>= 1;
  }
  POPCOUNT8[i] = c & 1;
}

function parity32(x: number): number {
  const v = x >>> 0;
  return (
    POPCOUNT8[v & 0xff] ^
    POPCOUNT8[(v >>> 8) & 0xff] ^
    POPCOUNT8[(v >>> 16) & 0xff] ^
    POPCOUNT8[(v >>> 24) & 0xff]
  );
}

// ---------------------------------------------------------------------------
// Source Message Packing / Unpacking (Type 1: Callsign + 4-char Grid + dBm)
// ---------------------------------------------------------------------------

function charToWsprCode(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 65 + 10;
  if (ch === ' ') return 36;
  return -1;
}

function wsprCodeToChar(code: number): string {
  if (code >= 0 && code <= 9) return String.fromCharCode(48 + code);
  if (code >= 10 && code <= 35) return String.fromCharCode(65 + code - 10);
  if (code === 36) return ' ';
  return '?';
}

export function normalizeWsprCallsign(raw: string): string {
  let cs = raw.trim().toUpperCase();
  if (cs.length < 3 || cs.length > 6) {
    throw new Error(`Invalid WSPR callsign length: "${raw}"`);
  }
  // Position 2 (0-based) must be a digit. If pos 1 is a digit, prepend a space.
  if (cs.length >= 2 && cs[1] >= '0' && cs[1] <= '9' && !(cs[2] >= '0' && cs[2] <= '9')) {
    cs = ' ' + cs;
  }
  cs = cs.padEnd(6, ' ');
  if (cs.length > 6 || !(cs[2] >= '0' && cs[2] <= '9')) {
    throw new Error(`Invalid WSPR Type-1 callsign format: "${raw}"`);
  }
  return cs;
}

export function packWsprMessage50(callsign: string, grid: string, powerDbm: number): Uint8Array {
  const cs = normalizeWsprCallsign(callsign);
  const g = grid.trim().toUpperCase();
  if (!/^[A-R]{2}[0-9]{2}$/.test(g)) {
    throw new Error(`Invalid 4-char Maidenhead grid: "${grid}"`);
  }
  const p = Math.round(powerDbm);
  if (p < 0 || p > 60) {
    throw new Error(`Invalid WSPR power (0..60 dBm): ${powerDbm}`);
  }

  const c0 = charToWsprCode(cs[0]);
  const c1 = charToWsprCode(cs[1]);
  const c2 = charToWsprCode(cs[2]);
  const c3 = charToWsprCode(cs[3]);
  const c4 = charToWsprCode(cs[4]);
  const c5 = charToWsprCode(cs[5]);
  if (c0 < 0 || c1 < 0 || c1 > 35 || c2 < 0 || c2 > 9 || c3 < 10 || c4 < 10 || c5 < 10) {
    throw new Error(`Unsupported character in WSPR callsign "${callsign}"`);
  }

  let n = c0;
  n = n * 36 + c1;
  n = n * 10 + c2;
  n = n * 27 + (c3 - 10);
  n = n * 27 + (c4 - 10);
  n = n * 27 + (c5 - 10);

  const lonIdx = 10 * (g.charCodeAt(0) - 65) + (g.charCodeAt(2) - 48);
  const latIdx = 10 * (g.charCodeAt(1) - 65) + (g.charCodeAt(3) - 48);
  const m1 = 180 * (179 - lonIdx) + latIdx;
  const m = m1 * 128 + p + 64;

  const bits50 = new Uint8Array(50);
  for (let i = 0; i < 28; i++) {
    bits50[i] = (n >>> (27 - i)) & 1;
  }
  for (let i = 0; i < 22; i++) {
    bits50[28 + i] = (m >>> (21 - i)) & 1;
  }
  return bits50;
}

export interface DecodedWsprPayload {
  callsign: string;
  grid: string;
  powerDbm: number;
  message: string;
}

export function unpackWsprMessage50(bits50: ArrayLike<number>): DecodedWsprPayload | null {
  let n = 0;
  for (let i = 0; i < 28; i++) {
    n = n * 2 + (bits50[i] ? 1 : 0);
  }
  let m = 0;
  for (let i = 28; i < 50; i++) {
    m = m * 2 + (bits50[i] ? 1 : 0);
  }

  // Max valid N is 37*36*10*27^3 - 1 = 262,177,559
  if (n >= 262_177_560) return null;

  const pPlus64 = m & 0x7f;
  const powerDbm = pPlus64 - 64;
  if (powerDbm < 0 || powerDbm > 60) return null;
  // Standard WSPR Type 1 discrete power steps end in 0, 3, or 7 dBm
  const pMod = powerDbm % 10;
  if (pMod !== 0 && pMod !== 3 && pMod !== 7) return null;

  const m1 = m >>> 7;
  if (m1 >= 32_400) return null; // 180 * 180

  const invLon = Math.floor(m1 / 180);
  const latIdx = m1 % 180;
  const lonIdx = 179 - invLon;
  if (lonIdx < 0 || lonIdx >= 180 || latIdx < 0 || latIdx >= 180) return null;

  const g0 = String.fromCharCode(65 + Math.floor(lonIdx / 10));
  const g2 = String.fromCharCode(48 + (lonIdx % 10));
  const g1 = String.fromCharCode(65 + Math.floor(latIdx / 10));
  const g3 = String.fromCharCode(48 + (latIdx % 10));
  const grid = `${g0}${g1}${g2}${g3}`;
  if (!/^[A-R]{2}[0-9]{2}$/.test(grid)) return null;

  const c5 = (n % 27) + 10;
  n = Math.floor(n / 27);
  const c4 = (n % 27) + 10;
  n = Math.floor(n / 27);
  const c3 = (n % 27) + 10;
  n = Math.floor(n / 27);
  const c2 = n % 10;
  n = Math.floor(n / 10);
  const c1 = n % 36;
  n = Math.floor(n / 36);
  const c0 = n;
  if (c0 > 36) return null;

  const rawCall =
    wsprCodeToChar(c0) +
    wsprCodeToChar(c1) +
    wsprCodeToChar(c2) +
    wsprCodeToChar(c3) +
    wsprCodeToChar(c4) +
    wsprCodeToChar(c5);
  const callsign = rawCall.trim();
  // Strict ITU amateur callsign check (at least one letter in prefix, no 000xxx garbage)
  if (!/^(?:[A-Z][A-Z0-9]?|[2-9][A-Z])[0-9][A-Z]{1,3}$/.test(callsign)) return null;

  const mw = Math.round(Math.pow(10, powerDbm / 10) * 1e-3);
  const pwrText =
    powerDbm >= 30
      ? `${Math.round(Math.pow(10, (powerDbm - 30) / 10))}W`
      : powerDbm === 27
      ? '0.5W'
      : powerDbm === 23
      ? '0.2W'
      : `${mw}mW`;

  return {
    callsign,
    grid,
    powerDbm,
    message: `${callsign} ${grid} ${powerDbm}dBm (${pwrText})`,
  };
}

function encodeConvInterleavedBits(bits50: ArrayLike<number>): Uint8Array {
  const convBits = new Uint8Array(WSPR_NSYM);
  let encState = 0;
  for (let i = 0; i < 81; i++) {
    const inBit = i < 50 ? (bits50[i] ? 1 : 0) : 0;
    encState = ((encState << 1) | inBit) >>> 0;
    convBits[i * 2] = parity32(encState & POLY1);
    convBits[i * 2 + 1] = parity32(encState & POLY2);
  }
  return convBits;
}

// ---------------------------------------------------------------------------
// Convolutional Encoder + Symbol Generator + Audio Synthesizer (12 kHz)
// ---------------------------------------------------------------------------

export function encodeWsprSymbols(callsign: string, grid: string, powerDbm: number): Uint8Array {
  const bits50 = packWsprMessage50(callsign, grid, powerDbm);
  const convBits = encodeConvInterleavedBits(bits50);

  const txData = new Uint8Array(WSPR_NSYM);
  for (let k = 0; k < WSPR_NSYM; k++) {
    txData[INTERLEAVE_PERM[k]] = convBits[k];
  }

  const symbols = new Uint8Array(WSPR_NSYM);
  for (let k = 0; k < WSPR_NSYM; k++) {
    symbols[k] = WSPR_PR3[k] + 2 * txData[k];
  }
  return symbols;
}

export function encodeWsprAudio(
  callsign: string,
  grid: string,
  powerDbm: number,
  options?: {
    sampleRate?: number;
    baseFrequencyHz?: number;
    startOffsetSec?: number;
    totalDurationSec?: number;
    amplitude?: number;
  }
): Float32Array {
  const sampleRate = options?.sampleRate ?? WSPR_SAMPLE_RATE;
  const baseHz = options?.baseFrequencyHz ?? 1500;
  const startOffsetSec = options?.startOffsetSec ?? 1.0;
  const totalDurationSec = options?.totalDurationSec ?? 114.0;
  const amplitude = options?.amplitude ?? 0.5;

  const symbols = encodeWsprSymbols(callsign, grid, powerDbm);
  const toneSpacingHz = WSPR_TONE_SPACING_HZ;
  const symDurSec = WSPR_NSPS / WSPR_SAMPLE_RATE; // 0.68266667 s
  const nTotal = Math.round(totalDurationSec * sampleRate);
  const out = new Float32Array(nTotal);

  const startSample = Math.round(startOffsetSec * sampleRate);
  const samplesPerSym = symDurSec * sampleRate;
  const txLen = Math.round(WSPR_NSYM * samplesPerSym);
  const rampSamples = Math.max(1, Math.round(0.01 * sampleRate));

  let phase = 0;
  for (let i = 0; i < txLen; i++) {
    const outIdx = startSample + i;
    if (outIdx < 0 || outIdx >= nTotal) continue;
    const symIdx = Math.min(WSPR_NSYM - 1, Math.floor(i / samplesPerSym));
    const freqHz = baseHz + (symbols[symIdx] - 1.5) * toneSpacingHz;
    phase += (2 * Math.PI * freqHz) / sampleRate;
    if (phase > Math.PI * 2) phase -= Math.PI * 2;

    let env = 1;
    if (i < rampSamples) env = 0.5 * (1 - Math.cos((Math.PI * i) / rampSamples));
    else if (i > txLen - rampSamples) env = 0.5 * (1 - Math.cos((Math.PI * (txLen - i)) / rampSamples));

    out[outIdx] = amplitude * env * Math.sin(phase);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fano Sequential Decoder (K = 32, R = 1/2, 81 bits -> 50 payload + 31 tail 0)
// ---------------------------------------------------------------------------

function fanoDecode81(
  convSoft162: Float64Array,
  maxSteps = 40_000,
  delta = 17
): Uint8Array | null {
  const nbits = 81;
  const branchMetrics = new Float64Array(nbits * 4);
  const bias = 0.52;
  for (let t = 0; t < nbits; t++) {
    const r0 = Math.max(-6, Math.min(6, convSoft162[2 * t]));
    const r1 = Math.max(-6, Math.min(6, convSoft162[2 * t + 1]));
    const base = t * 4;
    branchMetrics[base + 0] = -r0 - r1 - bias;
    branchMetrics[base + 1] = -r0 + r1 - bias;
    branchMetrics[base + 2] = r0 - r1 - bias;
    branchMetrics[base + 3] = r0 + r1 - bias;
  }

  const encState = new Uint32Array(nbits);
  const gamma = new Float64Array(nbits);
  const tm0 = new Float64Array(nbits);
  const tm1 = new Float64Array(nbits);
  const iorder = new Uint8Array(nbits);
  const bitChoice = new Uint8Array(nbits);

  let np = 0;
  let state = 0;
  let thresh = 0;
  let steps = 0;

  const computeNodeChildren = (idx: number, prevState: number) => {
    const base = idx * 4;
    const s0 = (prevState << 1) >>> 0;
    const p0 = (parity32(s0 & POLY1) << 1) | parity32(s0 & POLY2);
    const m0 = branchMetrics[base + p0];

    if (idx >= 50) {
      tm0[idx] = m0;
      tm1[idx] = -1e9;
      iorder[idx] = 0;
      bitChoice[idx] = 0;
      return;
    }

    const s1 = ((prevState << 1) | 1) >>> 0;
    const p1 = (parity32(s1 & POLY1) << 1) | parity32(s1 & POLY2);
    const m1 = branchMetrics[base + p1];

    if (m0 >= m1) {
      tm0[idx] = m0;
      tm1[idx] = m1;
      bitChoice[idx] = 0;
    } else {
      tm0[idx] = m1;
      tm1[idx] = m0;
      bitChoice[idx] = 1;
    }
    iorder[idx] = 0;
  };

  computeNodeChildren(0, 0);
  gamma[0] = 0;

  while (steps < maxSteps) {
    steps++;
    const curGamma = np === 0 ? 0 : gamma[np - 1];
    const branchGain = iorder[np] === 0 ? tm0[np] : tm1[np];
    const nextGamma = curGamma + branchGain;

    if (nextGamma >= thresh) {
      const chosenBit = iorder[np] === 0 ? bitChoice[np] : bitChoice[np] ^ 1;
      state = ((state << 1) | chosenBit) >>> 0;
      encState[np] = state;
      gamma[np] = nextGamma;

      if (np === nbits - 1) {
        const out = new Uint8Array(50);
        for (let k = 0; k < 50; k++) {
          out[k] = encState[k] & 1;
        }
        // Verify positive total metric and strong codeword agreement (rejects random noise thresholds)
        const expected = encodeConvInterleavedBits(out);
        let softAgree = 0;
        let hardErrors = 0;
        for (let k = 0; k < WSPR_NSYM; k++) {
          const sign = expected[k] ? 1 : -1;
          softAgree += convSoft162[k] * sign;
          if ((convSoft162[k] >= 0 ? 1 : 0) !== expected[k]) hardErrors++;
        }
        if (nextGamma < -18 || hardErrors > 52 || softAgree < 95) {
          return null;
        }
        return out;
      }

      const prevCurGamma = np === 0 ? 0 : gamma[np - 1];
      if (prevCurGamma < thresh + delta) {
        while (nextGamma >= thresh + delta) {
          thresh += delta;
        }
      }

      np++;
      computeNodeChildren(np, state);
    } else {
      while (true) {
        const backGamma = np === 0 ? -1e9 : np === 1 ? 0 : gamma[np - 2];
        if (np === 0 || backGamma < thresh) {
          thresh -= delta;
          if (thresh < -120) return null;
          if (iorder[np] !== 0) {
            iorder[np] = 0;
          }
          break;
        }

        np--;
        state = np === 0 ? 0 : encState[np - 1];

        if (np < 50 && iorder[np] === 0 && tm1[np] > -1e8) {
          iorder[np] = 1;
          break;
        }
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Baseband 375 Hz Decimator + FFT + Multi-Station WSPR Audio Decoder
// ---------------------------------------------------------------------------

function fftComplexInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const tRe = re[b] * wRe - im[b] * wIm;
        const tIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

const DECIM_TAPS = 64;
const DECIM_FIR = new Float64Array(DECIM_TAPS);
(() => {
  const fc = 155 / WSPR_SAMPLE_RATE;
  const mid = (DECIM_TAPS - 1) / 2;
  let sum = 0;
  for (let i = 0; i < DECIM_TAPS; i++) {
    const d = i - mid;
    const sinc = d === 0 ? 2 * Math.PI * fc : Math.sin(2 * Math.PI * fc * d) / d;
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (DECIM_TAPS - 1)));
    DECIM_FIR[i] = sinc * win;
    sum += DECIM_FIR[i];
  }
  for (let i = 0; i < DECIM_TAPS; i++) DECIM_FIR[i] /= sum;
})();

function downsample12kTo375Iq(samples12k: Float32Array): { iqRe: Float64Array; iqIm: Float64Array } {
  const n = samples12k.length;
  const nOut = Math.floor(Math.max(0, n - DECIM_TAPS) / 32);
  const iqRe = new Float64Array(nOut);
  const iqIm = new Float64Array(nOut);

  const cosTable = new Float64Array(8);
  const sinTable = new Float64Array(8);
  for (let k = 0; k < 8; k++) {
    cosTable[k] = Math.cos((-2 * Math.PI * k) / 8);
    sinTable[k] = Math.sin((-2 * Math.PI * k) / 8);
  }

  const mixedRe = new Float64Array(n);
  const mixedIm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples12k[i];
    const m = i & 7;
    mixedRe[i] = s * cosTable[m];
    mixedIm[i] = s * sinTable[m];
  }

  for (let outIdx = 0; outIdx < nOut; outIdx++) {
    const base = outIdx * 32;
    let accRe = 0;
    let accIm = 0;
    for (let t = 0; t < DECIM_TAPS; t++) {
      const w = DECIM_FIR[t];
      accRe += mixedRe[base + t] * w;
      accIm += mixedIm[base + t] * w;
    }
    iqRe[outIdx] = accRe;
    iqIm[outIdx] = accIm;
  }
  return { iqRe, iqIm };
}

function correlateToneMag(
  iqRe: Float64Array,
  iqIm: Float64Array,
  start: number,
  len: number,
  freqHz: number,
  fs: number
): number {
  const w = (-2 * Math.PI * freqHz) / fs;
  const dRe = Math.cos(w);
  const dIm = Math.sin(w);
  let oscRe = 1;
  let oscIm = 0;
  let cRe = 0;
  let cIm = 0;
  for (let n = 0; n < len; n++) {
    const idx = start + n;
    const xRe = iqRe[idx];
    const xIm = iqIm[idx];
    cRe += xRe * oscRe - xIm * oscIm;
    cIm += xRe * oscIm + xIm * oscRe;
    const nextRe = oscRe * dRe - oscIm * dIm;
    oscIm = oscRe * dIm + oscIm * dRe;
    oscRe = nextRe;
  }
  return Math.hypot(cRe, cIm);
}

export interface WsprDecodedSpot {
  freqHz: number;
  dtSec: number;
  snrDb: number;
  callsign: string;
  grid: string;
  powerDbm: number;
  message: string;
}

export function decodeWsprAudio(
  samples: Float32Array,
  sampleRate = WSPR_SAMPLE_RATE
): WsprDecodedSpot[] {
  let samples12k = samples;
  if (sampleRate !== WSPR_SAMPLE_RATE) {
    const ratio = Math.max(1, Math.round(sampleRate / WSPR_SAMPLE_RATE));
    const len12 = Math.floor(samples.length / ratio);
    const buf12 = new Float32Array(len12);
    for (let i = 0; i < len12; i++) {
      let acc = 0;
      const off = i * ratio;
      for (let j = 0; j < ratio; j++) acc += samples[off + j];
      buf12[i] = acc / ratio;
    }
    samples12k = buf12;
  }

  if (samples12k.length < WSPR_SAMPLE_RATE * 111) return [];

  const { iqRe, iqIm } = downsample12kTo375Iq(samples12k);
  const fs375 = 375;
  const nsps375 = 256;
  const halfSym = 128;
  const nfft = 512;
  const nFrames = Math.floor((iqRe.length - nsps375) / halfSym);
  if (nFrames < WSPR_NSYM * 2 + 2) return [];

  const specPow = new Float64Array(nFrames * nfft);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);

  for (let f = 0; f < nFrames; f++) {
    const start = f * halfSym;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < nsps375; i++) {
      re[i] = iqRe[start + i];
      im[i] = iqIm[start + i];
    }
    fftComplexInPlace(re, im);
    const rowOff = f * nfft;
    for (let k = 0; k < nfft; k++) {
      const shifted = (k + nfft / 2) & (nfft - 1);
      specPow[rowOff + shifted] = re[k] * re[k] + im[k] * im[k];
    }
  }

  const binFloor = new Float64Array(nfft);
  const col = new Float64Array(nFrames);
  for (let b = 0; b < nfft; b++) {
    for (let f = 0; f < nFrames; f++) col[f] = specPow[f * nfft + b];
    col.sort();
    binFloor[b] = Math.max(col[Math.floor(nFrames * 0.35)], 1e-18);
  }
  const noiseSample = Array.from(binFloor.slice(120, 392)).sort((a, b) => a - b);
  const globalNoiseBin = Math.max(noiseSample[Math.floor(noiseSample.length * 0.5)] ?? 1e-18, 1e-18);

  interface SyncCand {
    bin: number;
    t0Frame: number;
    score: number;
  }
  const bestPerFreq: SyncCand[] = [];
  const maxT0 = Math.min(20, nFrames - WSPR_NSYM * 2 - 1);

  for (let b = 72; b <= 434; b++) {
    let bestScore = -1e9;
    let bestT0 = 0;
    for (let t0 = 0; t0 <= maxT0; t0++) {
      let s = 0;
      for (let sym = 0; sym < WSPR_NSYM; sym++) {
        const row = (t0 + sym * 2) * nfft;
        const p0 = specPow[row + b];
        const p1 = specPow[row + b + 2];
        const p2 = specPow[row + b + 4];
        const p3 = specPow[row + b + 6];
        const diff = p0 + p2 - (p1 + p3);
        s += WSPR_PR3[sym] === 0 ? diff : -diff;
      }
      const normScore = s / globalNoiseBin;
      if (normScore > bestScore) {
        bestScore = normScore;
        bestT0 = t0;
      }
    }
    if (bestScore > 95) {
      bestPerFreq.push({ bin: b, t0Frame: bestT0, score: bestScore });
    }
  }

  bestPerFreq.sort((a, b) => b.score - a.score);

  const candidates: SyncCand[] = [];
  for (const c of bestPerFreq) {
    if (candidates.some((k) => Math.abs(k.bin - c.bin) < 6 && Math.abs(k.t0Frame - c.t0Frame) < 3)) {
      continue;
    }
    candidates.push(c);
    if (candidates.length >= 10) break;
  }

  const results: WsprDecodedSpot[] = [];
  const seenCalls = new Set<string>();
  const convSoft = new Float64Array(WSPR_NSYM);
  const symSoft = new Float64Array(WSPR_NSYM);

  for (const cand of candidates) {
    const coarseCenterHz = (cand.bin - nfft / 2) * (fs375 / nfft);
    const coarseT0Samples = cand.t0Frame * halfSym;

    let fineDf = 0;
    let fineDt = 0;
    let bestFineSync = -1e12;
    const tonePows = new Float64Array(4);

    for (let dt = -64; dt <= 64; dt += 32) {
      for (let df = -0.8; df <= 0.81; df += 0.4) {
        let syncSum = 0;
        const fBase = coarseCenterHz + df;
        for (let sym = 0; sym < WSPR_NSYM; sym++) {
          const sStart = coarseT0Samples + dt + sym * nsps375;
          if (sStart < 0 || sStart + nsps375 > iqRe.length) continue;
          for (let tone = 0; tone < 4; tone++) {
            tonePows[tone] = correlateToneMag(
              iqRe,
              iqIm,
              sStart,
              nsps375,
              fBase + tone * WSPR_TONE_SPACING_HZ,
              fs375
            );
          }
          const eSync0 = tonePows[0] + tonePows[2];
          const eSync1 = tonePows[1] + tonePows[3];
          syncSum += WSPR_PR3[sym] === 0 ? eSync0 - eSync1 : eSync1 - eSync0;
        }
        if (syncSum > bestFineSync) {
          bestFineSync = syncSum;
          fineDf = df;
          fineDt = dt;
        }
      }
    }

    const fBase = coarseCenterHz + fineDf;
    const t0Sample = coarseT0Samples + fineDt;
    let sigEnergySum = 0;
    let noiseEnergySum = 0;

    for (let sym = 0; sym < WSPR_NSYM; sym++) {
      const sStart = t0Sample + sym * nsps375;
      if (sStart < 0 || sStart + nsps375 > iqRe.length) {
        symSoft[sym] = 0;
        continue;
      }
      for (let tone = 0; tone < 4; tone++) {
        tonePows[tone] = correlateToneMag(
          iqRe,
          iqIm,
          sStart,
          nsps375,
          fBase + tone * WSPR_TONE_SPACING_HZ,
          fs375
        );
      }

      const p0 = WSPR_PR3[sym] === 0 ? tonePows[0] : tonePows[1];
      const p1 = WSPR_PR3[sym] === 0 ? tonePows[2] : tonePows[3];
      const other0 = WSPR_PR3[sym] === 0 ? tonePows[1] : tonePows[0];
      const other1 = WSPR_PR3[sym] === 0 ? tonePows[3] : tonePows[2];

      symSoft[sym] = p1 - p0;
      const winSig = Math.max(p0, p1);
      sigEnergySum += winSig * winSig;
      noiseEnergySum += 0.5 * (other0 * other0 + other1 * other1);
    }

    let sumSq = 0;
    for (let sym = 0; sym < WSPR_NSYM; sym++) sumSq += symSoft[sym] * symSoft[sym];
    const rms = Math.sqrt(sumSq / WSPR_NSYM) || 1;
    for (let sym = 0; sym < WSPR_NSYM; sym++) {
      symSoft[sym] = (symSoft[sym] / rms) * 2.1;
    }

    for (let k = 0; k < WSPR_NSYM; k++) {
      convSoft[k] = symSoft[INTERLEAVE_PERM[k]];
    }

    const bits50 = fanoDecode81(convSoft);
    if (!bits50) continue;

    const payload = unpackWsprMessage50(bits50);
    if (!payload) continue;

    const key = `${payload.callsign}|${payload.grid}|${payload.powerDbm}`;
    if (seenCalls.has(key)) continue;
    seenCalls.add(key);

    const meanSigP = sigEnergySum / WSPR_NSYM;
    const meanNoiseP = Math.max(noiseEnergySum / WSPR_NSYM, 1e-18);
    const snrBin = Math.max(0.01, (meanSigP - meanNoiseP) / meanNoiseP);
    const snr2500 = Math.round(10 * Math.log10(snrBin) + 10 * Math.log10(WSPR_TONE_SPACING_HZ / 2500));

    const audioFreqHz = Math.round(1500 + fBase + 1.5 * WSPR_TONE_SPACING_HZ);
    const dtSec = Number((t0Sample / fs375 - 1.0).toFixed(1));

    results.push({
      freqHz: audioFreqHz,
      dtSec,
      snrDb: Math.max(-31, Math.min(20, snr2500)),
      callsign: payload.callsign,
      grid: payload.grid,
      powerDbm: payload.powerDbm,
      message: payload.message,
    });
  }

  return results;
}
