import { AcarsMessage } from '../types/sdr';

// ---------------------------------------------------------------------------
// ICAO Annex 10 Vol III Part I Ch. 6 / ETSI EN 301 841-1 VDL Mode 2 Decoder
// Physical Layer: 10,500 sps D8PSK (31,500 bps), RRC alpha=0.6, 25 kHz ch.
// Coding Layer:   16-sym Unique Word -> LFSR (X^15+X+1) -> RS(255,249) ->
//                 HDLC bit-unstuffing -> AVLC CRC-16/X-25 -> ACARS / XID
// ---------------------------------------------------------------------------

const VDL2_SYM_RATE = 10_500;
const VDL2_SPS = 4;
const VDL2_BASE_RATE = VDL2_SYM_RATE * VDL2_SPS; // 42,000 Hz (alias-free for +/-8.4 kHz RRC)

// ICAO D8PSK Gray mapping: index = phase step k (k * 45 deg CCW), value = 3-bit symbol (b0,b1,b2)
// 000 -> 0 deg, 001 -> 45 deg, 011 -> 90 deg, 010 -> 135 deg,
// 110 -> 180 deg, 111 -> 225 deg, 101 -> 270 deg, 100 -> 315 deg
const PHASE_TO_GRAY_BITS = new Uint8Array([0, 1, 3, 2, 6, 7, 5, 4]);
const GRAY_BITS_TO_PHASE = new Uint8Array([0, 1, 3, 2, 7, 6, 4, 5]);

// 48-bit (16-symbol) Unique Word:
// 000 010 011 110 000 001 101 110 001 100 011 111 101 111 100 010
const UW_SYMBOLS = new Uint8Array([
  0, 2, 3, 6, 0, 1, 5, 6, 1, 4, 3, 7, 5, 7, 4, 2,
]);
const UW_PHASES = new Uint8Array(16);
const UW_CONJ_RE = new Float32Array(16);
const UW_CONJ_IM = new Float32Array(16);
for (let i = 0; i < 16; i++) {
  const ph = GRAY_BITS_TO_PHASE[UW_SYMBOLS[i]];
  UW_PHASES[i] = ph;
  const ang = -(ph * Math.PI) / 4;
  UW_CONJ_RE[i] = Math.cos(ang);
  UW_CONJ_IM[i] = Math.sin(ang);
}

// ICAO VDL2 15-bit LFSR seed: 110100101011001 (X^15 + X + 1)
const VDL2_LFSR_INIT = 0b110100101011001;

// Exact ICAO Annex 10 Vol III Part I Table 6-14 / ETSI EN 301 841-1 H(25,20)
// Rows apply to arrival-order vector [R1, R2, R3, TL1..TL17] mapped MSB->LSB (bit 19 = R1, bit 0 = TL17).
// Note: TL1..TL17 is the user-data transmission length in BITS, sent LSB-first (TL1 = LSB, TL17 = MSB).
const HDR_CHECK_ROWS = new Uint32Array([
  0x00fff, // P1: 00000000111111111111
  0x3f0ff, // P2: 00111111000011111111
  0xc730f, // P3: 11000111001100001111
  0xdb533, // P4: 11011011010100110011
  0x69e55, // P5: 01101001111001010101
]);

function parity32(v: number): number {
  let x = v;
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
}

/**
 * Encode 25-bit ICAO VDL2 header into arrival-order bit integer (bit 0 = first bit R1, bit 24 = P5).
 * `dataLenBits` is the user data length in BITS (before RS parity), sent LSB-first as TL1..TL17.
 */
export function encodeVdl2Header25(dataLenBits: number, reserved3 = 0): number {
  // Build MSB-first vector matching ICAO H matrix: [R1, R2, R3, TL1..TL17]
  let infoMsb = 0;
  infoMsb |= ((reserved3 & 1) << 19) | (((reserved3 >>> 1) & 1) << 18) | (((reserved3 >>> 2) & 1) << 17);
  for (let i = 0; i < 17; i++) {
    const tlBit = (dataLenBits >>> i) & 1; // TL1 = bit 0 (LSB), placed at matrix col 16
    infoMsb |= tlBit << (16 - i);
  }
  let fec5 = 0;
  for (let r = 0; r < 5; r++) {
    if (parity32(infoMsb & HDR_CHECK_ROWS[r])) {
      fec5 |= 1 << r; // bit 0 = P1 .. bit 4 = P5
    }
  }
  // Convert to arrival-order bit mask (bit 0 = R1, bit 2 = R3, bit 3 = TL1 .. bit 19 = TL17, bit 20 = P1)
  let out = 0;
  for (let i = 0; i < 20; i++) {
    if ((infoMsb >>> (19 - i)) & 1) out |= 1 << i;
  }
  out |= fec5 << 20;
  return out;
}

/**
 * Validate 25-bit VDL2 arrival-order header (bits 0..2 = R1..R3, 3..19 = TL1..TL17 LSB-first, 20..24 = P1..P5).
 * Corrects up to 1 single-bit error if syndrome matches a unique column.
 */
function decodeVdl2Header25(hdr25: number): { lengthBits: number; lengthBytes: number; reserved: number } | null {
  let arrival = hdr25 & 0x1ffffff;
  const toInfoMsb = (arr: number): number => {
    let m = 0;
    for (let i = 0; i < 20; i++) {
      if ((arr >>> i) & 1) m |= 1 << (19 - i);
    }
    return m;
  };
  const infoMsb = toInfoMsb(arrival);
  let syn = 0;
  for (let r = 0; r < 5; r++) {
    const bit = parity32(infoMsb & HDR_CHECK_ROWS[r]) ^ ((arrival >>> (20 + r)) & 1);
    if (bit) syn |= 1 << r;
  }
  if (syn !== 0) {
    let matched = -1;
    for (let b = 0; b < 25; b++) {
      let col = 0;
      if (b < 20) {
        const mask = 1 << (19 - b);
        for (let r = 0; r < 5; r++) {
          if (HDR_CHECK_ROWS[r] & mask) col |= 1 << r;
        }
      } else {
        col = 1 << (b - 20);
      }
      if (col === syn) {
        matched = b;
        break;
      }
    }
    if (matched < 0) return null;
    arrival ^= 1 << matched;
  }
  const reserved = arrival & 0x7;
  const lengthBits = (arrival >>> 3) & 0x1ffff;
  const lengthBytes = Math.ceil(lengthBits / 8);
  // Minimum valid AVLC frame with HDLC flags is 11 bytes (88 bits); cap at 16384 bytes
  if (reserved !== 0 || lengthBits < 88 || lengthBytes > 16384) return null;
  return { lengthBits, lengthBytes, reserved };
}

// ---------------------------------------------------------------------------
// GF(2^8) Reed-Solomon RS(255, 249) with primitive poly 0x187, fcr = 120
// ---------------------------------------------------------------------------
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGf() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x187;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function gfInv(a: number): number {
  return GF_EXP[255 - GF_LOG[a]];
}

const RS_FCR = 120;
const RS_MAX_ROOTS = 6;

// Cache generator polynomials for nroots = 2, 4, 6
const RS_GENS = new Map<number, Uint8Array>();
function getRsGen(nroots: number): Uint8Array {
  let gen = RS_GENS.get(nroots);
  if (gen) return gen;
  gen = new Uint8Array(nroots + 1);
  gen[0] = 1;
  for (let i = 0; i < nroots; i++) {
    const root = GF_EXP[(RS_FCR + i) % 255];
    for (let j = i + 1; j >= 1; j--) {
      gen[j] = gen[j] ^ gfMul(gen[j - 1], root);
    }
  }
  RS_GENS.set(nroots, gen);
  return gen;
}

