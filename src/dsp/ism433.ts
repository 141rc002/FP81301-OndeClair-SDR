import { OokFrame } from '../types/sdr';

// ---------------------------------------------------------------------------
// Real 433.92 MHz ISM OOK + FSK Multi-Protocol Decoder (Weather / Alarms / TPMS)
// Runs on wideband IQ (e.g. 1.024 MSPS) decimated to ~256 kHz (3.9 us resolution).
// Zero fabricated readings: unknown bursts report real raw hex + pulse metrics only.
// ---------------------------------------------------------------------------

interface PulseSpan {
  high: boolean;
  us: number;
}

function bytesToHex(bytes: number[] | Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += (bytes[i] & 0xff).toString(16).padStart(2, '0').toUpperCase();
  }
  return s;
}

function bitsToBytes(bits: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 7 < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | (bits[i + k] & 1);
    out.push(b);
  }
  if (bits.length % 8 !== 0) {
    const rem = bits.length % 8;
    let b = 0;
    const start = bits.length - rem;
    for (let k = 0; k < rem; k++) b = (b << 1) | (bits[start + k] & 1);
    out.push(b << (8 - rem));
  }
  return out;
}

function reflectNibble(n: number): number {
  return ((n & 1) << 3) | ((n & 2) << 1) | ((n & 4) >> 1) | ((n & 8) >> 3);
}

function crc8(bytes: number[] | Uint8Array, len: number, poly = 0x07, init = 0x00): number {
  let crc = init;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[i] & 0xff;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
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

/** Extracts PPM bit rows split on sync gaps. Each pair is (high pulse, following low gap). */
function extractPpmRows(
  spans: PulseSpan[],
  pulseMin: number,
  pulseMax: number,
  zeroMin: number,
  zeroMax: number,
  oneMin: number,
  oneMax: number,
  syncMin: number,
  minBits: number
): number[][] {
  const rows: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    if (hi.us < pulseMin || hi.us > pulseMax) {
      if (cur.length >= minBits) rows.push(cur);
      cur = [];
      continue;
    }
    if (lo.us >= zeroMin && lo.us <= zeroMax) {
      cur.push(0);
    } else if (lo.us >= oneMin && lo.us <= oneMax) {
      cur.push(1);
    } else if (lo.us >= syncMin) {
      if (cur.length >= minBits) rows.push(cur);
      cur = [];
    } else {
      if (cur.length >= minBits) rows.push(cur);
      cur = [];
    }
  }
  if (cur.length >= minBits) rows.push(cur);
  return rows;
}

/** Decodes Nexus-TH / Rubicson / InFactory / Auriol (36-bit OOK PPM). */
function tryDecodeNexus(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows = extractPpmRows(spans, 250, 750, 700, 1450, 1550, 2600, 3100, 36);
  for (const bits of rows) {
    if (bits.length !== 36 && bits.length !== 37) continue;
    const b = bits.slice(0, 36);
    // Bits 24..27 are ALWAYS 1111 in genuine Nexus frames
    if (b[24] !== 1 || b[25] !== 1 || b[26] !== 1 || b[27] !== 1) continue;
    let id = 0;
    for (let i = 0; i < 8; i++) id = (id << 1) | b[i];
    const batteryOk = b[8] === 1;
    const channel = ((b[10] << 1) | b[11]) + 1;
    let rawTemp = 0;
    for (let i = 12; i < 24; i++) rawTemp = (rawTemp << 1) | b[i];
    if (rawTemp >= 2048) rawTemp -= 4096;
    const tempC = Number((rawTemp * 0.1).toFixed(1));
    let hum = 0;
    for (let i = 28; i < 36; i++) hum = (hum << 1) | b[i];
    if (tempC < -50 || tempC > 70 || hum > 100) continue;
    const bytes = bitsToBytes(b);
    return {
      protocol: 'Nexus / InFactory (Météo)',
      deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
      channel,
      temperatureC: tempC,
      humidityPct: hum,
      batteryOk,
      rawHex: bytesToHex(bytes),
      pulseCount: b.length,
    };
  }
  return null;
}

/** Decodes Prologue 36-bit OOK PPM weather sensors. */
function tryDecodePrologue(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows = extractPpmRows(spans, 250, 750, 1400, 2600, 3200, 5000, 6500, 36);
  for (const bits of rows) {
    if (bits.length !== 36 && bits.length !== 37) continue;
    const b = bits.slice(0, 36);
    const type = (b[0] << 3) | (b[1] << 2) | (b[2] << 1) | b[3];
    if (type !== 0x05 && type !== 0x09) continue;
    let id = 0;
    for (let i = 4; i < 12; i++) id = (id << 1) | b[i];
    const batteryOk = b[12] === 1;
    const channel = ((b[14] << 1) | b[15]) + 1;
    let rawTemp = 0;
    for (let i = 16; i < 28; i++) rawTemp = (rawTemp << 1) | b[i];
    if (rawTemp >= 2048) rawTemp -= 4096;
    const tempC = Number((rawTemp * 0.1).toFixed(1));
    let hum = 0;
    for (let i = 28; i < 36; i++) hum = (hum << 1) | b[i];
    if (tempC < -50 || tempC > 70 || hum > 100) continue;
    const bytes = bitsToBytes(b);
    return {
      protocol: 'Prologue / Auriol (Météo)',
      deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
      channel,
      temperatureC: tempC,
      humidityPct: hum,
      batteryOk,
      rawHex: bytesToHex(bytes),
      pulseCount: b.length,
    };
  }
  return null;
}

/** Decodes Acurite Tower 592TXR / 609 / 5n1 (56-bit OOK PWM with parity + checksum). */
function tryDecodeAcuriteTower(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const bits: number[] = [];
  const rows: number[][] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    const period = hi.us + lo.us;
    if (period < 420 || period > 850) {
      // Recover the final PWM bit when followed by the end-of-frame silence gap
      if (lo.us > 850 && bits.length === 55) {
        if (hi.us >= 300 && hi.us <= 560) bits.push(1);
        else if (hi.us >= 110 && hi.us <= 310) bits.push(0);
      }
      if (bits.length >= 56) rows.push([...bits]);
      bits.length = 0;
      continue;
    }
    if (hi.us >= 300 && hi.us <= 560 && lo.us >= 100 && lo.us <= 380) {
      bits.push(1);
    } else if (hi.us >= 110 && hi.us <= 310 && lo.us >= 290 && lo.us <= 560) {
      bits.push(0);
    } else {
      if (bits.length >= 56) rows.push([...bits]);
      bits.length = 0;
    }
  }
  if (bits.length >= 56) rows.push([...bits]);

  for (const r of rows) {
    if (r.length < 56) continue;
    const bytes = bitsToBytes(r.slice(0, 56));
    if (bytes.length < 7) continue;
    // Check byte sum checksum
    const sum = (bytes[0] + bytes[1] + bytes[2] + bytes[3] + bytes[4] + bytes[5]) & 0xff;
    if (sum !== bytes[6]) continue;
    // Even parity on bytes 0..5 (MSB is parity)
    let parityOk = true;
    for (let k = 0; k < 6; k++) {
      if ((popcount8(bytes[k]) & 1) !== 0) {
        parityOk = false;
        break;
      }
    }
    if (!parityOk) continue;
    const chCode = (bytes[0] >> 6) & 3; // 3=A, 2=B, 0=C
    const ch = chCode === 3 ? 1 : chCode === 2 ? 2 : 3;
    const id = ((bytes[0] & 0x3f) << 7) | (bytes[1] & 0x7f);
    const batteryOk = (bytes[2] & 0x40) !== 0;
    const hum = bytes[3] & 0x7f;
    const rawTemp = ((bytes[4] & 0x7f) << 7) | (bytes[5] & 0x7f);
    const tempC = Number(((rawTemp - 1000) * 0.1).toFixed(1));
    if (tempC < -50 || tempC > 70 || hum > 100) continue;
    return {
      protocol: 'Acurite Tower 592TXR (Météo)',
      deviceId: `0x${id.toString(16).padStart(4, '0').toUpperCase()}`,
      channel: ch,
      temperatureC: tempC,
      humidityPct: hum,
      batteryOk,
      rawHex: bytesToHex(bytes),
      pulseCount: 56,
    };
  }
  return null;
}

/** Decodes Acurite 606TX (32-bit OOK PPM). */
function tryDecodeAcurite606(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows = extractPpmRows(spans, 350, 680, 1400, 2600, 3200, 5000, 6500, 32);
  for (const bits of rows) {
    if (bits.length !== 32) continue;
    const b = bitsToBytes(bits);
    const id = b[0];
    const batteryOk = (b[1] & 0x80) !== 0;
    let rawTemp = ((b[1] & 0x0f) << 8) | b[2];
    if (rawTemp >= 2048) rawTemp -= 4096;
    const tempC = Number((rawTemp * 0.1).toFixed(1));
    if (tempC < -50 || tempC > 70 || b[3] === 0 || b[3] === 0xff) continue;
    return {
      protocol: 'Acurite 606TX (Météo)',
      deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
      channel: 1,
      temperatureC: tempC,
      batteryOk,
      rawHex: bytesToHex(b),
      pulseCount: 32,
    };
  }
  return null;
}

/** Decodes Oregon Scientific v2.1 (THGN123N / THGR122N / etc., OOK Manchester). */
function tryDecodeOregonV2(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  // Build raw half-bit sequence (~500 us short, ~1000 us long)
  const rawHalf: number[] = [];
  let level = 0;
  for (const s of spans) {
    level = s.high ? 1 : 0;
    if (s.us >= 300 && s.us <= 720) rawHalf.push(level);
    else if (s.us >= 750 && s.us <= 1450) {
      rawHalf.push(level);
      rawHalf.push(level);
    } else if (rawHalf.length < 100) {
      rawHalf.length = 0;
    } else {
      // A final low half-bit merges into the inter-frame silence gap
      if (!s.high && (rawHalf.length & 1) === 1) rawHalf.push(0);
      break;
    }
  }
  if (rawHalf.length < 140) return null;

  // Try both Manchester alignments on the half-bit stream
  for (let start = 0; start < Math.min(40, rawHalf.length - 128); start++) {
    const bits: number[] = [];
    let valid = true;
    for (let p = start; p + 1 < rawHalf.length; p += 2) {
      const a = rawHalf[p];
      const b = rawHalf[p + 1];
      if (a === b) {
        if (bits.length >= 64) break;
        valid = false;
        break;
      }
      bits.push(a === 0 && b === 1 ? 1 : 0);
    }
    if (!valid || bits.length < 64) continue;
    // Oregon v2 doubles every bit (complement + bit). Try both phase alignments.
    for (let parity = 0; parity < 2; parity++) {
      const logical: number[] = [];
      for (let k = parity; k + 1 < bits.length; k += 2) {
        if (bits[k] === bits[k + 1]) continue;
        logical.push(bits[k + 1]);
      }
      if (logical.length < 56) continue;
      // Find known THGN123N/THGR122N/THN132N sensor IDs (0x1D20 / 0x1D30 / 0xEC40 / 0xC844)
      for (let i = 0; i + 56 <= logical.length; i++) {
        const availNib = Math.min(18, Math.floor((logical.length - i) / 4));
        const nibs: number[] = [];
        for (let n = 0; n < availNib; n++) {
          let v = 0;
          for (let b = 0; b < 4; b++) v = (v << 1) | logical[i + n * 4 + b];
          nibs.push(reflectNibble(v));
        }
        const sensorId = (nibs[0] << 12) | (nibs[1] << 8) | (nibs[2] << 4) | nibs[3];
        if (sensorId !== 0x1d20 && sensorId !== 0x1d30 && sensorId !== 0xec40 && sensorId !== 0xc844) {
          continue;
        }
        const isTempOnly = sensorId === 0xec40 || sensorId === 0xc844;
        if (isTempOnly) {
          if (nibs.length < 14) continue;
          let sum = 0;
          for (let n = 0; n < 12; n++) sum += nibs[n];
          const rxSum = (nibs[13] << 4) | nibs[12];
          if ((sum & 0xff) !== rxSum) continue;
        } else {
          if (nibs.length < 17) continue;
          let sum = 0;
          for (let n = 0; n < 15; n++) sum += nibs[n];
          const rxSum = (nibs[16] << 4) | nibs[15];
          if ((sum & 0xff) !== rxSum) continue;
        }

        const ch = nibs[4] === 4 ? 3 : nibs[4] === 2 ? 2 : 1;
        const rollingId = (nibs[5] << 4) | nibs[6];
        const batteryOk = (nibs[7] & 0x04) === 0;
        const tAbs = nibs[10] * 10 + nibs[9] + nibs[8] * 0.1;
        const tempC = Number(((nibs[11] & 8 ? -1 : 1) * tAbs).toFixed(1));
        const hum =
          !isTempOnly && nibs[12] < 10 && nibs[13] < 10 ? nibs[13] * 10 + nibs[12] : undefined;
        if (tempC < -50 || tempC > 70) continue;
        if (hum !== undefined && hum > 100) continue;
        const used = isTempOnly ? 14 : 17;
        return {
          protocol: 'Oregon Scientific v2.1 (Météo)',
          deviceId: `0x${rollingId.toString(16).padStart(2, '0').toUpperCase()}`,
          channel: ch,
          temperatureC: tempC,
          humidityPct: hum,
          batteryOk,
          rawHex: nibs
            .slice(0, used)
            .map((x) => x.toString(16).toUpperCase())
            .join(''),
          pulseCount: logical.length,
        };
      }
    }
  }
  return null;
}

/** Decodes Fine Offset WH2 / Ambient weather sensors (40-bit OOK PWM, CRC-8 poly 0x31). */
function tryDecodeWh2(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    if (lo.us > 2500) {
      if (cur.length === 40) rows.push([...cur]);
      cur = [];
      continue;
    }
    if (hi.us >= 320 && hi.us <= 750 && lo.us >= 650 && lo.us <= 1450) {
      cur.push(1);
    } else if (hi.us >= 1150 && hi.us <= 1850 && lo.us >= 650 && lo.us <= 1450) {
      cur.push(0);
    } else {
      if (cur.length === 40) rows.push([...cur]);
      cur = [];
    }
  }
  if (cur.length === 40) rows.push([...cur]);

  for (const bits of rows) {
    const bytes = bitsToBytes(bits);
    if (bytes.length < 5) continue;
    if (crc8(bytes, 4, 0x31, 0x00) !== bytes[4]) continue;
    const id = ((bytes[0] & 0x0f) << 4) | (bytes[1] >> 4);
    const sign = (bytes[1] & 0x08) !== 0 ? -1 : 1;
    const rawTemp = ((bytes[1] & 0x07) << 8) | bytes[2];
    const tempC = Number((sign * rawTemp * 0.1).toFixed(1));
    const hum = bytes[3] <= 100 ? bytes[3] : undefined;
    if (tempC < -50 || tempC > 70) continue;
    return {
      protocol: 'Fine Offset WH2 (Météo)',
      deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
      channel: 1,
      temperatureC: tempC,
      humidityPct: hum,
      rawHex: bytesToHex(bytes.slice(0, 5)),
      pulseCount: 40,
    };
  }
  return null;
}

/** Formats a signed temperature in French (e.g. "+3,8 °C" or "-2,5 °C"). */
function formatTempFr(tempC: number): string {
  const sign = tempC > 0 ? '+' : '';
  return `${sign}${tempC.toFixed(1).replace('.', ',')} °C`;
}

/**
 * Decodes LaCrosse TX141TH-Bv2 / TX141-Bv2 (OOK PWM, T≈208–250 µs, 40-bit payload + 0000 gap,
 * CRC-8 poly 0x31 init 0x00 over [b0, b1, b2, b3, 0x00]).
 * Verified 9/9 on live 433.92 MHz captures (ID 0x51, CH 1, +3,0 à +3,8 °C, 75–81 %).
 */
function tryDecodeLaCrosseTx141(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows: number[][] = [];
  let cur: number[] = [];

  const flush = () => {
    if (cur.length >= 40) rows.push(cur);
    cur = [];
  };

  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;

    const total = hi.us + lo.us;
    if (lo.us > 880) {
      // Recover the final PWM bit before an end-of-frame silence gap
      if (hi.us >= 145 && hi.us <= 355) cur.push(0);
      else if (hi.us >= 360 && hi.us <= 720) cur.push(1);
      flush();
      continue;
    }
    if (total < 480 || total > 1100 || hi.us < 120 || lo.us < 120) {
      flush();
      continue;
    }
    const ratio = hi.us / lo.us;
    if (ratio >= 0.28 && ratio <= 0.74) {
      cur.push(0);
    } else if (ratio >= 1.35 && ratio <= 3.6) {
      cur.push(1);
    } else {
      flush();
    }
  }
  flush();
  if (rows.length === 0) return null;

  interface Candidate {
    bytes: number[];
    hex: string;
    ch: number;
    tempC: number;
    hum: number;
    batteryOk: boolean;
    testBit: boolean;
    leadingZeros: number;
    count: number;
    score: number;
  }

  const byHex = new Map<string, Candidate>();
  const buf5 = new Uint8Array(5);

  for (const bits of rows) {
    for (let off = 0; off + 40 <= bits.length; off++) {
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      for (let k = 0; k < 8; k++) {
        b0 = (b0 << 1) | bits[off + k];
        b1 = (b1 << 1) | bits[off + 8 + k];
        b2 = (b2 << 1) | bits[off + 16 + k];
        b3 = (b3 << 1) | bits[off + 24 + k];
        b4 = (b4 << 1) | bits[off + 32 + k];
      }
      if (b0 === 0x00 || b0 === 0xff) continue;
      buf5[0] = b0;
      buf5[1] = b1;
      buf5[2] = b2;
      buf5[3] = b3;
      buf5[4] = 0;
      if (crc8(buf5, 5, 0x31, 0x00) !== b4) continue;

      const chBits = (b1 >> 4) & 0x03;
      if (chBits === 3) continue; // Only channels 1..3 exist
      const ch = chBits + 1;
      const testBit = (b1 & 0x40) !== 0;
      const batteryOk = (b1 & 0x80) === 0;
      const rawTemp = ((b1 & 0x0f) << 8) | b2;
      const tempC = Number(((rawTemp - 500) * 0.1).toFixed(1));
      const hum = b3;
      if (tempC < -45 || tempC > 65 || hum < 1 || hum > 100) continue;

      // Count contiguous zero bits immediately preceding this 40-bit candidate
      let leadingZeros = 0;
      for (let z = off - 1; z >= 0 && bits[z] === 0 && leadingZeros < 6; z--) leadingZeros++;

      const bytes = [b0, b1, b2, b3, b4];
      const hex = bytesToHex(bytes);
      const prev = byHex.get(hex);
      if (prev) {
        prev.count++;
        if (leadingZeros > prev.leadingZeros) prev.leadingZeros = leadingZeros;
      } else {
        byHex.set(hex, {
          bytes,
          hex,
          ch,
          tempC,
          hum,
          batteryOk,
          testBit,
          leadingZeros,
          count: 1,
          score: 0,
        });
      }
    }
  }

  let best: Candidate | null = null;
  for (const c of byHex.values()) {
    // Require strong structural confirmation to avoid 1-bit-shifted CRC coincidences
    if (c.count < 2 && (c.leadingZeros < 2 || c.testBit || c.hum < 5 || c.hum > 99)) continue;
    c.score =
      c.count * 20 +
      (c.leadingZeros >= 4 ? 15 : c.leadingZeros >= 2 ? 8 : 0) +
      (!c.testBit ? 5 : 0) +
      (c.hum >= 10 && c.hum <= 99 ? 5 : 0);
    if (!best || c.score > best.score) best = c;
  }
  if (!best) return null;

  const batLabel = best.batteryOk ? 'Pile OK' : 'Pile faible';
  const repLabel = best.count > 1 ? ` · ${best.count}×` : '';
  return {
    protocol: 'LaCrosse TX141TH-Bv2 (Météo)',
    deviceId: `0x${best.bytes[0].toString(16).padStart(2, '0').toUpperCase()}`,
    channel: best.ch,
    temperatureC: best.tempC,
    humidityPct: best.hum,
    batteryOk: best.batteryOk,
    detail: `Temp. ${formatTempFr(best.tempC)} · Humidité ${best.hum} % · Canal ${best.ch} · ${batLabel}${repLabel}`,
    rawHex: best.hex,
    pulseCount: 40,
  };
}