/**
 * Systematic RS encoder (appends `nroots` parity bytes to `msg`).
 */
export function rsEncode(msg: Uint8Array, nroots = 6): Uint8Array {
  const gen = getRsGen(nroots);
  const out = new Uint8Array(msg.length + nroots);
  out.set(msg, 0);
  const rem = new Uint8Array(nroots);
  for (let i = 0; i < msg.length; i++) {
    const fb = msg[i] ^ rem[0];
    for (let j = 0; j < nroots - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], fb);
    }
    rem[nroots - 1] = gfMul(gen[nroots], fb);
  }
  out.set(rem, msg.length);
  return out;
}

/**
 * Systematic RS decoder for RS(255, 255 - nroots) shortened to `cw.length`.
 * Modifies `cw` in place. Returns number of corrected bytes, or -1 if uncorrectable.
 */
function rsDecode(cw: Uint8Array, nroots: number): number {
  const n = cw.length;
  if (n <= nroots || n > 255) return -1;

  // 1. Syndromes
  const syn = new Uint8Array(nroots);
  let hasErr = 0;
  for (let i = 0; i < nroots; i++) {
    const root = GF_EXP[(RS_FCR + i) % 255];
    let val = cw[0];
    for (let j = 1; j < n; j++) {
      val = cw[j] ^ gfMul(val, root);
    }
    syn[i] = val;
    hasErr |= val;
  }
  if (hasErr === 0) return 0;

  // 2. Berlekamp-Massey for error locator polynomial Lambda(x)
  let C = new Uint8Array(nroots + 1);
  let B = new Uint8Array(nroots + 1);
  C[0] = 1;
  B[0] = 1;
  let L = 0;
  let m = 1;
  let b = 1;
  for (let r = 0; r < nroots; r++) {
    let d = syn[r];
    for (let i = 1; i <= L; i++) {
      d ^= gfMul(C[i], syn[r - i]);
    }
    if (d === 0) {
      m++;
    } else {
      const T = new Uint8Array(C);
      const coef = gfMul(d, gfInv(b));
      for (let i = m; i <= nroots; i++) {
        C[i] ^= gfMul(coef, B[i - m]);
      }
      if (2 * L <= r) {
        L = r + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m++;
      }
    }
  }
  if (L === 0 || L * 2 > nroots) return -1;

  // 3. Chien search for error positions
  const errPos: number[] = [];
  const errLocInv: number[] = [];
  for (let pos = 0; pos < n; pos++) {
    // Polynomial evaluated at X_i^-1 = alpha^(-pos)
    const xInv = GF_EXP[(255 - (pos % 255)) % 255];
    let sum = C[0];
    let xPow = xInv;
    for (let i = 1; i <= L; i++) {
      sum ^= gfMul(C[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    if (sum === 0) {
      errPos.push(n - 1 - pos);
      errLocInv.push(xInv);
    }
  }
  if (errPos.length !== L) return -1;

  // 4. Error evaluator polynomial Omega(x) = S(x) * Lambda(x) mod x^nroots
  const omega = new Uint8Array(nroots);
  for (let i = 0; i < nroots; i++) {
    let acc = 0;
    for (let j = 0; j <= Math.min(i, L); j++) {
      acc ^= gfMul(syn[i - j], C[j]);
    }
    omega[i] = acc;
  }

  // 5. Forney algorithm for error magnitudes
  for (let k = 0; k < L; k++) {
    const xInv = errLocInv[k];
    const pos = errPos[k];
    // Evaluate Omega(xInv)
    let num = omega[0];
    let xPow = xInv;
    for (let i = 1; i < nroots; i++) {
      num ^= gfMul(omega[i], xPow);
      xPow = gfMul(xPow, xInv);
    }
    // Formal derivative Lambda'(xInv): odd terms only in char 2
    let den = 0;
    let xEven = 1;
    const xInv2 = gfMul(xInv, xInv);
    for (let i = 1; i <= L; i += 2) {
      den ^= gfMul(C[i], xEven);
      xEven = gfMul(xEven, xInv2);
    }
    if (den === 0) return -1;
    // Account for fcr offset: X_k^(1 - fcr)
    const xkLog = (255 - GF_LOG[xInv]) % 255;
    const fcrScale = GF_EXP[((1 - RS_FCR) * xkLog + 255 * RS_FCR) % 255];
    const mag = gfMul(gfMul(num, gfInv(den)), fcrScale);
    cw[pos] ^= mag;
  }

  // 6. Verify all syndromes are now zero
  for (let i = 0; i < nroots; i++) {
    const root = GF_EXP[(RS_FCR + i) % 255];
    let val = cw[0];
    for (let j = 1; j < n; j++) {
      val = cw[j] ^ gfMul(val, root);
    }
    if (val !== 0) return -1;
  }
  return L;
}

// ---------------------------------------------------------------------------
// CRC-16/X-25 (AVLC Frame Check Sequence)
// ---------------------------------------------------------------------------
function crc16X25(bytes: Uint8Array, len: number): number {
  let crc = 0xffff;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0x8408) : (crc >>> 1);
    }
  }
  return (crc ^ 0xffff) & 0xffff;
}

function popcount8(v: number): number {
  let c = 0;
  let x = v & 0xff;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// LFSR Scrambler / Descrambler (ICAO X^15 + X + 1)
// ---------------------------------------------------------------------------
function applyVdl2Scrambler(bits: Uint8Array, count: number): void {
  let lfsr = VDL2_LFSR_INIT;
  for (let i = 0; i < count; i++) {
    const fb = ((lfsr >>> 14) ^ lfsr) & 1;
    bits[i] ^= lfsr & 1;
    lfsr = ((lfsr >>> 1) | (fb << 14)) & 0x7fff;
  }
}

// ---------------------------------------------------------------------------
// De-interleave / Interleave helper for RS blocks (ICAO 249-byte blocks)
// ---------------------------------------------------------------------------
function vdl2RsParityLen(dataLen: number): number {
  if (dataLen <= 2) return 2;
  if (dataLen <= 30) return 4;
  return RS_MAX_ROOTS;
}

// ---------------------------------------------------------------------------
// HDLC Bit-Unstuffing & AVLC Frame Parsing
// ---------------------------------------------------------------------------
function extractHdlcFrames(data: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  let ones = 0;
  let inFrame = false;
  let curByte = 0;
  let curBit = 0;
  let buf: number[] = [];

  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    for (let b = 0; b < 8; b++) {
      const bit = (byte >>> b) & 1;
      if (bit === 1) {
        ones++;
        if (ones >= 7) {
          // Abort sequence
          inFrame = false;
          buf = [];
          curByte = 0;
          curBit = 0;
          continue;
        }
        if (inFrame) {
          curByte |= 1 << curBit;
          curBit++;
          if (curBit === 8) {
            buf.push(curByte);
            curByte = 0;
            curBit = 0;
          }
        }
      } else {
        if (ones === 6) {
          // HDLC Flag (0x7E)
          if (inFrame && buf.length >= 11) {
            frames.push(new Uint8Array(buf));
          }
          inFrame = true;
          buf = [];
          curByte = 0;
          curBit = 0;
        } else if (ones === 5) {
          // Bit-stuffing zero — discard
        } else if (inFrame) {
          curBit++;
          if (curBit === 8) {
            buf.push(curByte);
            curByte = 0;
            curBit = 0;
          }
        }
        ones = 0;
      }
    }
  }
  return frames;
}