/** Decodes LaCrosse TX6 / TX7 / WS2300 (44-bit OOK PWM, checksum + redundancy). */
function tryDecodeLaCrosseTx(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    if (lo.us > 2500) {
      if (cur.length === 44) rows.push([...cur]);
      cur = [];
      continue;
    }
    if (hi.us >= 350 && hi.us <= 800 && lo.us >= 650 && lo.us <= 1450) {
      cur.push(1);
    } else if (hi.us >= 1050 && hi.us <= 1750 && lo.us >= 650 && lo.us <= 1450) {
      cur.push(0);
    } else {
      if (cur.length === 44) rows.push([...cur]);
      cur = [];
    }
  }
  if (cur.length === 44) rows.push([...cur]);

  for (const bits of rows) {
    const nibs: number[] = [];
    for (let n = 0; n < 11; n++) {
      let v = 0;
      for (let b = 0; b < 4; b++) v = (v << 1) | bits[n * 4 + b];
      nibs.push(v);
    }
    if (nibs[0] !== 0x00 || nibs[1] !== 0x0a) continue;
    if (nibs[8] !== nibs[5] || nibs[9] !== nibs[6]) continue;
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += nibs[i];
    if ((sum & 0x0f) !== nibs[10]) continue;
    const id = ((nibs[3] << 3) | (nibs[4] >> 1)) & 0x7f;
    if (nibs[2] === 0x00) {
      const tempC = Number((nibs[5] * 10 + nibs[6] + nibs[7] * 0.1 - 50).toFixed(1));
      if (tempC < -50 || tempC > 70) continue;
      return {
        protocol: 'LaCrosse TX (Météo)',
        deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
        channel: 1,
        temperatureC: tempC,
        rawHex: nibs.map((x) => x.toString(16).toUpperCase()).join(''),
        pulseCount: 44,
      };
    }
    if (nibs[2] === 0x0e) {
      const hum = nibs[5] * 10 + nibs[6];
      if (hum > 100) continue;
      return {
        protocol: 'LaCrosse TX (Météo)',
        deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
        channel: 1,
        humidityPct: hum,
        rawHex: nibs.map((x) => x.toString(16).toUpperCase()).join(''),
        pulseCount: 44,
      };
    }
  }
  return null;
}

/** Decodes EV1527 / PT2262 24-bit OOK PWM remotes, doorbells, and alarm sensors. */
function tryDecodeEv1527(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const bits: number[] = [];
  const rows: number[][] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    const total = hi.us + lo.us;
    if (lo.us > 4200) {
      if (bits.length === 24) rows.push([...bits]);
      bits.length = 0;
      continue;
    }
    if (total < 600 || total > 3400) {
      if (bits.length === 24) rows.push([...bits]);
      bits.length = 0;
      continue;
    }
    const ratio = hi.us / Math.max(1, lo.us);
    if (ratio >= 0.18 && ratio <= 0.55) bits.push(0);
    else if (ratio >= 1.8 && ratio <= 5.5) bits.push(1);
    else {
      if (bits.length === 24) rows.push([...bits]);
      bits.length = 0;
    }
  }
  if (bits.length === 24) rows.push([...bits]);
  if (rows.length === 0) return null;

  // Prefer a repeated identical 24-bit word when multiple rows exist
  let chosen = rows[0];
  if (rows.length >= 2) {
    const counts = new Map<string, { bits: number[]; count: number }>();
    for (const r of rows) {
      const k = r.join('');
      const prev = counts.get(k);
      if (prev) prev.count++;
      else counts.set(k, { bits: r, count: 1 });
    }
    let bestCount = 0;
    for (const entry of counts.values()) {
      if (entry.count > bestCount) {
        bestCount = entry.count;
        chosen = entry.bits;
      }
    }
  }
  const bytes = bitsToBytes(chosen);
  const addr = ((bytes[0] << 12) | (bytes[1] << 4) | (bytes[2] >> 4)) >>> 0;
  const cmd = bytes[2] & 0x0f;
  if (addr === 0 || addr === 0xfffff) return null;
  return {
    protocol: 'Télécommande / Alarme EV1527',
    deviceId: `0x${addr.toString(16).padStart(5, '0').toUpperCase()}`,
    channel: cmd,
    detail: rows.length > 1 ? `Code bouton ${cmd} · ${rows.length}×` : `Code bouton ${cmd}`,
    rawHex: bytesToHex(bytes),
    pulseCount: 24,
  };
}

/** Summarizes pulse widths into 1 cluster (~X us) or 2 clusters (S/L us). */
function summarizeDurations(vals: number[]): string {
  if (vals.length === 0) return '—';
  const sorted = [...vals].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.15)];
  const hi = sorted[Math.floor(sorted.length * 0.85)];
  if (hi < lo * 1.55) {
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    return `~${avg} µs`;
  }
  const mid = (lo + hi) * 0.5;
  const s = vals.filter((v) => v <= mid);
  const l = vals.filter((v) => v > mid);
  const sAvg = Math.round(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length));
  const lAvg = Math.round(l.reduce((a, b) => a + b, 0) / Math.max(1, l.length));
  return `${sAvg}/${lAvg} µs`;
}

/** Splits pulse widths into short/long cluster means if bimodal (~1:2 ratio), else null. */
function bimodalCluster(vals: number[]): { short: number; long: number } | null {
  if (vals.length < 8) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.12)];
  const hi = sorted[Math.floor(sorted.length * 0.88)];
  if (lo < 80 || lo > 700 || hi < lo * 1.55 || hi > lo * 3.1) return null;
  const mid = (lo + hi) * 0.5;
  const s = vals.filter((v) => v <= mid && v >= lo * 0.65);
  const l = vals.filter((v) => v > mid && v <= hi * 1.35);
  if (s.length < 3 || l.length < 3) return null;
  const sAvg = s.reduce((a, b) => a + b, 0) / s.length;
  const lAvg = l.reduce((a, b) => a + b, 0) / l.length;
  const ratio = lAvg / sAvg;
  if (ratio < 1.6 || ratio > 2.65) return null;
  return { short: sAvg, long: lAvg };
}

/**
 * Decodes symmetric 1:2 OOK Manchester bursts (e.g. T≈245 µs / 2 kbps or T≈488 µs / 1 kbps).
 * Tries Oregon Scientific v3 first, then emits exact lossless Manchester bytes (not scrambled PWM).
 */
function tryDecodeOokManchester(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const hiVals: number[] = [];
  const loVals: number[] = [];
  for (const s of spans) {
    if (s.us < 80 || s.us > 1600) continue;
    if (s.high) hiVals.push(s.us);
    else loVals.push(s.us);
  }
  const hiC = bimodalCluster(hiVals);
  const loC = bimodalCluster(loVals);
  if (!hiC || !loC) return null;

  const avgShort = (hiC.short + loC.short) * 0.5;
  if (Math.abs(hiC.short - loC.short) / avgShort > 0.38) return null;
  const halfBitUs = ((hiC.short + loC.short) * 0.5 + (hiC.long + loC.long) * 0.25) * 0.5;

  // Build segmented half-bit runs (split cleanly on inter-frame gaps > 2.7*T)
  const segs: number[][] = [];
  let cur: number[] = [];
  for (const s of spans) {
    if (s.us > halfBitUs * 2.7 || s.us < halfBitUs * 0.45) {
      if (cur.length >= 48) segs.push(cur);
      cur = [];
      continue;
    }
    const n = Math.round(s.us / halfBitUs);
    if (n === 1) {
      cur.push(s.high ? 1 : 0);
    } else if (n === 2) {
      cur.push(s.high ? 1 : 0, s.high ? 1 : 0);
    } else {
      if (cur.length >= 48) segs.push(cur);
      cur = [];
    }
  }
  if (cur.length >= 48) segs.push(cur);
  if (segs.length === 0) return null;

  // Find longest valid Manchester bit sequence across segments and both alignments
  let bestBits: number[] = [];
  for (const seg of segs) {
    // A burst always begins on a high pulse, so a leading low half-bit may have merged into silence
    const candidates = [seg, [0, ...seg]];
    for (const raw of candidates) {
      const padded = (raw.length & 1) === 1 ? [...raw, 0] : raw;
      for (let start = 0; start < 2; start++) {
        let run: number[] = [];
        for (let i = start; i + 1 < padded.length; i += 2) {
          const a = padded[i];
          const b = padded[i + 1];
          if (a === b) {
            if (run.length > bestBits.length) bestBits = run;
            run = [];
          } else {
            run.push(a === 0 && b === 1 ? 1 : 0);
          }
        }
        if (run.length > bestBits.length) bestBits = run;
      }
    }
  }
  // If IEEE/Thomas Manchester succeeded (>= 28 bits), try known protocols first
  if (bestBits.length >= 28) {
    // Try Oregon Scientific v3 (THGN801 / THGR810: T ≈ 488 µs, single Manchester, nibble-reflected)
    if (halfBitUs >= 360 && halfBitUs <= 620 && bestBits.length >= 64) {
      for (const invert of [false, true]) {
        const bArr = invert ? bestBits.map((x) => x ^ 1) : bestBits;
        for (let i = 0; i + 68 <= bArr.length; i++) {
          const nibs: number[] = [];
          for (let n = 0; n < 17; n++) {
            let v = 0;
            for (let k = 0; k < 4; k++) v = (v << 1) | bArr[i + n * 4 + k];
            nibs.push(reflectNibble(v));
          }
          const sensorId = (nibs[0] << 12) | (nibs[1] << 8) | (nibs[2] << 4) | nibs[3];
          if (sensorId !== 0xf824 && sensorId !== 0xf8b4 && sensorId !== 0x1d20 && sensorId !== 0x1d30) {
            continue;
          }
          let sum = 0;
          for (let n = 0; n < 15; n++) sum += nibs[n];
          const rxSum = (nibs[16] << 4) | nibs[15];
          if ((sum & 0xff) !== rxSum) continue;
          const ch = nibs[4] === 4 ? 3 : nibs[4] === 2 ? 2 : 1;
          const id = (nibs[5] << 4) | nibs[6];
          const batteryOk = (nibs[7] & 0x04) === 0;
          const tAbs = nibs[10] * 10 + nibs[9] + nibs[8] * 0.1;
          const tempC = Number(((nibs[11] & 8 ? -1 : 1) * tAbs).toFixed(1));
          const hum = nibs[12] < 10 && nibs[13] < 10 ? nibs[13] * 10 + nibs[12] : undefined;
          if (tempC < -50 || tempC > 70 || (hum !== undefined && hum > 100)) continue;
          return {
            protocol: 'Oregon Scientific v3 (Météo)',
            deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
            channel: ch,
            temperatureC: tempC,
            humidityPct: hum,
            batteryOk,
            rawHex: nibs.map((x) => x.toString(16).toUpperCase()).join(''),
            pulseCount: bestBits.length,
          };
        }
      }
    }

    // Try Ambient Weather F007TH / ThermoPro (48-bit Manchester, T ≈ 500 µs, LFSR-8 checksum)
    if (halfBitUs >= 350 && halfBitUs <= 680 && bestBits.length >= 48) {
      for (const invert of [false, true]) {
        const bArr = invert ? bestBits.map((x) => x ^ 1) : bestBits;
        for (let i = 0; i + 48 <= bArr.length; i++) {
          const bytes = bitsToBytes(bArr.slice(i, i + 48));
          if (bytes[0] !== 0x45) continue;
          let key = 0x7c;
          let sum = 0x64;
          for (let j = 0; j < 5; j++) {
            const d = bytes[j];
            for (let b = 7; b >= 0; b--) {
              if ((d >> b) & 1) sum ^= key;
              key = key & 1 ? (key >> 1) ^ 0x98 : key >> 1;
            }
          }
          if ((sum & 0xff) !== bytes[5]) continue;
          const ch = ((bytes[2] >> 4) & 0x07) + 1;
          const batteryOk = (bytes[2] & 0x80) === 0;
          const tempFRaw = ((bytes[2] & 0x07) << 8) | bytes[3];
          const tempC = Number((((tempFRaw - 400) * 0.1 - 32) * (5 / 9)).toFixed(1));
          const hum = bytes[4];
          if (tempC < -50 || tempC > 70 || hum > 100) continue;
          return {
            protocol: 'Ambient F007TH / ThermoPro',
            deviceId: `0x${bytes[1].toString(16).padStart(2, '0').toUpperCase()}`,
            channel: ch,
            temperatureC: tempC,
            humidityPct: hum,
            batteryOk,
            rawHex: bytesToHex(bytes),
            pulseCount: 48,
          };
        }
      }
    }

    // Honest lossless IEEE Manchester bytes
    const baudKbps = (1_000_000 / (halfBitUs * 2) / 1000).toFixed(2).replace('.', ',');
    const bytes = bitsToBytes(bestBits.slice(0, 128));
    return {
      protocol: 'Capteur OOK Manchester (non identifié)',
      deviceId: '—',
      channel: 0,
      detail: `Codage Manchester ~${baudKbps} kbps · ${bestBits.length} bits (protocole non reconnu)`,
      rawHex: bytesToHex(bytes),
      pulseCount: bestBits.length,
    };
  }

  // Differential Manchester / Biphase-Mark fallback (lossless for 1:2 transitions with mid-bit clock)
  let bestDmc: number[] = [];
  for (const seg of segs) {
    const padded = (seg.length & 1) === 1 ? [...seg, 0] : seg;
    for (let start = 0; start < 2; start++) {
      let run: number[] = [];
      for (let i = start; i + 1 < padded.length; i += 2) {
        if (i > start && padded[i] === padded[i - 1]) {
          if (run.length > bestDmc.length) bestDmc = run;
          run = [];
        } else {
          run.push(padded[i] === padded[i + 1] ? 0 : 1);
        }
      }
      if (run.length > bestDmc.length) bestDmc = run;
    }
  }
  if (bestDmc.length >= 28) {
    const baudKbps = (1_000_000 / (halfBitUs * 2) / 1000).toFixed(2).replace('.', ',');
    return {
      protocol: 'Capteur OOK Biphase/DMC (non identifié)',
      deviceId: '—',
      channel: 0,
      detail: `Codage Biphase ~${baudKbps} kbps · ${bestDmc.length} bits (protocole non reconnu)`,
      rawHex: bytesToHex(bitsToBytes(bestDmc.slice(0, 128))),
      pulseCount: bestDmc.length,
    };
  }

  // Lossless PIWM (1T=0, 2T=1) fallback for any symmetric 1:2 OOK sensor (like T≈245 µs bursts)
  const piwmBits: number[] = [];
  for (const s of spans) {
    if (s.us < halfBitUs * 0.45 || s.us > halfBitUs * 2.7) continue;
    piwmBits.push(Math.round(s.us / halfBitUs) >= 2 ? 1 : 0);
  }
  if (piwmBits.length >= 40) {
    return {
      protocol: 'Signal OOK brut (non identifié)',
      deviceId: '—',
      channel: 0,
      detail: `Impulsions ~${Math.round(halfBitUs)} µs · ${piwmBits.length} symboles (protocole non reconnu)`,
      rawHex: bytesToHex(bitsToBytes(piwmBits.slice(0, 128))),
      pulseCount: piwmBits.length,
    };
  }
  return null;
}

/** Decodes Chacon / DiO / HomeEasy 32-bit OOK home automation plugs & remotes. */
function tryDecodeChaconDio(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows: number[][] = [];
  let rawPairs: number[] = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    if (hi.us < 160 || hi.us > 420) {
      if (rawPairs.length === 64) rows.push([...rawPairs]);
      rawPairs = [];
      continue;
    }
    if (lo.us >= 160 && lo.us <= 450) {
      rawPairs.push(0);
    } else if (lo.us >= 950 && lo.us <= 1650) {
      rawPairs.push(1);
    } else if (lo.us >= 2000 && lo.us <= 3200) {
      // Sync latch pulse
      rawPairs = [];
    } else {
      if (rawPairs.length === 64) rows.push([...rawPairs]);
      rawPairs = [];
    }
  }
  if (rawPairs.length === 64) rows.push([...rawPairs]);

  for (const pairs of rows) {
    const bits: number[] = [];
    let valid = true;
    for (let k = 0; k < 64; k += 2) {
      if (pairs[k] === pairs[k + 1]) {
        valid = false;
        break;
      }
      bits.push(pairs[k] === 0 && pairs[k + 1] === 1 ? 0 : 1);
    }
    if (!valid || bits.length !== 32) continue;
    const bytes = bitsToBytes(bits);
    const id = (bytes[0] << 18) | (bytes[1] << 10) | (bytes[2] << 2) | (bytes[3] >> 6);
    const group = (bits[26] === 1);
    const on = (bits[27] === 1);
    const unit = ((bits[28] << 3) | (bits[29] << 2) | (bits[30] << 1) | bits[31]) + 1;
    return {
      protocol: 'Chacon / DiO / HomeEasy',
      deviceId: `0x${(id >>> 0).toString(16).padStart(7, '0').toUpperCase()}`,
      channel: unit,
      detail: `${group ? 'Groupe' : `Prise ${unit}`} · ${on ? 'ON' : 'OFF'}`,
      rawHex: bytesToHex(bytes),
      pulseCount: 32,
    };
  }
  return null;
}