function decodeAvlcAddr(bytes: Uint8Array, offset: number): {
  hex: string;
  isGround: boolean;
  isAir: boolean;
  cr: boolean;
} {
  // ICAO 4-byte LSB-first address encoding:
  // byte0: [a6..a0, cr/ea] ... 24-bit addr packed in bits 1..7 of each byte
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];
  const raw28 =
    ((b0 >>> 1) & 0x7f) |
    (((b1 >>> 1) & 0x7f) << 7) |
    (((b2 >>> 1) & 0x7f) << 14) |
    (((b3 >>> 1) & 0x7f) << 21);
  const typeNibble = (raw28 >>> 24) & 0x0f;
  const addr24 = raw28 & 0xffffff;
  const hex = addr24.toString(16).toUpperCase().padStart(6, '0');
  const isGround = typeNibble === 0x04 || typeNibble === 0x05;
  const isAir = typeNibble === 0x01;
  return { hex, isGround, isAir, cr: (b0 & 1) === 1 };
}

function decodeAcarsOverAvlc(payload: Uint8Array): {
  flight: string;
  tail: string;
  label: string;
  text: string;
} | null {
  // Look for SOH (0x01 with odd parity = 0x01) after optional 0xFF 0xFF
  let soh = -1;
  for (let i = 0; i < Math.min(4, payload.length); i++) {
    if ((payload[i] & 0x7f) === 0x01) {
      soh = i;
      break;
    }
  }
  if (soh < 0 || payload.length < soh + 13) return null;

  // Verify odd parity on header bytes
  let parityBad = 0;
  for (let i = soh + 1; i < Math.min(payload.length - 2, soh + 12); i++) {
    if ((popcount8(payload[i]) & 1) === 0) parityBad++;
  }
  if (parityBad > 2) return null;

  const sliceText = (start: number, end: number): string => {
    let s = '';
    for (let i = start; i < end && i < payload.length; i++) {
      const c = payload[i] & 0x7f;
      if (c === 0x03 || c === 0x17 || c === 0x7f) break;
      if (c >= 32 && c < 127) s += String.fromCharCode(c);
      else if (c === 10 || c === 13 || c === 9) s += ' ';
    }
    return s;
  };

  // ARINC 618 over AVLC layout:
  // soh+0: SOH (0x01), soh+1: mode ('2'), soh+2..+8: 7-char tail,
  // soh+9: ACK/NAK (0x15), soh+10..+11: 2-char label, soh+12: DBI ('1'),
  // soh+13: STX (0x02) [optional], then text body until ETX (0x03) / ETB (0x17).
  const rawTail = sliceText(soh + 2, soh + 9).trim();
  const tail = rawTail.replace(/^\.+/, '').trim() || 'N/A';
  const label = sliceText(soh + 10, soh + 12).trim() || '--';
  let bodyStart = soh + 13;
  const hasStx = bodyStart < payload.length && (payload[bodyStart] & 0x7f) === 0x02;
  if (hasStx) bodyStart++;

  let endIdx = payload.length;
  for (let i = bodyStart; i < payload.length; i++) {
    const c = payload[i] & 0x7f;
    if (c === 0x03 || c === 0x17) {
      endIdx = i;
      break;
    }
  }

  const rawBody = sliceText(bodyStart, endIdx).replace(/\s+/g, ' ').trim();
  let flight = tail;
  let text = rawBody || 'ACK (AVLC)';

  if (hasStx && rawBody.length >= 6) {
    const m = /^([A-Z0-9]{4})([A-Z0-9]{2,6})\s+(.*)$/.exec(rawBody);
    if (m && /[A-Z]/.test(m[2]) && /\d/.test(m[2])) {
      flight = m[2].trim();
      text = `[${m[1]}] ${m[3].trim()}`.trim();
    } else {
      const c = /^([A-Z0-9]{4})([A-Z]{2,3}\d{1,4}[A-Z]?)(.*)$/.exec(rawBody);
      if (c) {
        flight = c[2].trim();
        text = c[3].trim() ? `[${c[1]}] ${c[3].trim()}` : `[${c[1]}]`;
      }
    }
  }
  return { flight, tail, label, text };
}

function decodeXidSummary(payload: Uint8Array): string {
  // Scan for readable 4-letter ICAO airport identifier or printable ground-station info
  let ascii = '';
  for (let i = 0; i < payload.length; i++) {
    const c = payload[i];
    if (c >= 65 && c <= 90) ascii += String.fromCharCode(c);
    else if (c >= 48 && c <= 57) ascii += String.fromCharCode(c);
    else ascii += ' ';
  }
  const tokens = ascii.trim().split(/\s+/).filter((t) => t.length >= 4 && /^[A-Z]{4}$/.test(t));
  if (tokens.length > 0) {
    return `XID · Station ${tokens[0]}`;
  }
  return `XID (${payload.length} o)`;
}