/** Decodes Auriol HG02832 / Solight TE44 / Rubicson (40-bit OOK PPM, CRC-8 poly 0x31). */
function tryDecodeAuriolHg02832(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const rows = extractPpmRows(spans, 250, 750, 700, 1450, 1550, 2600, 3100, 40);
  for (const bits of rows) {
    if (bits.length !== 40) continue;
    const bytes = bitsToBytes(bits);
    if (crc8(bytes, 4, 0x31, 0x00) !== bytes[4]) continue;
    const ch = (bytes[1] & 0x03) + 1;
    const batteryOk = (bytes[1] & 0x80) === 0;
    let rawTemp = ((bytes[2] & 0x0f) << 8) | bytes[3];
    if (rawTemp >= 2048) rawTemp -= 4096;
    const tempC = Number((rawTemp * 0.1).toFixed(1));
    if (tempC < -50 || tempC > 70) continue;
    return {
      protocol: 'Auriol / Solight (Météo)',
      deviceId: `0x${bytes[0].toString(16).padStart(2, '0').toUpperCase()}`,
      channel: ch,
      temperatureC: tempC,
      batteryOk,
      rawHex: bytesToHex(bytes),
      pulseCount: 40,
    };
  }
  return null;
}

/** Row-aware honest hex & pulse-timing fallback for an unsupported OOK sensor. */
function tryExtractGenericOok(spans: PulseSpan[]): Omit<OokFrame, 'id' | 'timestamp'> | null {
  // Split burst into individual rows on inter-frame gaps (>= 3.2 ms)
  const rows: Array<{ hi: number[]; lo: number[]; bits: number[] }> = [];
  let hiList: number[] = [];
  let loList: number[] = [];
  let bits: number[] = [];
  let syncUs = 0;

  const flushRow = () => {
    if (bits.length >= 16) rows.push({ hi: hiList, lo: loList, bits });
    hiList = [];
    loList = [];
    bits = [];
  };

  for (let i = 0; i + 1 < spans.length; i++) {
    const hi = spans[i];
    const lo = spans[i + 1];
    if (!hi.high || lo.high) continue;
    i++;
    if (hi.us < 80 || hi.us > 3500 || lo.us < 80) continue;
    if (lo.us >= 3200) {
      if (lo.us < 11500 && syncUs === 0) syncUs = Math.round(lo.us);
      flushRow();
      continue;
    }
    hiList.push(hi.us);
    loList.push(lo.us);
    bits.push(lo.us > Math.max(hi.us * 2, 700) || hi.us > lo.us * 1.6 ? 1 : 0);
  }
  flushRow();

  if (rows.length === 0) return null;
  // Choose the most representative row (longest typical length)
  const sortedRows = [...rows].sort((a, b) => b.bits.length - a.bits.length);
  const best = sortedRows[0];
  if (rows.length === 1 && best.bits.length < 24) return null;

  const hiDesc = summarizeDurations(best.hi);
  const loDesc = summarizeDurations(best.lo);
  const repeatPrefix = rows.length > 1 ? `${rows.length}×` : '';
  const syncPart = syncUs > 0 ? ` · sync ${syncUs} µs` : '';
  const bytes = bitsToBytes(best.bits.slice(0, 96));
  return {
    protocol: 'Signal OOK brut (non identifié)',
    deviceId: '—',
    channel: 0,
    detail: `${repeatPrefix}${best.bits.length} bits · haut ${hiDesc} · bas ${loDesc}${syncPart}`,
    rawHex: bytesToHex(bytes),
    pulseCount: best.bits.length,
  };
}

/** Attempts Manchester decoding on an FSK half-bit stream (e.g. TPMS 9.6 / 19.2 kbps). */
function decodeManchesterBytes(halfBits: number[], start: number): number[] {
  const bits: number[] = [];
  for (let i = start; i + 1 < halfBits.length; i += 2) {
    const a = halfBits[i];
    const b = halfBits[i + 1];
    if (a === b) break;
    bits.push(a === 0 && b === 1 ? 1 : 0);
  }
  return bitsToBytes(bits);
}

/** Attempts Differential Manchester decoding (used by some Schrader/Hyundai/Kia TPMS). */
function decodeDiffManchesterBytes(halfBits: number[], start: number): number[] {
  const bits: number[] = [];
  for (let i = start; i + 1 < halfBits.length; i += 2) {
    const a = halfBits[i];
    const b = halfBits[i + 1];
    if (i > start && a === halfBits[i - 1]) break;
    bits.push(a === b ? 1 : 0);
  }
  return bitsToBytes(bits);
}

/** Converts FSK spans into a continuous-phase bit stream using a refined float bit period. */
function sliceFskBits(spans: PulseSpan[], unitUs: number, invert: boolean): number[] {
  const out: number[] = [];
  for (const s of spans) {
    const n = Math.round(s.us / unitUs);
    if (n <= 0) continue;
    const clamped = Math.min(n, 64);
    const bit = invert ? (s.high ? 0 : 1) : s.high ? 1 : 0;
    for (let k = 0; k < clamped; k++) out.push(bit);
  }
  return out;
}