function parseAvlcFrame(frame: Uint8Array, freqLabel: string, freqSkewHz: number): AcarsMessage | null {
  if (frame.length < 11) return null;
  const payloadLen = frame.length - 2;
  const calc = crc16X25(frame, payloadLen);
  const fcs = frame[payloadLen] | (frame[payloadLen + 1] << 8);
  if (calc !== fcs) return null;

  const dst = decodeAvlcAddr(frame, 0);
  const src = decodeAvlcAddr(frame, 4);
  const ctrl = frame[8];
  const info = frame.subarray(9, payloadLen);

  let frameType = 'AVLC';
  if ((ctrl & 1) === 0) frameType = 'I';
  else if ((ctrl & 3) === 1) {
    const s = (ctrl >>> 2) & 3;
    frameType = s === 0 ? 'RR' : s === 1 ? 'RNR' : s === 2 ? 'REJ' : 'SREJ';
  } else {
    const u = ctrl & 0xef;
    if (u === 0xaf) frameType = 'XID';
    else if (u === 0x03) frameType = 'UI';
    else if (u === 0x2f) frameType = 'SABM';
    else if (u === 0x63) frameType = 'UA';
    else if (u === 0x0f) frameType = 'DM';
    else if (u === 0x43) frameType = 'DISC';
  }

  const skewStr = Math.abs(freqSkewHz) >= 50 ? ` ${freqSkewHz >= 0 ? '+' : ''}${Math.round(freqSkewHz)} Hz` : '';
  const freqInfo = `${freqLabel}${skewStr}`;
  const ts = new Date().toLocaleTimeString('fr-FR');
  const id = `vdl2-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  // Check for ACARS-over-AVLC inside Information frame (ISO 8208 / 0xFF 0xFF 0x01)
  if (info.length >= 13 && (frameType === 'I' || frameType === 'UI')) {
    const acars = decodeAcarsOverAvlc(info);
    if (acars) {
      return {
        id,
        timestamp: ts,
        mode: 'VDL2',
        flight: acars.flight,
        tail: `${acars.tail} · ${src.hex}`,
        label: acars.label,
        text: acars.text,
        freqInfo,
      };
    }
  }

  const srcTag = src.isGround ? `GS:${src.hex}` : src.hex;
  const dstTag = dst.isGround ? `GS:${dst.hex}` : dst.hex;
  const text =
    frameType === 'XID'
      ? decodeXidSummary(info)
      : info.length > 0
      ? `${frameType} → ${dstTag} (${info.length} o)`
      : `${frameType} → ${dstTag}`;

  return {
    id,
    timestamp: ts,
    mode: 'VDL2',
    flight: srcTag,
    tail: dstTag,
    label: frameType,
    text,
    freqInfo,
  };
}

// ---------------------------------------------------------------------------
// Compact RRC matched filter (alpha = 0.6, span = 4 symbols, 4 sps = 17 taps)
// ---------------------------------------------------------------------------
function designRrcTaps(sps: number, spanSymbols: number, alpha: number): Float32Array {
  const half = Math.floor((sps * spanSymbols) / 2);
  const taps = new Float32Array(half * 2 + 1);
  let energy = 0;
  for (let i = -half; i <= half; i++) {
    const t = i / sps;
    let h: number;
    if (Math.abs(t) < 1e-8) {
      h = 1 - alpha + (4 * alpha) / Math.PI;
    } else if (Math.abs(Math.abs(t) - 1 / (4 * alpha)) < 1e-6) {
      h =
        (alpha / Math.SQRT2) *
        ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) +
          (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
    } else {
      const piT = Math.PI * t;
      const num = Math.sin(piT * (1 - alpha)) + 4 * alpha * t * Math.cos(piT * (1 + alpha));
      const den = piT * (1 - Math.pow(4 * alpha * t, 2));
      h = num / den;
    }
    taps[i + half] = h;
    energy += h * h;
  }
  const scale = 1 / Math.sqrt(energy);
  for (let i = 0; i < taps.length; i++) taps[i] *= scale;
  return taps;
}

const RRC_TAPS = designRrcTaps(VDL2_SPS, 4, 0.6); // 17 taps

interface LpfBq {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designVdl2Lpf(sampleRateHz: number, cutoffHz: number, q: number): LpfBq {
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

// ---------------------------------------------------------------------------
// Public Vdl2Decoder class (real-time I/Q, optimized for Core i3-2120)
// ---------------------------------------------------------------------------
export interface Vdl2ProcessResult {
  messages: AcarsMessage[];
  locked: boolean;
  snrDb: number;
  freqSkewHz: number;
  constellation: Float32Array;
}

export class Vdl2Decoder {
  private ncoRe = 1;
  private ncoIm = 0;
  private dCos = 1;
  private dSin = 0;
  private lastOffsetKey = '';
  private sumI = 0;
  private sumQ = 0;
  private midCount = 0;
  private lastMidRate = 128_000;
  private bq1: LpfBq = designVdl2Lpf(128_000, 14_500, 0.5411961);
  private bq2: LpfBq = designVdl2Lpf(128_000, 14_500, 1.306563);
  private r1x1 = 0; private r1x2 = 0; private r1y1 = 0; private r1y2 = 0;
  private r2x1 = 0; private r2x2 = 0; private r2y1 = 0; private r2y2 = 0;
  private i1x1 = 0; private i1x2 = 0; private i1y1 = 0; private i1y2 = 0;
  private i2x1 = 0; private i2x2 = 0; private i2y1 = 0; private i2y2 = 0;
  private basePhase = 0;
  private dcI = 0;
  private dcQ = 0;
  private dcInit = false;
  private noisePwr = 1e-4;
  private noisePwrInit = false;
  private gateActiveUntil = 0;

  // RRC FIR delay lines (length 17)
  private rrcRe = new Float32Array(RRC_TAPS.length);
  private rrcIm = new Float32Array(RRC_TAPS.length);
  private rrcPos = 0;

  // Sliding differential sample ring for UW correlation (17 symbols * 4 sps)
  private diffRe = new Float32Array(17 * VDL2_SPS);
  private diffIm = new Float32Array(17 * VDL2_SPS);
  private diffMag = new Float32Array(17 * VDL2_SPS);
  private prevSymRe = new Float32Array(VDL2_SPS);
  private prevSymIm = new Float32Array(VDL2_SPS);
  private spsPhase = 0;
  private diffIdx = 0;

  // Raw pre-RRC baseband ring (for zero-ISI frequency-corrected burst matched filtering)
  private rawHistRe = new Float32Array(32);
  private rawHistIm = new Float32Array(32);
  private rawHistIdx = 0;
  private acqPending = false;
  private acqBestCorr = 0;
  private acqBestPhase = 0;
  private acqBestSkewRad = 0;
  private acqBestAge = 0;
  private acqWait = 0;

  // Burst-mode frequency-corrected RRC state
  private burstNcoRe = 1;
  private burstNcoIm = 0;
  private burstDCos = 1;
  private burstDSin = 0;
  private bRrcRe = new Float32Array(RRC_TAPS.length);
  private bRrcIm = new Float32Array(RRC_TAPS.length);
  private bRrcPos = 0;

  // Reusable baseband scratch buffers (avoid per-chunk allocations)
  private baseReBuf = new Float32Array(4096);
  private baseImBuf = new Float32Array(4096);

  // Active burst capture state
  private inBurst = false;
  private burstPhase = 0;
  private burstSkewRad = 0;
  private burstSkewHz = 0;
  private burstBits: Uint8Array = new Uint8Array(24_000);
  private burstBitLen = 0;
  private burstTargetBits = 25;
  private burstDataLen = 0;
  private burstHeaderParsed = false;
  private burstPrevSymRe = 1;
  private burstPrevSymIm = 0;

  // Telemetry
  private constellation = new Float32Array(128);
  private constPos = 0;
  private lockUntil = 0;
  private lastSnrDb = 0;
  private lastSkewHz = 0;
  private recentSigs = new Map<string, number>();

  reset(): void {
    this.r1x1 = this.r1x2 = this.r1y1 = this.r1y2 = 0;
    this.r2x1 = this.r2x2 = this.r2y1 = this.r2y2 = 0;
    this.i1x1 = this.i1x2 = this.i1y1 = this.i1y2 = 0;
    this.i2x1 = this.i2x2 = this.i2y1 = this.i2y2 = 0;
    this.sumI = this.sumQ = 0;
    this.midCount = 0;
    this.basePhase = 0;
    this.dcI = 0;
    this.dcQ = 0;
    this.dcInit = false;
    this.noisePwr = 1e-4;
    this.noisePwrInit = false;
    this.gateActiveUntil = 0;
    this.rrcRe.fill(0);
    this.rrcIm.fill(0);
    this.rrcPos = 0;
    this.diffRe.fill(0);
    this.diffIm.fill(0);
    this.diffMag.fill(0);
    this.prevSymRe.fill(0);
    this.prevSymIm.fill(0);
    this.rawHistRe.fill(0);
    this.rawHistIm.fill(0);
    this.rawHistIdx = 0;
    this.bRrcRe.fill(0);
    this.bRrcIm.fill(0);
    this.bRrcPos = 0;
    this.burstNcoRe = 1;
    this.burstNcoIm = 0;
    this.acqPending = false;
    this.acqWait = 0;
    this.inBurst = false;
    this.burstBitLen = 0;
    this.burstHeaderParsed = false;
    this.constellation.fill(0);
    this.constPos = 0;
    this.lockUntil = 0;
    this.lastSnrDb = 0;
    this.lastSkewHz = 0;
    this.recentSigs.clear();
  }

  private pushConstellation(re: number, im: number): void {
    const mag = Math.sqrt(re * re + im * im) + 1e-9;
    const idx = (this.constPos & 63) * 2;
    this.constellation[idx] = Math.max(-1.2, Math.min(1.2, re / mag));
    this.constellation[idx + 1] = Math.max(-1.2, Math.min(1.2, im / mag));
    this.constPos++;
  }

  private finishBurst(freqLabel: string): AcarsMessage[] {
    this.inBurst = false;
    const dataLen = this.burstDataLen;
    if (!this.burstHeaderParsed || dataLen < 6) return [];

    // Descramble header (25 bits) + payload + RS parity bytes
    const totalPayloadBits = this.burstBitLen - 25;
    const payloadBytes = new Uint8Array(Math.floor(totalPayloadBits / 8));
    // Re-descramble from bit 0 cleanly using a copy
    const allBits = new Uint8Array(this.burstBitLen);
    allBits.set(this.burstBits.subarray(0, this.burstBitLen));
    applyVdl2Scrambler(allBits, this.burstBitLen);

    for (let i = 0; i < payloadBytes.length; i++) {
      let b = 0;
      const base = 25 + i * 8;
      for (let k = 0; k < 8; k++) {
        b |= allBits[base + k] << k;
      }
      payloadBytes[i] = b;
    }

    // De-interleave & Reed-Solomon decode ICAO 249-byte blocks
    const numBlocks = Math.ceil(dataLen / 249);
    const blockDataLens: number[] = [];
    const blockParLens: number[] = [];
    let rem = dataLen;
    let totalExpected = 0;
    for (let b = 0; b < numBlocks; b++) {
      const k = Math.min(249, rem);
      const p = vdl2RsParityLen(k);
      blockDataLens.push(k);
      blockParLens.push(p);
      totalExpected += k + p;
      rem -= k;
    }
    if (payloadBytes.length < totalExpected) return [];

    const outData = new Uint8Array(dataLen);
    let outPos = 0;
    for (let b = 0; b < numBlocks; b++) {
      const k = blockDataLens[b];
      const p = blockParLens[b];
      const cw = new Uint8Array(k + p);
      // De-interleave column b across data bytes then parity bytes
      for (let i = 0; i < k; i++) {
        cw[i] = payloadBytes[i * numBlocks + b];
      }
      for (let i = 0; i < p; i++) {
        cw[k + i] = payloadBytes[dataLen + i * numBlocks + b];
      }
      const corrected = rsDecode(cw, p);
      if (corrected < 0) return [];
      outData.set(cw.subarray(0, k), outPos);
      outPos += k;
    }

    // Extract HDLC frames and validate AVLC CRC-16/X-25
    const hdlcFrames = extractHdlcFrames(outData);
    const msgs: AcarsMessage[] = [];
    const now = Date.now();
    if (this.recentSigs.size > 100) {
      for (const [k, ts] of this.recentSigs) {
        if (now - ts > 5000) this.recentSigs.delete(k);
      }
    }
    for (const f of hdlcFrames) {
      const m = parseAvlcFrame(f, freqLabel, this.burstSkewHz);
      if (!m) continue;
      const sig = `${m.flight}|${m.tail}|${m.label}|${m.text}`;
      const prev = this.recentSigs.get(sig);
      if (prev !== undefined && now - prev < 1000) continue;
      this.recentSigs.set(sig, now);
      msgs.push(m);
    }
    if (msgs.length > 0) {
      this.lockUntil = now + 2200;
      this.lastSkewHz = this.burstSkewHz;
    }
    return msgs;
  }

  private pushBurstRaw(re: number, im: number): { mfRe: number; mfIm: number } {
    const dr = re * this.burstNcoRe - im * this.burstNcoIm;
    const di = re * this.burstNcoIm + im * this.burstNcoRe;
    const nr = this.burstNcoRe * this.burstDCos - this.burstNcoIm * this.burstDSin;
    const ni = this.burstNcoRe * this.burstDSin + this.burstNcoIm * this.burstDCos;
    this.burstNcoRe = nr;
    this.burstNcoIm = ni;

    const tapLen = RRC_TAPS.length;
    this.bRrcRe[this.bRrcPos] = dr;
    this.bRrcIm[this.bRrcPos] = di;
    let mfRe = 0;
    let mfIm = 0;
    let p = this.bRrcPos;
    for (let t = 0; t < tapLen; t++) {
      const w = RRC_TAPS[t];
      mfRe += this.bRrcRe[p] * w;
      mfIm += this.bRrcIm[p] * w;
      p = p === 0 ? tapLen - 1 : p - 1;
    }
    this.bRrcPos++;
    if (this.bRrcPos >= tapLen) this.bRrcPos = 0;
    return { mfRe, mfIm };
  }

  private processBaseSample(sRe: number, sIm: number, freqLabel: string, outMsgs: AcarsMessage[]): void {
    // Save raw pre-RRC sample into ring (used to warm up frequency-corrected burst RRC seamlessly)
    this.rawHistRe[this.rawHistIdx] = sRe;
    this.rawHistIm[this.rawHistIdx] = sIm;
    this.rawHistIdx = (this.rawHistIdx + 1) & 31;

    // 1. Wideband 17-tap RRC matched filter for acquisition
    const tapLen = RRC_TAPS.length;
    this.rrcRe[this.rrcPos] = sRe;
    this.rrcIm[this.rrcPos] = sIm;
    let mfRe = 0;
    let mfIm = 0;
    let p = this.rrcPos;
    for (let t = 0; t < tapLen; t++) {
      const w = RRC_TAPS[t];
      mfRe += this.rrcRe[p] * w;
      mfIm += this.rrcIm[p] * w;
      p = p === 0 ? tapLen - 1 : p - 1;
    }
    this.rrcPos++;
    if (this.rrcPos >= tapLen) this.rrcPos = 0;

    // 2. Differential sample spaced by 1 symbol (VDL2_SPS = 4)
    const ph = this.spsPhase;
    this.spsPhase = (ph + 1) & 3;
    const pRe = this.prevSymRe[ph];
    const pIm = this.prevSymIm[ph];
    this.prevSymRe[ph] = mfRe;
    this.prevSymIm[ph] = mfIm;

    const dRe = mfRe * pRe + mfIm * pIm;
    const dIm = mfIm * pRe - mfRe * pIm;
    const dMag = Math.sqrt(dRe * dRe + dIm * dIm);

    const ringLen = this.diffRe.length;
    this.diffRe[this.diffIdx] = dRe;
    this.diffIm[this.diffIdx] = dIm;
    this.diffMag[this.diffIdx] = dMag;
    this.diffIdx++;
    if (this.diffIdx >= ringLen) this.diffIdx = 0;

    if (!this.inBurst) {
      // Check 16-symbol complex differential Unique Word correlation at current phase `ph`
      let corrRe = 0;
      let corrIm = 0;
      let magSum = 0;
      for (let k = 0; k < 16; k++) {
        let idx = this.diffIdx - 1 - (15 - k) * VDL2_SPS;
        while (idx < 0) idx += ringLen;
        const sr = this.diffRe[idx];
        const si = this.diffIm[idx];
        const ur = UW_CONJ_RE[k];
        const ui = UW_CONJ_IM[k];
        corrRe += sr * ur - si * ui;
        corrIm += sr * ui + si * ur;
        magSum += this.diffMag[idx];
      }
      const normCorr = magSum > 1e-8 ? Math.sqrt(corrRe * corrRe + corrIm * corrIm) / magSum : 0;
      if (this.acqPending) this.acqBestAge++;
      if (normCorr >= 0.76) {
        if (!this.acqPending || normCorr > this.acqBestCorr) {
          this.acqBestCorr = normCorr;
          this.acqBestPhase = ph;
          this.acqBestSkewRad = Math.atan2(corrIm, corrRe);
          this.acqBestAge = 0;
          if (!this.acqPending) {
            this.acqPending = true;
            this.acqWait = VDL2_SPS - 1;
            return;
          }
        }
      }
      if (this.acqPending) {
        this.acqWait--;
        if (this.acqWait <= 0) {
          this.acqPending = false;
          this.inBurst = true;
          this.burstPhase = this.acqBestPhase;
          this.burstSkewRad = this.acqBestSkewRad;
          this.burstSkewHz = (this.burstSkewRad * VDL2_SYM_RATE) / (2 * Math.PI);
          this.burstBitLen = 0;
          this.burstHeaderParsed = false;
          this.burstTargetBits = 25;
          this.burstDataLen = 0;

          // Configure per-sample frequency derotator (-burstSkewHz) for zero-ISI RRC matching
          const perSampleStep = -this.burstSkewRad / VDL2_SPS;
          this.burstDCos = Math.cos(perSampleStep);
          this.burstDSin = Math.sin(perSampleStep);
          this.burstNcoRe = 1;
          this.burstNcoIm = 0;
          this.bRrcRe.fill(0);
          this.bRrcIm.fill(0);
          this.bRrcPos = 0;

          // Replay last (tapLen + acqBestAge) raw samples so burst RRC is fully warmed up at the exact UW peak
          const totalReplay = Math.min(31, tapLen + this.acqBestAge);
          let peakMfRe = 0;
          let peakMfIm = 0;
          for (let back = totalReplay; back >= 0; back--) {
            const hIdx = (this.rawHistIdx - 1 - back) & 31;
            const out = this.pushBurstRaw(this.rawHistRe[hIdx], this.rawHistIm[hIdx]);
            if (back === this.acqBestAge) {
              peakMfRe = out.mfRe;
              peakMfIm = out.mfIm;
            }
          }
          this.burstPrevSymRe = peakMfRe;
          this.burstPrevSymIm = peakMfIm;
        }
      }
      return;
    }

    // Active burst: feed raw sample through frequency-corrected NCO + RRC matched filter
    const mf = this.pushBurstRaw(sRe, sIm);
    // Keep NCO amplitude strictly unit length
    if (ph === this.burstPhase) {
      const inv = 1.5 - 0.5 * (this.burstNcoRe * this.burstNcoRe + this.burstNcoIm * this.burstNcoIm);
      this.burstNcoRe *= inv;
      this.burstNcoIm *= inv;
    } else {
      return;
    }

    // Residual phase error after coarse pre-RRC derotation is now near zero!
    const rotRe = mf.mfRe * this.burstPrevSymRe + mf.mfIm * this.burstPrevSymIm;
    const rotIm = mf.mfIm * this.burstPrevSymRe - mf.mfRe * this.burstPrevSymIm;
    this.burstPrevSymRe = mf.mfRe;
    this.burstPrevSymIm = mf.mfIm;
    this.pushConstellation(rotRe, rotIm);

    const ang = Math.atan2(rotIm, rotRe);
    const rawStep = (ang * 4) / Math.PI;
    const symPhaseIdx = ((Math.round(rawStep) % 8) + 8) & 7;

    // Gentle decision-directed fine frequency trim
    const phaseErr = ((rawStep - Math.round(rawStep)) * Math.PI) / 4;
    const deltaStep = Math.max(-0.02, Math.min(0.02, -phaseErr * 0.015));
    if (deltaStep !== 0) {
      const cd = Math.cos(deltaStep);
      const sd = Math.sin(deltaStep);
      const ndc = this.burstDCos * cd - this.burstDSin * sd;
      const nds = this.burstDCos * sd + this.burstDSin * cd;
      this.burstDCos = ndc;
      this.burstDSin = nds;
    }

    const grayBits = PHASE_TO_GRAY_BITS[symPhaseIdx];
    for (let k = 0; k < 3; k++) {
      if (this.burstBitLen < this.burstBits.length) {
        this.burstBits[this.burstBitLen++] = (grayBits >>> k) & 1;
      }
    }

    // Parse 25-bit header once available
    if (!this.burstHeaderParsed && this.burstBitLen >= 25) {
      const hdrBits = new Uint8Array(25);
      hdrBits.set(this.burstBits.subarray(0, 25));
      applyVdl2Scrambler(hdrBits, 25);
      let hdr25 = 0;
      for (let i = 0; i < 25; i++) hdr25 |= hdrBits[i] << i;
      const hdr = decodeVdl2Header25(hdr25);
      if (!hdr) {
        this.inBurst = false;
        return;
      }
      this.burstHeaderParsed = true;
      this.burstDataLen = hdr.lengthBytes;
      // Do NOT assert UI lock until RS(255,249) + CRC-16/X-25 pass in finishBurst (prevents noise false-locks)
      const numBlocks = Math.ceil(hdr.lengthBytes / 249);
      let totalBytes = 0;
      let rem = hdr.lengthBytes;
      for (let b = 0; b < numBlocks; b++) {
        const k = Math.min(249, rem);
        totalBytes += k + vdl2RsParityLen(k);
        rem -= k;
      }
      this.burstTargetBits = 25 + totalBytes * 8;
      if (this.burstTargetBits > this.burstBits.length) {
        this.inBurst = false;
        return;
      }
    }

    if (this.burstHeaderParsed && this.burstBitLen >= this.burstTargetBits) {
      const decoded = this.finishBurst(freqLabel);
      for (let i = 0; i < decoded.length; i++) outMsgs.push(decoded[i]);
    }
  }

  processIq(
    iq: Float32Array,
    sampleRateHz: number,
    centerFreqHz: number,
    tuneFreqHz: number
  ): Vdl2ProcessResult {
    const numIq = (iq.length / 2) | 0;
    const msgs: AcarsMessage[] = [];
    if (numIq === 0) {
      return {
        messages: msgs,
        locked: Date.now() < this.lockUntil,
        snrDb: this.lastSnrDb,
        freqSkewHz: this.lastSkewHz,
        constellation: this.constellation,
      };
    }

    const freqLabel = `${(tuneFreqHz / 1_000_000).toFixed(3)} MHz`;
    const offsetHz = tuneFreqHz - centerFreqHz;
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
      this.inBurst = false;
      this.acqPending = false;
      this.dcI = 0;
      this.dcQ = 0;
      this.dcInit = false;
      this.noisePwr = 1e-4;
      this.noisePwrInit = false;
      this.gateActiveUntil = 0;
    }

    const midStep = sampleRateHz >= 256_000 ? Math.max(1, Math.floor(sampleRateHz / 128_000)) : 1;
    const invMidStep = 1 / midStep;
    const midRate = sampleRateHz / midStep;
    if (Math.abs(midRate - this.lastMidRate) > 10) {
      this.lastMidRate = midRate;
      this.bq1 = designVdl2Lpf(midRate, 14_500, 0.5411961);
      this.bq2 = designVdl2Lpf(midRate, 14_500, 1.306563);
    }

    const estBaseLen = Math.ceil((numIq * VDL2_BASE_RATE) / sampleRateHz) + 16;
    if (this.baseReBuf.length < estBaseLen) {
      this.baseReBuf = new Float32Array(estBaseLen * 2);
      this.baseImBuf = new Float32Array(estBaseLen * 2);
    }
    const baseReBuf = this.baseReBuf;
    const baseImBuf = this.baseImBuf;
    let baseCount = 0;

    const b10 = this.bq1.b0, b11 = this.bq1.b1, b12 = this.bq1.b2, a11 = this.bq1.a1, a12 = this.bq1.a2;
    const b20 = this.bq2.b0, b21 = this.bq2.b1, b22 = this.bq2.b2, a21 = this.bq2.a1, a22 = this.bq2.a2;
    let r1x1 = this.r1x1, r1x2 = this.r1x2, r1y1 = this.r1y1, r1y2 = this.r1y2;
    let r2x1 = this.r2x1, r2x2 = this.r2x2, r2y1 = this.r2y1, r2y2 = this.r2y2;
    let i1x1 = this.i1x1, i1x2 = this.i1x2, i1y1 = this.i1y1, i1y2 = this.i1y2;
    let i2x1 = this.i2x1, i2x2 = this.i2x2, i2y1 = this.i2y1, i2y2 = this.i2y2;
    const dCos = this.dCos;
    const dSin = this.dSin;
    let ncoRe = this.ncoRe;
    let ncoIm = this.ncoIm;
    let sumI = this.sumI;
    let sumQ = this.sumQ;
    let midCount = this.midCount;
    let basePhase = this.basePhase;
    let dcI = this.dcI;
    let dcQ = this.dcQ;
    let dcInit = this.dcInit;
    const now = Date.now();
    let pwrSum = 0;
    let winSum = 0;
    let winCount = 0;
    let peakWinPwr = 0;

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
        const rawRe = sumI * invMidStep;
        const rawIm = sumQ * invMidStep;
        sumI = 0;
        sumQ = 0;

        if (!dcInit) {
          dcI = rawRe;
          dcQ = rawIm;
          dcInit = true;
        } else {
          // Fast-enough DC blocker (~52 ms tau at 128 kHz) kills RTL-SDR center spike without distorting zero-mean D8PSK
          dcI += 0.00015 * (rawRe - dcI);
          dcQ += 0.00015 * (rawIm - dcQ);
        }
        const xRe = rawRe - dcI;
        const xIm = rawIm - dcQ;

        const r1 = b10 * xRe + b11 * r1x1 + b12 * r1x2 - a11 * r1y1 - a12 * r1y2;
        r1x2 = r1x1; r1x1 = xRe; r1y2 = r1y1; r1y1 = r1;
        const fRe = b20 * r1 + b21 * r2x1 + b22 * r2x2 - a21 * r2y1 - a22 * r2y2;
        r2x2 = r2x1; r2x1 = r1; r2y2 = r2y1; r2y1 = fRe;

        const i1 = b10 * xIm + b11 * i1x1 + b12 * i1x2 - a11 * i1y1 - a12 * i1y2;
        i1x2 = i1x1; i1x1 = xIm; i1y2 = i1y1; i1y1 = i1;
        const fIm = b20 * i1 + b21 * i2x1 + b22 * i2x2 - a21 * i2y1 - a22 * i2y2;
        i2x2 = i2x1; i2x1 = i1; i2y2 = i2y1; i2y1 = fIm;

        basePhase += VDL2_BASE_RATE;
        if (basePhase >= midRate) {
          basePhase -= midRate;
          const p = fRe * fRe + fIm * fIm;
          pwrSum += p;
          winSum += p;
          winCount++;
          if (winCount === 64) {
            const wp = winSum * (1 / 64);
            if (wp > peakWinPwr) peakWinPwr = wp;
            winSum = 0;
            winCount = 0;
          }
          baseReBuf[baseCount] = fRe;
          baseImBuf[baseCount] = fIm;
          baseCount++;
        }
      }
    }
    if (winCount >= 16) {
      const wp = winSum / winCount;
      if (wp > peakWinPwr) peakWinPwr = wp;
    }

    this.r1x1 = r1x1; this.r1x2 = r1x2; this.r1y1 = r1y1; this.r1y2 = r1y2;
    this.r2x1 = r2x1; this.r2x2 = r2x2; this.r2y1 = r2y1; this.r2y2 = r2y2;
    this.i1x1 = i1x1; this.i1x2 = i1x2; this.i1y1 = i1y1; this.i1y2 = i1y2;
    this.i2x1 = i2x1; this.i2x2 = i2x2; this.i2y1 = i2y1; this.i2y2 = i2y2;
    this.ncoRe = ncoRe;
    this.ncoIm = ncoIm;
    this.sumI = sumI;
    this.sumQ = sumQ;
    this.midCount = midCount;
    this.basePhase = basePhase;
    this.dcI = dcI;
    this.dcQ = dcQ;
    this.dcInit = dcInit;

    if (baseCount > 0) {
      const meanPwr = pwrSum / baseCount;
      if (!this.noisePwrInit && meanPwr > 1e-10) {
        this.noisePwr = meanPwr;
        this.noisePwrInit = true;
      } else if (!this.inBurst && meanPwr > 1e-10) {
        if (meanPwr < this.noisePwr) {
          this.noisePwr += 0.25 * (meanPwr - this.noisePwr);
        } else if (meanPwr < this.noisePwr * 2.2) {
          this.noisePwr += 0.06 * (meanPwr - this.noisePwr);
        }
      }
      const snrDb = Math.max(0, Math.round(10 * Math.log10(Math.max(meanPwr, peakWinPwr) / Math.max(1e-12, this.noisePwr))));
      this.lastSnrDb = snrDb;
      // Open D8PSK UW correlator on any 1.5 ms burst rising >= +3.2 dB above true chunk floor
      // (so even a 2 ms UW at the very end of a 16 ms chunk is never clipped or skipped!)
      if (this.inBurst || this.acqPending || peakWinPwr > Math.max(1e-7, this.noisePwr * 2.1)) {
        this.gateActiveUntil = now + 260;
      }
      if (now <= this.gateActiveUntil) {
        for (let i = 0; i < baseCount; i++) {
          this.processBaseSample(baseReBuf[i], baseImBuf[i], freqLabel, msgs);
        }
      }
    }

    const locked = now < this.lockUntil;
    return {
      messages: msgs,
      locked,
      snrDb: this.lastSnrDb,
      freqSkewHz: locked ? this.lastSkewHz : 0,
      constellation: this.constellation,
    };
  }
}

// ---------------------------------------------------------------------------
// Unit-test helper: build a real ICAO-spec VDL2 I/Q burst for round-trip tests
// ---------------------------------------------------------------------------
function hdlcBitStuff(data: Uint8Array): Uint8Array {
  const bits: number[] = [];
  const pushFlag = () => {
    const flag = 0x7e;
    for (let b = 0; b < 8; b++) bits.push((flag >>> b) & 1);
  };
  pushFlag();
  let ones = 0;
  for (let i = 0; i < data.length; i++) {
    for (let b = 0; b < 8; b++) {
      const bit = (data[i] >>> b) & 1;
      bits.push(bit);
      if (bit === 1) {
        ones++;
        if (ones === 5) {
          bits.push(0);
          ones = 0;
        }
      } else {
        ones = 0;
      }
    }
  }
  pushFlag();
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >>> 3] |= 1 << (i & 7);
  }
  return out;
}

export function encodeAvlcAddress(addr24: number, typeNibble: number, cr: boolean): number[] {
  const raw28 = ((typeNibble & 0x0f) << 24) | (addr24 & 0xffffff);
  return [
    (((raw28 & 0x7f) << 1) | (cr ? 1 : 0)) & 0xff,
    (((raw28 >>> 7) & 0x7f) << 1) & 0xff,
    (((raw28 >>> 14) & 0x7f) << 1) & 0xff,
    (((raw28 >>> 21) & 0x7f) << 1) & 0xff,
  ];
}

export function synthesizeVdl2BurstIq(
  srcIcaoHex: string,
  dstIcaoHex: string,
  acarsPayload: { tail: string; label: string; text: string },
  sampleRateHz: number,
  offsetHz: number,
  ampLinear = 0.05,
  corruptPayloadByteIndices: number[] = []
): Float32Array {
  const oddP = (c: number) => {
    let x = c & 0x7f;
    let ones = 0;
    for (let i = 0; i < 7; i++) ones += (x >>> i) & 1;
    return ones % 2 === 0 ? x | 0x80 : x;
  };
  const acarsBytes = [
    0xff, 0xff, 0x01, oddP(0x32),
    ...acarsPayload.tail.padEnd(7, ' ').slice(0, 7).split('').map((c) => oddP(c.charCodeAt(0))),
    oddP(0x15),
    ...acarsPayload.label.padEnd(2, ' ').slice(0, 2).split('').map((c) => oddP(c.charCodeAt(0))),
    oddP(0x31), oddP(0x02),
    ...acarsPayload.text.split('').map((c) => oddP(c.charCodeAt(0))),
    oddP(0x03),
  ];
  const srcAddr = encodeAvlcAddress(parseInt(srcIcaoHex, 16), 1, false);
  const dstAddr = encodeAvlcAddress(parseInt(dstIcaoHex, 16), 4, true);
  const avlcBody = new Uint8Array([...dstAddr, ...srcAddr, 0x00, ...acarsBytes]);
  const fcs = crc16X25(avlcBody, avlcBody.length);
  const avlcFull = new Uint8Array(avlcBody.length + 2);
  avlcFull.set(avlcBody, 0);
  avlcFull[avlcBody.length] = fcs & 0xff;
  avlcFull[avlcBody.length + 1] = (fcs >>> 8) & 0xff;

  const hdlc = hdlcBitStuff(avlcFull);
  const pLen = vdl2RsParityLen(hdlc.length);
  const rsBlock = rsEncode(hdlc, pLen);
  for (const idx of corruptPayloadByteIndices) {
    if (idx >= 0 && idx < rsBlock.length) rsBlock[idx] ^= 0x5a;
  }

  const hdr25 = encodeVdl2Header25(hdlc.length * 8, 0);
  const scrambledBits = new Uint8Array(25 + rsBlock.length * 8);
  for (let i = 0; i < 25; i++) scrambledBits[i] = (hdr25 >>> i) & 1;
  for (let i = 0; i < rsBlock.length; i++) {
    for (let b = 0; b < 8; b++) scrambledBits[25 + i * 8 + b] = (rsBlock[i] >>> b) & 1;
  }
  applyVdl2Scrambler(scrambledBits, scrambledBits.length);

  // Pad to multiple of 3 bits
  const padLen = Math.ceil(scrambledBits.length / 3) * 3;
  const padded = new Uint8Array(padLen);
  padded.set(scrambledBits, 0);

  // Build symbol stream: 6 alternating ramp symbols + 16 UW + data symbols + 2 tail
  const syms: number[] = [0, 4, 0, 4, 0, 4];
  for (let i = 0; i < 16; i++) syms.push(UW_PHASES[i]);
  for (let i = 0; i < padLen; i += 3) {
    const g = padded[i] | (padded[i + 1] << 1) | (padded[i + 2] << 2);
    syms.push(GRAY_BITS_TO_PHASE[g]);
  }
  syms.push(0, 0);

  // Convert differential phase indices to absolute constellation symbols
  const absRe = new Float32Array(syms.length + 1);
  const absIm = new Float32Array(syms.length + 1);
  let phaseIdx = 0;
  absRe[0] = 1;
  absIm[0] = 0;
  for (let i = 0; i < syms.length; i++) {
    phaseIdx = (phaseIdx + syms[i]) & 7;
    const ang = (phaseIdx * Math.PI) / 4;
    absRe[i + 1] = Math.cos(ang);
    absIm[i + 1] = Math.sin(ang);
  }

  // Pulse-shape at sampleRateHz via RRC interpolation
  const spsOut = sampleRateHz / VDL2_SYM_RATE;
  const preS = Math.floor(sampleRateHz * 0.04);
  const postS = Math.floor(sampleRateHz * 0.04);
  const bodyS = Math.ceil((absRe.length + 4) * spsOut);
  const total = preS + bodyS + postS;
  const iq = new Float32Array(total * 2);

  // Generate at 42 kHz using exact RRC_TAPS, then linearly resample to sampleRateHz
  const baseLen = (absRe.length + 4) * VDL2_SPS;
  const upRe = new Float32Array(baseLen);
  const upIm = new Float32Array(baseLen);
  for (let k = 0; k < absRe.length; k++) {
    upRe[k * VDL2_SPS] = absRe[k];
    upIm[k * VDL2_SPS] = absIm[k];
  }
  const bbRe = new Float32Array(baseLen);
  const bbIm = new Float32Array(baseLen);
  const half = (RRC_TAPS.length - 1) / 2;
  for (let i = 0; i < baseLen; i++) {
    let sr = 0, si = 0;
    for (let t = 0; t < RRC_TAPS.length; t++) {
      const idx = i - t + half;
      if (idx >= 0 && idx < baseLen) {
        sr += upRe[idx] * RRC_TAPS[t];
        si += upIm[idx] * RRC_TAPS[t];
      }
    }
    bbRe[i] = sr;
    bbIm[i] = si;
  }

  let rfPhase = 0;
  const rfStep = (2 * Math.PI * offsetHz) / sampleRateHz;
  for (let i = 0; i < bodyS; i++) {
    const pos = (i * VDL2_BASE_RATE) / sampleRateHz;
    const i0 = Math.floor(pos);
    const fr = pos - i0;
    const r0 = i0 < baseLen ? bbRe[i0] : 0;
    const r1 = i0 + 1 < baseLen ? bbRe[i0 + 1] : 0;
    const im0 = i0 < baseLen ? bbIm[i0] : 0;
    const im1 = i0 + 1 < baseLen ? bbIm[i0 + 1] : 0;
    const br = (r0 + fr * (r1 - r0)) * ampLinear * 2;
    const bi = (im0 + fr * (im1 - im0)) * ampLinear * 2;
    const c = Math.cos(rfPhase);
    const s = Math.sin(rfPhase);
    rfPhase += rfStep;
    const dst = (preS + i) * 2;
    iq[dst] = br * c - bi * s;
    iq[dst + 1] = br * s + bi * c;
  }
  return iq;
}