/** Searches an NRZ bit stream for 0x2DD4 sync word and decodes LaCrosse IT+ / WH1080 (CRC-8 0x31). */
function tryDecodeSync2DD4(
  nrzBits: number[],
  baud: number
): Omit<OokFrame, 'id' | 'timestamp'> | null {
  const sync = [0, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 0]; // 0x2DD4
  for (let i = 0; i + 16 + 40 <= nrzBits.length; i++) {
    let match = true;
    for (let k = 0; k < 16; k++) {
      if (nrzBits[i + k] !== sync[k]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const rem = nrzBits.length - (i + 16);
    const payload = bitsToBytes(nrzBits.slice(i + 16, i + 16 + Math.min(rem, 96)));

    // LaCrosse IT+ (TX29 / TX35 / TFA 30.3144): 5 bytes, CRC-8 poly 0x31
    if (payload.length >= 5 && (payload[0] >> 4) === 0x09 && crc8(payload, 4, 0x31, 0x00) === payload[4]) {
      const id = ((payload[0] & 0x0f) << 2) | (payload[1] >> 6);
      const rawTemp = (payload[1] & 0x0f) * 100 + (payload[2] >> 4) * 10 + (payload[2] & 0x0f);
      const tempC = Number(((rawTemp - 400) * 0.1).toFixed(1));
      const weakBat = (payload[3] & 0x80) !== 0;
      const humRaw = payload[3] & 0x7f;
      const hum = humRaw <= 100 ? humRaw : undefined;
      if (tempC >= -45 && tempC <= 70) {
        return {
          protocol: 'LaCrosse IT+ (FSK)',
          deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
          channel: 1,
          temperatureC: tempC,
          humidityPct: hum,
          batteryOk: !weakBat,
          rawHex: bytesToHex(payload.slice(0, 5)),
          pulseCount: nrzBits.length,
        };
      }
    }

    // Fine Offset WH1080 / WH3080: 10 bytes, CRC-8 poly 0x31
    if (payload.length >= 10 && (payload[0] >> 4) === 0x0a && crc8(payload, 9, 0x31, 0x00) === payload[9]) {
      const id = ((payload[0] & 0x0f) << 4) | (payload[1] >> 4);
      const rawTemp = ((payload[1] & 0x0f) << 8) | payload[2];
      const tempC = Number(((rawTemp - 400) * 0.1).toFixed(1));
      const hum = payload[3] <= 100 ? payload[3] : undefined;
      if (tempC >= -45 && tempC <= 70) {
        return {
          protocol: 'Fine Offset WH1080 (FSK)',
          deviceId: `0x${id.toString(16).padStart(2, '0').toUpperCase()}`,
          channel: 1,
          temperatureC: tempC,
          humidityPct: hum,
          detail: `~${Math.round(baud / 100) / 10} kbps`,
          rawHex: bytesToHex(payload.slice(0, 10)),
          pulseCount: nrzBits.length,
        };
      }
    }
    // Bresser 5-in-1 (8.21 kbps FSK NRZ): 26 bytes where [0..12] is bitwise ~[13..25]
    if (rem >= 208) {
      const full26 = bitsToBytes(nrzBits.slice(i + 16, i + 16 + 208));
      let mirrorOk = full26.length === 26;
      for (let k = 0; k < 13 && mirrorOk; k++) {
        if ((full26[k] ^ full26[k + 13]) !== 0xff) mirrorOk = false;
      }
      if (mirrorOk) {
        const p = full26.slice(13);
        const tempC = Number(
          (((p[7] >> 4) * 10 + (p[7] & 0x0f) + (p[8] >> 4) * 0.1) * (p[8] & 0x80 ? -1 : 1)).toFixed(1)
        );
        const hum = (p[9] >> 4) * 10 + (p[9] & 0x0f);
        if (tempC >= -45 && tempC <= 70 && hum <= 100) {
          return {
            protocol: 'Bresser 5-en-1 (FSK)',
            deviceId: `0x${p[1].toString(16).padStart(2, '0').toUpperCase()}`,
            channel: 1,
            temperatureC: tempC,
            humidityPct: hum,
            detail: `~${Math.round(baud / 100) / 10} kbps`,
            rawHex: bytesToHex(p),
            pulseCount: 208,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Decodes FSK TPMS bursts (Toyota / Ford / Schrader) and FSK weather stations
 * (LaCrosse IT+ / Fine Offset WH1080 / Bresser 5-in-1), falling back honestly to raw hex + baud/dev.
 */
function tryDecodeFskBurst(
  spans: PulseSpan[],
  subMode: 'OOK433' | 'TPMS' | 'AMR',
  estDevHz: number
): Omit<OokFrame, 'id' | 'timestamp'> | null {
  // Estimate fundamental symbol/half-bit period using refined cluster mean
  const durs = spans.map((s) => s.us).filter((u) => u >= 16 && u <= 180).sort((a, b) => a - b);
  if (durs.length < 24) return null;
  const q25 = durs[Math.floor(durs.length * 0.25)];
  const cluster = durs.filter((u) => u >= q25 * 0.65 && u <= q25 * 1.35);
  const halfBitUs =
    cluster.length > 0 ? cluster.reduce((a, b) => a + b, 0) / cluster.length : q25;
  const manchBaud = Math.round(1_000_000 / (halfBitUs * 2));
  const nrzBaud = Math.round(1_000_000 / halfBitUs);
  // Reject unrealistic ultra-fast blips (> 30 kbps NRZ)
  if (manchBaud < 2400 || nrzBaud > 30000) return null;

  // 1) Try NRZ sync 0x2DD4 weather stations (LaCrosse IT+ / WH1080 / Bresser 5-in-1)
  if (nrzBaud >= 6000 && nrzBaud <= 25000) {
    for (const inv of [false, true]) {
      const nrz = sliceFskBits(spans, halfBitUs, inv);
      const wx = tryDecodeSync2DD4(nrz, nrzBaud);
      if (wx) return wx;
    }
  }

  const buildFallback = (): Omit<OokFrame, 'id' | 'timestamp'> | null => {
    const nrzBytes = bitsToBytes(sliceFskBits(spans, halfBitUs, false).slice(0, 224));
    if (nrzBytes.length < 6) return null;
    // Reject flat carrier blips that decode mostly as 0x00 or 0xFF
    const flatCount = nrzBytes.filter((b) => b === 0x00 || b === 0xff).length;
    if (flatCount >= nrzBytes.length * 0.75) return null;
    const devPart = estDevHz > 0 ? ` · ±${Math.round(estDevHz / 1000)} kHz` : '';
    return {
      protocol: subMode === 'TPMS' ? 'TPMS FSK (non identifié)' : 'Signal FSK brut (non identifié)',
      deviceId: '—',
      channel: 0,
      detail: `FSK ~${(manchBaud / 1000).toFixed(1).replace('.', ',')} / ${(nrzBaud / 1000).toFixed(1).replace('.', ',')} kbps${devPart}`,
      rawHex: bytesToHex(nrzBytes.slice(0, 28)),
      pulseCount: spans.length,
    };
  };

  // 2) Keep the longest continuous Manchester half-bit run (survives a preamble glitch)
  let bestHalfBits: number[] = [];
  let curHalfBits: number[] = [];
  for (const s of spans) {
    if (s.us > halfBitUs * 3.5) {
      if (curHalfBits.length > bestHalfBits.length) bestHalfBits = curHalfBits;
      curHalfBits = [];
      continue;
    }
    const n = Math.max(1, Math.min(2, Math.round(s.us / halfBitUs)));
    for (let k = 0; k < n; k++) curHalfBits.push(s.high ? 1 : 0);
  }
  if (curHalfBits.length > bestHalfBits.length) bestHalfBits = curHalfBits;
  const halfBits = bestHalfBits;
  if (halfBits.length < 72) return buildFallback();

  const invHalfBits = halfBits.map((b) => b ^ 1);
  const streams = [halfBits, invHalfBits];

  // Count alternating preamble half-bits immediately preceding index `shift`
  const preambleRunBefore = (stream: number[], shift: number): number => {
    let run = 0;
    for (let k = shift - 1; k >= 1; k--) {
      if (stream[k] !== stream[k - 1]) run++;
      else break;
    }
    return run;
  };

  interface TpmsHit {
    frame: Omit<OokFrame, 'id' | 'timestamp'>;
    score: number;
    strong: boolean;
  }

  let bestHit: TpmsHit | null = null;
  const consider = (
    strong: boolean,
    score: number,
    frame: Omit<OokFrame, 'id' | 'timestamp'>
  ) => {
    // Prefer higher score; on ties, prefer the later shift (closest to end of preamble / payload start)
    if (!bestHit || (strong && !bestHit.strong) || (strong === bestHit.strong && score >= bestHit.score)) {
      bestHit = { frame, score, strong };
    }
  };

  // Pass 1: Strong CRC-8 verified TPMS protocols (exact length + preamble alignment scoring)
  const maxShift = Math.min(140, halfBits.length - 64);
  for (const stream of streams) {
    for (let shift = 0; shift < maxShift; shift++) {
      const pre = preambleRunBefore(stream, shift);
      // Skip alignments deep inside an unbroken alternating preamble unless right at its end
      const preBonus = pre >= 12 ? 35 : pre >= 6 ? 20 : pre >= 2 ? 8 : 0;
      const isPreambleEnd = shift >= 2 && stream[shift - 1] === stream[shift];
      const edgeBonus = pre >= 6 && isPreambleEnd ? 10 : 0;

      // 1) Toyota / Lexus Pacific PMV-107J (66-bit Differential Manchester, P ^ N == 0xFF, CRC-8 0x13)
      const dmBits: number[] = [];
      for (let p = shift; p + 1 < stream.length && dmBits.length < 70; p += 2) {
        const a = stream[p];
        const b = stream[p + 1];
        if (p > shift && a === stream[p - 1]) break;
        dmBits.push(a === b ? 1 : 0);
      }
      if (dmBits.length >= 66 && dmBits.length <= 70) {
        const pByte = dmBits.slice(34, 42).reduce((acc, bit) => (acc << 1) | bit, 0);
        const nByte = dmBits.slice(42, 50).reduce((acc, bit) => (acc << 1) | bit, 0);
        if ((pByte ^ nByte) === 0xff) {
          let pmvCrc = 0x00;
          for (let i = 0; i < 58; i++) {
            pmvCrc ^= dmBits[i] ? 0x80 : 0;
            pmvCrc = (pmvCrc & 0x80) !== 0 ? ((pmvCrc << 1) ^ 0x13) & 0xff : (pmvCrc << 1) & 0xff;
          }
          const rxCrc = dmBits.slice(58, 66).reduce((acc, bit) => (acc << 1) | bit, 0);
          if (pmvCrc === rxCrc) {
            let id = 0;
            for (let k = 0; k < 28; k++) id = (id << 1) | dmBits[k];
            const tByte = dmBits.slice(50, 58).reduce((acc, bit) => (acc << 1) | bit, 0);
            const pressureKpa = Number(((pByte - 40) * 2.48).toFixed(1));
            const tempC = tByte - 40;
            if (id !== 0 && pressureKpa > 100 && pressureKpa < 550 && tempC > -45 && tempC < 120) {
              consider(true, 90 + preBonus + edgeBonus, {
                protocol: 'TPMS Toyota / Lexus PMV-107J (FSK)',
                deviceId: `0x${(id >>> 0).toString(16).padStart(7, '0').toUpperCase()}`,
                channel: 1,
                pressureKpa,
                temperatureC: tempC,
                rawHex: bytesToHex(bitsToBytes(dmBits.slice(0, 66))),
                pulseCount: halfBits.length,
              });
            }
          }
        }
      }

      // Standard Manchester bytes (used by Schrader, Hyundai/Kia, Renault, Toyota C010, BMW/Audi, Citroën, Ford)
      const bytes = decodeManchesterBytes(stream, shift);
      if (bytes.length < 8) continue;

      const exactLenScore = (expected: number) =>
        bytes.length === expected ? 50 : bytes.length === expected + 1 ? 20 : -40;
      const sanityBonus = (p: number, t: number) =>
        (p >= 160 && p <= 340 ? 15 : 0) + (t >= -25 && t <= 65 ? 15 : 0);

      // 2) Schrader GG4 / EG53MA4 (8 bytes, CRC-8 poly 0x07 init 0xf0 — GM/Opel/Jeep/Chrysler/Fiat/Nissan/Suzuki/PSA)
      if ((bytes[0] >> 4) === 0x0f && crc8(bytes, 7, 0x07, 0xf0) === bytes[7]) {
        const id =
          (((bytes[1] & 0x0f) << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
        const pressureKpa = Number((bytes[5] * 2.5).toFixed(1));
        const tempC = bytes[6] - 50;
        if (id !== 0 && pressureKpa > 100 && pressureKpa < 550 && tempC > -45 && tempC < 120) {
          const score = 30 + exactLenScore(8) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
          if (score >= 65) {
            consider(true, score, {
              protocol: 'TPMS Schrader (GM/Opel/Jeep/Fiat/Nissan/PSA)',
              deviceId: `0x${id.toString(16).padStart(7, '0').toUpperCase()}`,
              channel: 1,
              pressureKpa,
              temperatureC: tempC,
              rawHex: bytesToHex(bytes.slice(0, 8)),
              pulseCount: halfBits.length,
            });
          }
        }
      }

      // 3) Hyundai / Kia / Honda (Elantra 2012+ · 8 bytes, CRC-8 poly 0x07 init 0x00)
      if (crc8(bytes, 7, 0x07, 0x00) === bytes[7]) {
        const pressureKpa = bytes[0] + 60;
        const tempC = bytes[1] - 50;
        const id = ((bytes[2] << 24) | (bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0;
        if (id !== 0 && id !== 0xffffffff && pressureKpa > 110 && pressureKpa < 480 && tempC > -40 && tempC < 110) {
          const score = 20 + exactLenScore(8) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
          if (score >= 65) {
            consider(true, score, {
              protocol: 'TPMS Hyundai / Kia / Honda (FSK)',
              deviceId: `0x${id.toString(16).padStart(8, '0').toUpperCase()}`,
              channel: 1,
              pressureKpa,
              temperatureC: tempC,
              rawHex: bytesToHex(bytes.slice(0, 8)),
              pulseCount: halfBits.length,
            });
          }
        }
      }

      if (bytes.length >= 9) {
        // 4) Toyota PMV-C010 / Pacific (9 bytes, CRC-8 poly 0x07 init 0x80)
        if (bytes[0] !== 0x00 && bytes[0] !== 0xff && crc8(bytes, 8, 0x07, 0x80) === bytes[8]) {
          const id = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
          const pressureRaw = ((bytes[4] & 0x7f) << 1) | (bytes[5] >> 7);
          const pressureKpa = Number((pressureRaw * 1.72 - 48).toFixed(1));
          const tempC = (bytes[5] & 0x7f) - 40;
          if (id !== 0 && pressureKpa > 100 && pressureKpa < 550 && tempC > -45 && tempC < 120) {
            const score = 20 + exactLenScore(9) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
            if (score >= 75) {
              consider(true, score, {
                protocol: 'TPMS Toyota / Pacific (FSK)',
                deviceId: `0x${id.toString(16).padStart(8, '0').toUpperCase()}`,
                channel: 1,
                pressureKpa,
                temperatureC: tempC,
                rawHex: bytesToHex(bytes.slice(0, 9)),
                pulseCount: halfBits.length,
              });
            }
          }
        }

        // 5) Renault / Dacia (9 bytes, CRC-8 poly 0x07 init 0x00)
        if (crc8(bytes, 8, 0x07, 0x00) === bytes[8]) {
          const id = ((bytes[5] << 16) | (bytes[4] << 8) | bytes[3]) >>> 0;
          const pressureRaw = ((bytes[0] & 0x03) << 8) | bytes[1];
          const pressureKpa = Number((pressureRaw * 0.75).toFixed(1));
          const tempC = bytes[2] - 30;
          if (id !== 0 && id !== 0xffffff && pressureKpa > 110 && pressureKpa < 550 && tempC > -40 && tempC < 120) {
            const score = 20 + exactLenScore(9) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
            if (score >= 65) {
              consider(true, score, {
                protocol: 'TPMS Renault / Dacia (FSK)',
                deviceId: `0x${id.toString(16).padStart(6, '0').toUpperCase()}`,
                channel: 1,
                pressureKpa,
                temperatureC: tempC,
                rawHex: bytesToHex(bytes.slice(0, 9)),
                pulseCount: halfBits.length,
              });
            }
          }
        }
      }

      // 6) BMW Gen 4/5 / Mini / Audi / VW / Porsche (10 bytes, CRC-8 poly 0x2f init 0xaa)
      if (
        bytes.length >= 10 &&
        (bytes[0] === 0x03 || bytes[0] === 0x23 || bytes[0] === 0x80 || bytes[0] === 0x88 || bytes[0] === 0x00) &&
        crc8(bytes, 9, 0x2f, 0xaa) === bytes[9]
      ) {
        const id = ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
        const pressureKpa = Number((bytes[5] * 2.45).toFixed(1));
        const tempC = bytes[6] - 52;
        const brand =
          bytes[0] === 0x00 || bytes[0] === 0x88
            ? 'Audi / VW'
            : bytes[0] === 0x23
            ? 'BMW / Sensata'
            : bytes[0] === 0x80
            ? 'BMW / Continental'
            : 'BMW / Mini / HUF';
        if (id !== 0 && id !== 0xffffffff && pressureKpa > 100 && pressureKpa < 550 && tempC > -45 && tempC < 120) {
          const score = 35 + exactLenScore(10) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
          if (score >= 65) {
            consider(true, score, {
              protocol: `TPMS ${brand} (FSK)`,
              deviceId: `0x${id.toString(16).padStart(8, '0').toUpperCase()}`,
              channel: 1,
              pressureKpa,
              temperatureC: tempC,
              rawHex: bytesToHex(bytes.slice(0, 10)),
              pulseCount: halfBits.length,
            });
          }
        }
      }

      // Pass 2 (weak checksums): Citroën / Peugeot XOR (10 bytes) & Ford additive sum (8 bytes)
      if (bytes.length >= 10 && bytes[6] >= 95 && bytes[7] >= 15 && bytes[7] <= 145 && (bytes[5] & 0x0f) <= 3) {
        let xor = 0;
        for (let k = 1; k <= 9; k++) xor ^= bytes[k];
        if (xor === 0) {
          const id = ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
          const pressureKpa = Number((bytes[6] * 1.364).toFixed(1));
          const tempC = bytes[7] - 50;
          if (id !== 0 && id !== 0xffffffff && pressureKpa >= 130 && pressureKpa <= 420 && tempC >= -35 && tempC <= 95) {
            const score =
              exactLenScore(10) +
              preBonus +
              edgeBonus +
              sanityBonus(pressureKpa, tempC) +
              (bytes[0] === 0x00 || bytes[0] === 0x20 || bytes[0] === 0x80 ? 12 : 0) +
              (bytes[1] !== 0x00 ? 6 : 0);
            if (score >= 70) {
              consider(false, score, {
                protocol: 'TPMS Citroën / Peugeot (FSK)',
                deviceId: `0x${id.toString(16).padStart(8, '0').toUpperCase()}`,
                channel: (bytes[5] & 0x0f) + 1,
                pressureKpa,
                temperatureC: tempC,
                rawHex: bytesToHex(bytes.slice(0, 10)),
                pulseCount: halfBits.length,
              });
            }
          }
        }
      }

      const sum =
        (bytes[0] + bytes[1] + bytes[2] + bytes[3] + bytes[4] + bytes[5] + bytes[6]) & 0xff;
      if (sum === bytes[7] && bytes[0] !== 0 && bytes[0] !== 0xff) {
        const id = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
        const pressureKpa = Number((bytes[4] * 1.72).toFixed(1));
        const tempC = bytes[5] - 52;
        if (pressureKpa >= 130 && pressureKpa <= 420 && tempC >= -35 && tempC <= 95) {
          const score = exactLenScore(8) + preBonus + edgeBonus + sanityBonus(pressureKpa, tempC);
          if (score >= 70) {
            consider(false, score, {
              protocol: 'TPMS Ford (FSK)',
              deviceId: `0x${id.toString(16).padStart(8, '0').toUpperCase()}`,
              channel: 1,
              pressureKpa,
              temperatureC: tempC,
              rawHex: bytesToHex(bytes.slice(0, 8)),
              pulseCount: halfBits.length,
            });
          }
        }
      }
    }
  }

  if (bestHit) return (bestHit as TpmsHit).frame;

  // Honest NRZ fallback (up to 28 bytes so real payload past preamble is visible)
  return buildFallback();
}

/**
 * Multi-protocol 433.92 MHz OOK + FSK burst receiver.
 * Stitches pulses across consecutive USB chunks and tracks adaptive noise floor.
 */
export class Ism433Decoder {
  private frames: OokFrame[] = [];
  private lastSigTime = new Map<string, number>();
  private frameTimes = new Map<string, number>();
  private lastOokDecodedTime = 0;
  private lastFskDecodedTime = 0;

  // Adaptive envelope & DC blocker state (at decimated ~256 kHz rate)
  private dcI = 0;
  private dcQ = 0;
  private noiseFloor = 0.008;
  private prevRe = 0;
  private prevIm = 0;

  // Boxcar decimation state (~256 kHz target)
  private sumI = 0;
  private sumQ = 0;
  private decCount = 0;

  // Cross-chunk OOK burst stitcher
  private ookHigh = false;
  private ookLen = 0;
  private ookBurst: PulseSpan[] = [];
  private ookPeak = 0;

  // Cross-chunk FSK burst stitcher
  private fskActive = false;
  private fskIdleSamples = 0;
  private fskRawPhi: number[] = [];

  reset(): void {
    this.frames = [];
    this.lastSigTime.clear();
    this.frameTimes.clear();
    this.lastOokDecodedTime = 0;
    this.lastFskDecodedTime = 0;
    this.dcI = 0;
    this.dcQ = 0;
    this.noiseFloor = 0.008;
    this.prevRe = 0;
    this.prevIm = 0;
    this.sumI = 0;
    this.sumQ = 0;
    this.decCount = 0;
    this.ookHigh = false;
    this.ookLen = 0;
    this.ookBurst = [];
    this.ookPeak = 0;
    this.fskActive = false;
    this.fskIdleSamples = 0;
    this.fskRawPhi = [];
  }

  private emit(payload: Omit<OokFrame, 'id' | 'timestamp'>): void {
    const now = Date.now();
    const isUnknown = payload.protocol.includes('non identifié');
    const isFsk = payload.protocol.includes('FSK') || payload.protocol.includes('TPMS');
    const lastDecoded = isFsk ? this.lastFskDecodedTime : this.lastOokDecodedTime;

    // Suppress trailing unidentified burst fragments right after a verified decode of the same modulation
    if (isUnknown && now - lastDecoded < 2500) return;

    // Deduplicate identical repeated packets within 1.5 s (weather stations repeat 3–12x per burst)
    const sig = `${payload.protocol}:${payload.deviceId}:${payload.rawHex}`;
    const prev = this.lastSigTime.get(sig);
    if (prev !== undefined && now - prev < 1500) return;
    this.lastSigTime.set(sig, now);

    if (!isUnknown) {
      if (isFsk) this.lastFskDecodedTime = now;
      else this.lastOokDecodedTime = now;
      // Retroactively drop leading truncated fragments of this exact burst (same modulation, last 2.5 s)
      this.frames = this.frames.filter((f) => {
        if (!f.protocol.includes('non identifié')) return true;
        const fIsFsk = f.protocol.includes('FSK') || f.protocol.includes('TPMS');
        if (fIsFsk !== isFsk) return true;
        const ft = this.frameTimes.get(f.id) ?? 0;
        if (now - ft < 2500) {
          this.frameTimes.delete(f.id);
          return false;
        }
        return true;
      });
    }

    if (this.lastSigTime.size > 120) {
      for (const [k, t] of this.lastSigTime) {
        if (now - t > 10000) this.lastSigTime.delete(k);
      }
    }
    const id = `${now}-${Math.random().toString(36).slice(2, 6)}`;
    this.frameTimes.set(id, now);
    this.frames = [
      {
        ...payload,
        id,
        timestamp: new Date().toLocaleTimeString('fr-FR'),
      },
      ...this.frames,
    ].slice(0, 80);
    if (this.frameTimes.size > 100) {
      for (const [k, t] of this.frameTimes) {
        if (now - t > 15000) this.frameTimes.delete(k);
      }
    }
  }

  private finishOokBurst(effRateHz: number, subMode: 'OOK433' | 'TPMS' | 'AMR'): void {
    const spans = this.ookBurst;
    this.ookBurst = [];
    this.ookPeak = 0;
    if (spans.length < 16) return;

    // Try real checksum-verified protocols first (never guess!)
    const hit =
      tryDecodeAcuriteTower(spans) ??
      tryDecodeNexus(spans) ??
      tryDecodeAuriolHg02832(spans) ??
      tryDecodePrologue(spans) ??
      tryDecodeOregonV2(spans) ??
      tryDecodeWh2(spans) ??
      tryDecodeLaCrosseTx(spans) ??
      tryDecodeAcurite606(spans) ??
      tryDecodeLaCrosseTx141(spans) ??
      (subMode !== 'TPMS' ? tryDecodeChaconDio(spans) : null) ??
      tryDecodeOokManchester(spans) ??
      (subMode !== 'TPMS' ? tryDecodeEv1527(spans) : null) ??
      tryExtractGenericOok(spans);

    if (hit) {
      if (effRateHz > 0) this.emit(hit);
    }
  }

  private finishFskBurst(effRateHz: number, subMode: 'OOK433' | 'TPMS' | 'AMR'): void {
    const phi = this.fskRawPhi;
    this.fskRawPhi = [];
    this.fskActive = false;
    this.fskIdleSamples = 0;
    // Need at least ~3 ms of active FSK carrier (covers 19.2 kbps TPMS bursts like Toyota PMV-C010)
    const minSamples = Math.floor(effRateHz * 0.003);
    if (phi.length < minSamples) return;

    let mean = 0;
    for (let i = 0; i < phi.length; i++) mean += phi[i];
    mean /= phi.length;
    let absSum = 0;
    for (let i = 0; i < phi.length; i++) absSum += Math.abs(phi[i] - mean);
    const avgDev = absSum / phi.length;
    // Real FSK TPMS deviates ±15–50 kHz -> normalized avgDev well above 0.2 rad @ 256 kHz
    if (avgDev < 0.2) return;
    const estDevHz = Math.round((avgDev * effRateHz) / (2 * Math.PI));

    // Convert FM discriminator sign changes into pulse spans (us)
    const spans: PulseSpan[] = [];
    let high = phi[0] >= mean;
    let len = 1;
    const usPerSample = 1_000_000 / effRateHz;
    for (let i = 1; i < phi.length; i++) {
      const h = phi[i] >= mean;
      if (h === high) {
        len++;
      } else {
        spans.push({ high, us: len * usPerSample });
        high = h;
        len = 1;
      }
    }
    spans.push({ high, us: len * usPerSample });

    const hit = tryDecodeFskBurst(spans, subMode, estDevHz);
    if (hit) this.emit(hit);
  }

  processIq(
    iq: Float32Array,
    sampleRateHz: number,
    subMode: 'OOK433' | 'TPMS' | 'AMR' = 'OOK433'
  ): OokFrame[] {
    const numIq = (iq.length / 2) | 0;
    if (numIq < 128) return this.frames;

    const decim = Math.max(1, Math.round(sampleRateHz / 256_000));
    const effRateHz = sampleRateHz / decim;
    const usPerSample = 1_000_000 / effRateHz;
    const gapCloseSamples = Math.round(effRateHz * 0.012); // 12 ms closes an OOK burst
    const fskGapSamples = Math.round(effRateHz * 0.00025); // 250 us drop closes constant-envelope FSK burst

    for (let i = 0; i < numIq; i++) {
      const sI = iq[i * 2];
      const sQ = iq[i * 2 + 1];
      this.sumI += sI;
      this.sumQ += sQ;
      this.decCount++;
      if (this.decCount < decim) continue;

      const inv = 1 / this.decCount;
      const rawI = this.sumI * inv;
      const rawQ = this.sumQ * inv;
      this.sumI = 0;
      this.sumQ = 0;
      this.decCount = 0;

      // Slow DC removal (tau ~20 ms: kills RTL-SDR LO spike without drooping 1–4 ms OOK pulses)
      this.dcI += 0.0002 * (rawI - this.dcI);
      this.dcQ += 0.0002 * (rawQ - this.dcQ);
      const re = rawI - this.dcI;
      const im = rawQ - this.dcQ;
      const env = Math.hypot(re, im);

      // Slow asymmetric noise floor tracker (follows floor, ignores short bursts!)
      if (env < this.noiseFloor) {
        this.noiseFloor += 0.02 * (env - this.noiseFloor);
      } else if (env < this.noiseFloor * 2.0) {
        this.noiseFloor += 0.0008 * (env - this.noiseFloor);
      } else {
        this.noiseFloor += 0.00002 * (env - this.noiseFloor);
      }
      const floor = Math.max(0.003, this.noiseFloor);

      // Sensitive adaptive OOK threshold with hysteresis (works even at env ~ 0.015!)
      const activePeak = Math.max(this.ookPeak, env);
      const enterThresh = Math.max(floor * 3.0, 0.012);
      const hiThresh = this.ookBurst.length > 0 ? Math.max(enterThresh, activePeak * 0.52) : enterThresh;
      const loThresh = this.ookBurst.length > 0 ? Math.max(floor * 2.0, activePeak * 0.34) : floor * 2.0;

      const isHigh = this.ookHigh ? env > loThresh : env > hiThresh;
      if (isHigh) {
        if (env > this.ookPeak) this.ookPeak = env;
        if (!this.ookHigh) {
          if (this.ookBurst.length > 0 && this.ookLen > 0) {
            this.ookBurst.push({ high: false, us: this.ookLen * usPerSample });
          }
          this.ookHigh = true;
          this.ookLen = 1;
        } else {
          this.ookLen++;
        }
      } else {
        if (this.ookHigh) {
          this.ookBurst.push({ high: true, us: this.ookLen * usPerSample });
          this.ookHigh = false;
          this.ookLen = 1;
        } else {
          this.ookLen++;
          if (this.ookBurst.length > 0 && this.ookLen > gapCloseSamples) {
            // Append the trailing low gap so the last PPM/PWM bit pair is complete
            this.ookBurst.push({ high: false, us: this.ookLen * usPerSample });
            this.finishOokBurst(effRateHz, subMode);
            this.ookLen = 0;
          }
        }
      }

      // Guard against runaway array on continuous carrier
      if (this.ookBurst.length > 420) {
        this.finishOokBurst(effRateHz, subMode);
      }

      // FSK discriminator path (TPMS & FSK weather sensors with constant envelope)
      const cross = im * this.prevRe - re * this.prevIm;
      const dot = re * this.prevRe + im * this.prevIm;
      this.prevRe = re;
      this.prevIm = im;

      if (env > enterThresh) {
        const dPhi = Math.atan2(cross, dot);
        this.fskActive = true;
        this.fskIdleSamples = 0;
        if (this.fskRawPhi.length < 24000) this.fskRawPhi.push(dPhi);
      } else if (this.fskActive) {
        this.fskIdleSamples++;
        if (this.fskIdleSamples > fskGapSamples) {
          this.finishFskBurst(effRateHz, subMode);
        }
      }
    }

    return this.frames;
  }

  getFrames(): OokFrame[] {
    return this.frames;
  }
}
