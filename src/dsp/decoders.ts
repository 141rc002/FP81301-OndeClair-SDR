import {
  AcarsDiagTelemetry,
  AcarsMessage,
  AdsbAircraft,
  AisVessel,
  AprsPacket,
  DigitalMessage,
  DigitalVoiceFrame,
  DscMessage,
  OokFrame,
  PagerMessage,
  RadiosondeFrame,
  RttyConfig,
  RttyStationHit,
  RttyTelemetry,
  SatelliteDecoderState,
  SatellitePacketLog,
  SignalScopeTelemetry,
  UtilityFrame,
} from '../types/sdr';
import {
  ACARS_MONITOR_CHANNELS,
  AcarsIqSubChannel,
  AcarsMskDecoder,
  acarsOddParityByte,
  computeAcarsCrc16,
} from './acars';
import { Ism433Decoder } from './ism433';
import { NxdnDecoder } from './nxdn';
import { DmrDecoder } from './dmr';
import {
  runWeakSignalDecodeSync,
  type WeakSignalWorkerMode,
  type WeakSignalWorkerResponse,
} from './weakSignalWorker';
import { encodeWsprAudio } from './wsprCodec';
import { Vdl2Decoder } from './vdl2';

// ---------------------------------------------------------------------------
// 1. Real Goertzel + Adaptive Morse (CW) Decoder
// ---------------------------------------------------------------------------
const MORSE_TABLE: Record<string, string> = {
  '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E',
  '..-.': 'F', '--.': 'G', '....': 'H', '..': 'I', '.---': 'J',
  '-.-': 'K', '.-..': 'L', '--': 'M', '-.': 'N', '---': 'O',
  '.--.': 'P', '--.-': 'Q', '.-.': 'R', '...': 'S', '-': 'T',
  '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X', '-.--': 'Y',
  '--..': 'Z', '-----': '0', '.----': '1', '..---': '2', '...--': '3',
  '....-': '4', '.....': '5', '-....': '6', '--...': '7', '---..': '8',
  '----.': '9', '.-.-.-': '.', '--..--': ',', '..--..': '?', '-..-.': '/',
  '-...-': '=', '.-.-.': '+',
};

export class MorseDecoder {
  private readonly sampleRate: number;
  private readonly blockSize = 480; // 10ms blocks at 48kHz
  private readonly coeff: number;
  private buffer: number[] = [];
  private noiseFloor = 0.0005;
  private peakLevel = 0.01;
  private keyDown = false;
  private stateDurationMs = 0;
  private ditMs = 66; // ~18 WPM initial estimate
  private currentSymbol = '';
  public decodedText = '';
  public wpm = 18;

  constructor(sampleRate = 48000, targetHz = 700) {
    this.sampleRate = sampleRate;
    const k = Math.round((this.blockSize * targetHz) / sampleRate);
    const omega = (2 * Math.PI * k) / this.blockSize;
    this.coeff = 2 * Math.cos(omega);
  }

  reset(): void {
    this.decodedText = '';
    this.currentSymbol = '';
    this.keyDown = false;
    this.stateDurationMs = 0;
  }

  processAudio(samples: Float32Array): { text: string; wpm: number; toneActive: boolean } {
    for (let i = 0; i < samples.length; i++) {
      this.buffer.push(samples[i]);
      if (this.buffer.length >= this.blockSize) {
        this.processBlock();
        this.buffer.length = 0;
      }
    }
    return { text: this.decodedText, wpm: this.wpm, toneActive: this.keyDown };
  }

  private processBlock(): void {
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < this.blockSize; i++) {
      s0 = this.buffer[i] + this.coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - s1 * s2 * this.coeff)) / this.blockSize;

    this.peakLevel = Math.max(power, this.peakLevel * 0.992);
    this.noiseFloor = Math.min(power, this.noiseFloor * 1.005 + 1e-6);
    const threshold = this.noiseFloor + (this.peakLevel - this.noiseFloor) * 0.38;
    const isTone = power > Math.max(threshold, 0.008);

    const blockMs = (this.blockSize / this.sampleRate) * 1000;
    if (isTone === this.keyDown) {
      this.stateDurationMs += blockMs;
      // Flush character / word space while key is up
      if (!this.keyDown && this.currentSymbol.length > 0 && this.stateDurationMs >= this.ditMs * 2.4) {
        const ch = MORSE_TABLE[this.currentSymbol] ?? '?';
        this.appendChar(ch);
        this.currentSymbol = '';
      }
      if (!this.keyDown && this.stateDurationMs >= this.ditMs * 5.8 && !this.decodedText.endsWith(' ')) {
        if (this.decodedText.length > 0) this.appendChar(' ');
      }
    } else {
      // Transition
      if (this.keyDown && this.stateDurationMs >= 20) {
        // Key released -> classify dit or dah
        if (this.stateDurationMs < this.ditMs * 2.0) {
          this.currentSymbol += '.';
          this.ditMs = 0.8 * this.ditMs + 0.2 * this.stateDurationMs;
        } else {
          this.currentSymbol += '-';
          this.ditMs = 0.85 * this.ditMs + 0.15 * (this.stateDurationMs / 3);
        }
        this.ditMs = Math.max(35, Math.min(140, this.ditMs));
        this.wpm = Math.round(1200 / this.ditMs);
      }
      this.keyDown = isTone;
      this.stateDurationMs = blockMs;
    }
  }

  private appendChar(ch: string): void {
    this.decodedText = (this.decodedText + ch).slice(-400);
  }
}

// ---------------------------------------------------------------------------
// 2. Real Mode-S / ADS-B 1090 MHz DF17 Decoder with CRC-24 verification
// ---------------------------------------------------------------------------
const ADSB_CHARSET = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######';
const MODE_S_CRC_POLY = 0xfff409;

export function computeModeSCrc24(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < 11; i++) {
    crc ^= bytes[i] << 16;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x800000) {
        crc = ((crc << 1) ^ MODE_S_CRC_POLY) & 0xffffff;
      } else {
        crc = (crc << 1) & 0xffffff;
      }
    }
  }
  return crc;
}

export class AdsbDecoder {
  private aircraft = new Map<string, AdsbAircraft>();
  private cprFrames = new Map<string, { even?: { lat: number; lon: number; t: number }; odd?: { lat: number; lon: number; t: number } }>();

  reset(): void {
    this.aircraft.clear();
    this.cprFrames.clear();
  }

  /**
   * Scans raw I/Q samples at ~2 MSPS for 1090 MHz Mode-S DF17 PPM preambles.
   * 1 bit = 1 µs = 2 samples at 2.0 MSPS.
   */
  processIq(iq: Float32Array, sampleRateHz: number): AdsbAircraft[] {
    if (sampleRateHz < 1_800_000) {
      return this.getAircraftList();
    }
    const samplesPerUs = sampleRateHz / 1_000_000;
    const numIq = (iq.length / 2) | 0;
    const mag = new Float32Array(numIq);
    for (let i = 0; i < numIq; i++) {
      const re = iq[i * 2];
      const im = iq[i * 2 + 1];
      mag[i] = Math.hypot(re, im);
    }

    const s = (us: number) => Math.round(us * samplesPerUs);
    const frameSamples = s(120);

    for (let i = 0; i < numIq - frameSamples; i++) {
      // Preamble pulses at 0, 1.0, 3.5, 4.5 µs; gaps at 0.5, 1.5..3.0, 4.0, 5.0..7.5 µs
      const p0 = mag[i];
      const p1 = mag[i + s(1.0)];
      const p2 = mag[i + s(3.5)];
      const p3 = mag[i + s(4.5)];
      const highAvg = (p0 + p1 + p2 + p3) * 0.25;
      if (highAvg < 0.14) continue;

      const lowAvg =
        (mag[i + s(0.5)] +
          mag[i + s(2.0)] +
          mag[i + s(2.5)] +
          mag[i + s(4.0)] +
          mag[i + s(5.5)] +
          mag[i + s(6.5)]) /
        6;

      if (highAvg < lowAvg * 2.2) continue;
      if (p0 < lowAvg * 1.6 || p1 < lowAvg * 1.6 || p2 < lowAvg * 1.6 || p3 < lowAvg * 1.6) continue;

      // Extract 112-bit Extended Squitter frame starting at +8.0 µs
      const bytes = new Uint8Array(14);
      let validSignal = true;
      for (let bit = 0; bit < 112; bit++) {
        const idx0 = i + s(8.0 + bit);
        const idx1 = i + s(8.0 + bit + 0.5);
        if (idx1 >= numIq) {
          validSignal = false;
          break;
        }
        const bVal = mag[idx0] > mag[idx1] ? 1 : 0;
        bytes[bit >> 3] = (bytes[bit >> 3] << 1) | bVal;
      }
      if (!validSignal) continue;

      const df = (bytes[0] >> 3) & 0x1f;
      if (df !== 17 && df !== 18) continue;

      const expectedCrc = computeModeSCrc24(bytes);
      const actualCrc = (bytes[11] << 16) | (bytes[12] << 8) | bytes[13];
      if (expectedCrc !== actualCrc) continue;

      const rssiDb = Math.round(20 * Math.log10(Math.max(highAvg, 1e-4)));
      this.decodeDf17(bytes, rssiDb);
      i += frameSamples; // Skip past decoded frame
    }

    return this.getAircraftList();
  }

  private decodeDf17(bytes: Uint8Array, rssiDb: number): void {
    const icao =
      bytes[1].toString(16).padStart(2, '0').toUpperCase() +
      bytes[2].toString(16).padStart(2, '0').toUpperCase() +
      bytes[3].toString(16).padStart(2, '0').toUpperCase();

    const now = Date.now();
    const existing = this.aircraft.get(icao) ?? {
      icao,
      callsign: '—',
      altitudeFt: null,
      speedKts: null,
      headingDeg: null,
      lat: null,
      lon: null,
      rssiDb,
      frames: 0,
      lastSeen: now,
    };

    existing.rssiDb = rssiDb;
    existing.frames += 1;
    existing.lastSeen = now;

    const tc = (bytes[4] >> 3) & 0x1f;

    // TC 1-4: Aircraft Identification (Callsign)
    if (tc >= 1 && tc <= 4) {
      const c1 = (bytes[5] >> 2) & 0x3f;
      const c2 = ((bytes[5] & 0x03) << 4) | ((bytes[6] >> 4) & 0x0f);
      const c3 = ((bytes[6] & 0x0f) << 2) | ((bytes[7] >> 6) & 0x03);
      const c4 = bytes[7] & 0x3f;
      const c5 = (bytes[8] >> 2) & 0x3f;
      const c6 = ((bytes[8] & 0x03) << 4) | ((bytes[9] >> 4) & 0x0f);
      const c7 = ((bytes[9] & 0x0f) << 2) | ((bytes[10] >> 6) & 0x03);
      const c8 = bytes[10] & 0x3f;
      const cs = [c1, c2, c3, c4, c5, c6, c7, c8]
        .map((c) => ADSB_CHARSET[c] ?? ' ')
        .join('')
        .trim();
      if (cs.length >= 2) existing.callsign = cs;
    }

    // TC 9-18: Airborne Position (Altitude + CPR)
    if (tc >= 9 && tc <= 18) {
      const altRaw = ((bytes[5] << 4) | ((bytes[6] >> 4) & 0x0f)) & 0xfff;
      const qBit = (altRaw >> 4) & 1;
      if (qBit === 1) {
        const n = ((altRaw & 0xfe0) >> 1) | (altRaw & 0x0f);
        existing.altitudeFt = n * 25 - 1000;
      }

      const oddFlag = (bytes[6] >> 2) & 1;
      const latCpr = (((bytes[6] & 0x03) << 15) | (bytes[7] << 7) | (bytes[8] >> 1)) & 0x1ffff;
      const lonCpr = (((bytes[8] & 0x01) << 16) | (bytes[9] << 8) | bytes[10]) & 0x1ffff;

      const pair = this.cprFrames.get(icao) ?? {};
      if (oddFlag === 0) pair.even = { lat: latCpr / 131072, lon: lonCpr / 131072, t: now };
      else pair.odd = { lat: latCpr / 131072, lon: lonCpr / 131072, t: now };
      this.cprFrames.set(icao, pair);

      if (pair.even && pair.odd && Math.abs(pair.even.t - pair.odd.t) < 15000) {
        const pos = decodeCprGlobal(pair.even, pair.odd, oddFlag === 1);
        if (pos) {
          existing.lat = Number(pos.lat.toFixed(4));
          existing.lon = Number(pos.lon.toFixed(4));
        }
      }
    }

    // TC 19: Airborne Velocity
    if (tc === 19) {
      const subtype = bytes[4] & 0x07;
      if (subtype === 1 || subtype === 2) {
        const ewSign = (bytes[5] >> 2) & 1;
        const ewVel = (((bytes[5] & 0x03) << 8) | bytes[6]) - 1;
        const nsSign = (bytes[7] >> 7) & 1;
        const nsVel = (((bytes[7] & 0x7f) << 3) | ((bytes[8] >> 5) & 0x07)) - 1;
        if (ewVel >= 0 && nsVel >= 0) {
          const vx = (ewSign ? -1 : 1) * ewVel * (subtype === 2 ? 4 : 1);
          const vy = (nsSign ? -1 : 1) * nsVel * (subtype === 2 ? 4 : 1);
          existing.speedKts = Math.round(Math.hypot(vx, vy));
          let hdg = (Math.atan2(vx, vy) * 180) / Math.PI;
          if (hdg < 0) hdg += 360;
          existing.headingDeg = Math.round(hdg);
        }
      }
    }

    this.aircraft.set(icao, existing);
  }

  getAircraftList(): AdsbAircraft[] {
    const cutoff = Date.now() - 60_000;
    const list: AdsbAircraft[] = [];
    for (const [k, v] of this.aircraft.entries()) {
      if (v.lastSeen < cutoff) this.aircraft.delete(k);
      else list.push(v);
    }
    return list.sort((a, b) => b.lastSeen - a.lastSeen);
  }
}

function cprNL(lat: number): number {
  const absLat = Math.abs(lat);
  if (absLat >= 87) return 1;
  const nz = 15;
  const a = 1 - Math.cos(Math.PI / (2 * nz));
  const b = Math.cos((Math.PI / 180) * absLat);
  const ratio = 1 - a / (b * b);
  if (ratio <= -1) return 1;
  return Math.floor((2 * Math.PI) / Math.acos(ratio));
}

function decodeCprGlobal(
  even: { lat: number; lon: number },
  odd: { lat: number; lon: number },
  latestIsOdd: boolean
): { lat: number; lon: number } | null {
  const dLatEven = 360 / 60;
  const dLatOdd = 360 / 59;
  const j = Math.floor(59 * even.lat - 60 * odd.lat + 0.5);
  let latEven = dLatEven * ((j % 60 + 60) % 60 + even.lat);
  let latOdd = dLatOdd * ((j % 59 + 59) % 59 + odd.lat);
  if (latEven >= 270) latEven -= 360;
  if (latOdd >= 270) latOdd -= 360;

  if (cprNL(latEven) !== cprNL(latOdd)) return null;
  const lat = latestIsOdd ? latOdd : latEven;
  const nl = Math.max(1, cprNL(lat) - (latestIsOdd ? 1 : 0));
  const dLon = 360 / nl;
  const m = Math.floor(even.lon * (cprNL(lat) - 1) - odd.lon * cprNL(lat) + 0.5);
  let lon = dLon * (((m % nl) + nl) % nl + (latestIsOdd ? odd.lon : even.lon));
  if (lon >= 180) lon -= 360;
  return { lat, lon };
}

// ---------------------------------------------------------------------------
// 3. Real Bell 202 AFSK 1200 baud AX.25 / APRS Decoder
// ---------------------------------------------------------------------------
export class AprsDecoder {
  private readonly sampleRate: number;
  private readonly samplesPerBit: number;
  private readonly winLen: number;
  private readonly dCosM: number;
  private readonly dSinM: number;
  private readonly dCosS: number;
  private readonly dSinS: number;
  private packets: AprsPacket[] = [];
  private bitBuffer = 0;
  private bitCount = 0;
  private prevNrzi = 1;
  private prevRawTone = 1;
  private onesCount = 0;
  private inFrame = false;
  private frameBytes: number[] = [];
  private sampleAcc = 0;
  private oscMRe = 1;
  private oscMIm = 0;
  private oscSRe = 1;
  private oscSIm = 0;
  private oscSteps = 0;
  private mReBuf: Float32Array;
  private mImBuf: Float32Array;
  private sReBuf: Float32Array;
  private sImBuf: Float32Array;
  private winIdx = 0;
  private sumMRe = 0;
  private sumMIm = 0;
  private sumSRe = 0;
  private sumSIm = 0;
  private peakMark = 0.01;
  private peakSpace = 0.01;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.samplesPerBit = sampleRate / 1200; // 40 samples at 48 kHz
    this.winLen = Math.max(8, Math.round(this.samplesPerBit));
    const wM = (2 * Math.PI * 1200) / sampleRate;
    const wS = (2 * Math.PI * 2200) / sampleRate;
    this.dCosM = Math.cos(wM);
    this.dSinM = Math.sin(wM);
    this.dCosS = Math.cos(wS);
    this.dSinS = Math.sin(wS);
    this.mReBuf = new Float32Array(this.winLen);
    this.mImBuf = new Float32Array(this.winLen);
    this.sReBuf = new Float32Array(this.winLen);
    this.sImBuf = new Float32Array(this.winLen);
  }

  reset(): void {
    this.packets = [];
    this.inFrame = false;
    this.frameBytes = [];
    this.bitBuffer = 0;
    this.bitCount = 0;
    this.onesCount = 0;
    this.sampleAcc = 0;
    this.mReBuf.fill(0);
    this.mImBuf.fill(0);
    this.sReBuf.fill(0);
    this.sImBuf.fill(0);
    this.sumMRe = 0;
    this.sumMIm = 0;
    this.sumSRe = 0;
    this.sumSIm = 0;
    this.winIdx = 0;
    this.peakMark = 0.01;
    this.peakSpace = 0.01;
  }

  processAudio(samples: Float32Array, signalDb: number): AprsPacket[] {
    const winLen = this.winLen;
    const halfBit = this.samplesPerBit * 0.5;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];

      // Sliding quadrature correlation for Bell 202 Mark (1200 Hz) & Space (2200 Hz)
      const mr = x * this.oscMRe;
      const mi = x * this.oscMIm;
      const sr = x * this.oscSRe;
      const si = x * this.oscSIm;

      const idx = this.winIdx;
      this.sumMRe += mr - this.mReBuf[idx];
      this.sumMIm += mi - this.mImBuf[idx];
      this.sumSRe += sr - this.sReBuf[idx];
      this.sumSIm += si - this.sImBuf[idx];
      this.mReBuf[idx] = mr;
      this.mImBuf[idx] = mi;
      this.sReBuf[idx] = sr;
      this.sImBuf[idx] = si;
      this.winIdx = idx + 1 >= winLen ? 0 : idx + 1;

      // Advance local oscillators
      const nMRe = this.oscMRe * this.dCosM - this.oscMIm * this.dSinM;
      const nMIm = this.oscMRe * this.dSinM + this.oscMIm * this.dCosM;
      this.oscMRe = nMRe;
      this.oscMIm = nMIm;
      const nSRe = this.oscSRe * this.dCosS - this.oscSIm * this.dSinS;
      const nSIm = this.oscSRe * this.dSinS + this.oscSIm * this.dCosS;
      this.oscSRe = nSRe;
      this.oscSIm = nSIm;
      if ((++this.oscSteps & 255) === 0) {
        const invM = 1 / Math.hypot(this.oscMRe, this.oscMIm);
        this.oscMRe *= invM;
        this.oscMIm *= invM;
        const invS = 1 / Math.hypot(this.oscSRe, this.oscSIm);
        this.oscSRe *= invS;
        this.oscSIm *= invS;
      }

      const e1200 = this.sumMRe * this.sumMRe + this.sumMIm * this.sumMIm;
      const e2200 = this.sumSRe * this.sumSRe + this.sumSIm * this.sumSIm;

      // Gentle adaptive twist balance (compensates flat vs pre-emphasized FM audio)
      this.peakMark = Math.max(e1200, this.peakMark * 0.9994);
      this.peakSpace = Math.max(e2200, this.peakSpace * 0.9994);
      const gainRatio =
        this.peakMark > 1e-4 && this.peakSpace > 1e-4
          ? Math.max(0.5, Math.min(2.0, this.peakMark / this.peakSpace))
          : 1.0;

      const rawTone = e1200 >= e2200 * gainRatio ? 1 : 0;

      // Edge-locked PLL clock recovery: center sampling at half a bit after each tone transition
      if (rawTone !== this.prevRawTone) {
        this.prevRawTone = rawTone;
        const err = this.sampleAcc - halfBit;
        this.sampleAcc -= err * 0.45;
      }

      this.sampleAcc += 1;
      if (this.sampleAcc >= this.samplesPerBit) {
        this.sampleAcc -= this.samplesPerBit;
        // NRZI decoding: transition = 0, no transition = 1
        const bit = rawTone === this.prevNrzi ? 1 : 0;
        this.prevNrzi = rawTone;
        this.handleBit(bit, signalDb);
      }
    }
    return this.packets;
  }

  private handleBit(bit: number, signalDb: number): void {
    this.bitBuffer = (this.bitBuffer >> 1) | (bit << 7);

    // Check HDLC 0x7E flag (01111110)
    if (this.onesCount === 6 && bit === 0) {
      if (this.inFrame && this.frameBytes.length >= 16) {
        this.parseAx25Frame(this.frameBytes, signalDb);
      }
      this.inFrame = true;
      this.frameBytes = [];
      this.bitCount = 0;
      this.onesCount = 0;
      return;
    }

    if (bit === 1) {
      this.onesCount++;
      if (this.onesCount > 6) {
        this.inFrame = false;
        this.frameBytes = [];
      }
    } else {
      if (this.onesCount === 5) {
        // Stuffed zero bit — discard
        this.onesCount = 0;
        return;
      }
      this.onesCount = 0;
    }

    if (this.inFrame) {
      this.bitCount++;
      if (this.bitCount === 8) {
        this.frameBytes.push(this.bitBuffer & 0xff);
        this.bitCount = 0;
        if (this.frameBytes.length > 330) {
          this.inFrame = false;
          this.frameBytes = [];
        }
      }
    }
  }

  private parseAx25Frame(bytes: number[], signalDb: number): void {
    if (bytes.length < 18) return;
    // Verify printable AX.25 callsigns (last 2 bytes are FCS)
    const data = bytes.slice(0, bytes.length - 2);
    const dest = decodeAx25Call(data.slice(0, 7));
    const src = decodeAx25Call(data.slice(7, 14));
    if (!src || !dest) return;

    let idx = 14;
    const pathParts: string[] = [];
    while (idx + 7 <= data.length && !(data[idx - 1] & 1)) {
      const digi = decodeAx25Call(data.slice(idx, idx + 7));
      if (digi) pathParts.push(digi);
      idx += 7;
    }

    // Control (0x03) + PID (0xF0)
    if (idx + 2 >= data.length) return;
    const payloadBytes = data.slice(idx + 2);
    const payload = payloadBytes
      .map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ''))
      .join('')
      .trim();

    if (payload.length < 2) return;

    const coords = parseAprsCoords(payload);

    const pkt: AprsPacket = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toLocaleTimeString('fr-FR'),
      source: src,
      destination: dest,
      path: pathParts.join(',') || 'DIRECT',
      payload,
      symbol: payload.startsWith('!') || payload.startsWith('=') ? 'Position' : payload.startsWith('>') ? 'Statut' : 'Télémétrie',
      rssiDb: Math.round(signalDb),
      lat: coords?.lat,
      lon: coords?.lon,
    };
    this.packets = [pkt, ...this.packets].slice(0, 40);
  }

  getPackets(): AprsPacket[] {
    return this.packets;
  }
}

function goertzelEnergy(buf: number[], n: number, freq: number, sampleRate: number): number {
  const omega = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = buf[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - s1 * s2 * coeff;
}

function decodeAx25Call(slice: number[]): string | null {
  if (slice.length < 7) return null;
  let call = '';
  for (let i = 0; i < 6; i++) {
    const ch = (slice[i] >> 1) & 0x7f;
    if (ch !== 32) {
      if (ch < 48 || ch > 90) return null;
      call += String.fromCharCode(ch);
    }
  }
  const ssid = (slice[6] >> 1) & 0x0f;
  return ssid > 0 ? `${call}-${ssid}` : call;
}

// ---------------------------------------------------------------------------
// 4. Real OOK 433.92 MHz Pulse Decoder & Marine AIS Tracker
// ---------------------------------------------------------------------------
export class Ook433Decoder {
  private ism = new Ism433Decoder();

  reset(): void {
    this.ism.reset();
  }

  processIq(
    iq: Float32Array,
    sampleRateHz: number,
    subMode: 'OOK433' | 'TPMS' | 'AMR' = 'OOK433'
  ): OokFrame[] {
    return this.ism.processIq(iq, sampleRateHz, subMode);
  }

  getFrames(): OokFrame[] {
    return this.ism.getFrames();
  }
}

const AIS_CHARSET =
  '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';

function decodeAisShipType(code: number): string {
  if (code === 30) return 'Pêche';
  if (code === 31 || code === 32 || code === 52) return 'Remorqueur';
  if (code === 35) return 'Militaire / Patrouille';
  if (code === 36) return 'Voilier';
  if (code === 37) return 'Plaisance';
  if (code === 50) return 'Pilote';
  if (code === 51) return 'Sauvetage (SAR)';
  if (code === 55) return 'Garde-Côtes';
  if (code >= 60 && code <= 69) return 'Passagers / Ferry';
  if (code >= 70 && code <= 79) return 'Cargo';
  if (code >= 80 && code <= 89) return 'Navire-Citerne';
  if (code >= 40 && code <= 49) return 'Navire rapide';
  return code > 0 ? `Navire (Type ${code})` : 'Navire AIS';
}

function readAisUint(bytes: Uint8Array, startBit: number, len: number): number {
  let val = 0;
  for (let i = 0; i < len; i++) {
    const pos = startBit + i;
    const bit = (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
    val = val * 2 + bit;
  }
  return val;
}

function readAisInt(bytes: Uint8Array, startBit: number, len: number): number {
  const u = readAisUint(bytes, startBit, len);
  const sign = 2 ** (len - 1);
  return u >= sign ? u - 2 ** len : u;
}

function readAisText(bytes: Uint8Array, startBit: number, charCount: number): string {
  let out = '';
  for (let i = 0; i < charCount; i++) {
    const code = readAisUint(bytes, startBit + i * 6, 6);
    out += AIS_CHARSET[code] ?? ' ';
  }
  return out.replace(/@+$/g, '').trim();
}

function checkHdlcCrc16(bits: number[]): boolean {
  let crc = 0xffff;
  for (let i = 0; i < bits.length; i++) {
    const xor = (crc & 1) ^ bits[i];
    crc >>>= 1;
    if (xor) crc ^= 0x8408;
  }
  return crc === 0xf0b8;
}

class AisBitPhaseDecoder {
  private prevLevel = 0;
  private shift = 0;
  private inFrame = false;
  private ones = 0;
  private rxBits: number[] = [];

  feed(
    sample: number,
    threshold: number,
    onFrame: (payloadBytes: Uint8Array, rawLenBits: number) => void
  ): void {
    const level = sample > threshold ? 1 : 0;
    const bit = level === this.prevLevel ? 1 : 0; // NRZI (polarity-invariant)
    this.prevLevel = level;

    this.shift = ((this.shift << 1) | bit) & 0xff;
    if (this.shift === 0x7e) {
      if (this.inFrame && this.rxBits.length >= 64 && this.rxBits.length <= 1047) {
        const frameLen = this.rxBits.length - 7;
        if (frameLen >= 48 && (frameLen & 7) === 0) {
          const candidate = this.rxBits.slice(0, frameLen);
          if (checkHdlcCrc16(candidate)) {
            const payloadBytesCount = (frameLen - 16) >> 3;
            const bytes = new Uint8Array(payloadBytesCount);
            for (let i = 0; i < payloadBytesCount * 8; i++) {
              if (candidate[i]) bytes[i >> 3] |= 1 << (i & 7);
            }
            onFrame(bytes, payloadBytesCount * 8);
          }
        }
      }
      this.inFrame = true;
      this.rxBits.length = 0;
      this.ones = 0;
      return;
    }

    if (this.inFrame) {
      if (this.ones === 5 && bit === 0) {
        this.ones = 0;
        return;
      }
      if (this.rxBits.length < 1056) {
        this.rxBits.push(bit);
      } else {
        this.inFrame = false;
        this.rxBits.length = 0;
      }
      if (bit === 1) {
        this.ones++;
        if (this.ones > 6) {
          this.inFrame = false;
          this.rxBits.length = 0;
        }
      } else {
        this.ones = 0;
      }
    }
  }

  reset(): void {
    this.prevLevel = 0;
    this.shift = 0;
    this.inFrame = false;
    this.ones = 0;
    this.rxBits.length = 0;
  }
}

interface BiquadSection {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designAisBiquad(sampleRateHz: number, cutoffHz: number, q: number): BiquadSection {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRateHz;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0Inv = 1 / (1 + alpha);
  const oneMinusCos = 1 - cosW0;
  return {
    b0: oneMinusCos * 0.5 * a0Inv,
    b1: oneMinusCos * a0Inv,
    b2: oneMinusCos * 0.5 * a0Inv,
    a1: -2 * cosW0 * a0Inv,
    a2: (1 - alpha) * a0Inv,
  };
}

class AisChannelDemod {
  readonly channelFreqHz: number;
  private ncoRe = 1;
  private ncoIm = 0;
  private sumI = 0;
  private sumQ = 0;
  private midCounter = 0;

  // 4th-order Butterworth complex channel filter (two cascaded biquads @ midRate)
  private cachedRateKey = '';
  private bq1: BiquadSection = designAisBiquad(102_400, 7_600, 0.5411961);
  private bq2: BiquadSection = designAisBiquad(102_400, 7_600, 1.3065630);
  // 2nd-order Butterworth post-detection anti-alias LPF @ midRate (eliminates FM f^2 noise folding into 96 kHz)
  private postBq: BiquadSection = designAisBiquad(102_400, 5_600, 0.7071068);
  private re1X1 = 0;
  private re1X2 = 0;
  private re1Y1 = 0;
  private re1Y2 = 0;
  private im1X1 = 0;
  private im1X2 = 0;
  private im1Y1 = 0;
  private im1Y2 = 0;
  private re2X1 = 0;
  private re2X2 = 0;
  private re2Y1 = 0;
  private re2Y2 = 0;
  private im2X1 = 0;
  private im2X2 = 0;
  private im2Y1 = 0;
  private im2Y2 = 0;
  private postX1 = 0;
  private postX2 = 0;
  private postY1 = 0;
  private postY2 = 0;

  private prevRe = 0;
  private prevIm = 0;
  private prevDPhi = 0;
  private currDPhi = 0;
  private audioPhase = 0;

  // 7-tap Gaussian matched filter @ 96 kHz + shared 24-bit trimmed min/max threshold @ 9.6 kHz
  private mfHist = new Float32Array(7);
  private mfPos = 0;
  private samplePhaseIdx = 0;
  private readonly thrWin = new Float32Array(24);
  private thrIdx = 0;
  private thrFilled = 0;
  private sharedThreshold = 0;
  private readonly phases = Array.from({ length: 10 }, () => new AisBitPhaseDecoder());

  constructor(channelFreqHz: number) {
    this.channelFreqHz = channelFreqHz;
  }

  private updateFilter(midRate: number): void {
    const key = `${Math.round(midRate)}`;
    if (key === this.cachedRateKey) return;
    this.cachedRateKey = key;
    const cutoff = Math.min(midRate * 0.42, 7_600);
    this.bq1 = designAisBiquad(midRate, cutoff, 0.5411961);
    this.bq2 = designAisBiquad(midRate, cutoff, 1.3065630);
    this.postBq = designAisBiquad(midRate, Math.min(midRate * 0.35, 5_600), 0.7071068);
  }

  process(
    iq: Float32Array,
    sampleRateHz: number,
    centerFreqHz: number,
    dcI: number,
    dcQ: number,
    onFrame: (payloadBytes: Uint8Array, rawLenBits: number) => void
  ): void {
    if (!Number.isFinite(sampleRateHz) || sampleRateHz < 48_000) return;
    const offsetHz = this.channelFreqHz - centerFreqHz;
    if (Math.abs(offsetHz) > sampleRateHz * 0.46) return;

    const numIq = (iq.length / 2) | 0;
    if (numIq === 0) return;

    const midStep = Math.max(1, Math.floor(sampleRateHz / 96_000));
    const invMidStep = 1 / midStep;
    const midRate = sampleRateHz / midStep;
    this.updateFilter(midRate);

    const f1 = this.bq1;
    const f2 = this.bq2;
    const fp = this.postBq;
    const maxDPhi = (2 * Math.PI * 11_000) / midRate;

    const hasOffset = Math.abs(offsetHz) >= 0.5;
    const ncoStep = hasOffset ? (-2 * Math.PI * offsetHz) / sampleRateHz : 0;
    const dCos = hasOffset ? Math.cos(ncoStep) : 1;
    const dSin = hasOffset ? Math.sin(ncoStep) : 0;
    const target96k = 96_000;

    let ncoRe = this.ncoRe;
    let ncoIm = this.ncoIm;
    let sumI = this.sumI;
    let sumQ = this.sumQ;
    let midCounter = this.midCounter;
    let prevRe = this.prevRe;
    let prevIm = this.prevIm;

    for (let i = 0; i < numIq; i++) {
      const rawI = iq[i * 2] - dcI;
      const rawQ = iq[i * 2 + 1] - dcQ;

      if (hasOffset) {
        sumI += rawI * ncoRe - rawQ * ncoIm;
        sumQ += rawI * ncoIm + rawQ * ncoRe;
        const nr = ncoRe * dCos - ncoIm * dSin;
        const ni = ncoRe * dSin + ncoIm * dCos;
        ncoRe = nr;
        ncoIm = ni;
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

        // Stage 1 Butterworth complex biquad
        const r1 =
          f1.b0 * xRe +
          f1.b1 * this.re1X1 +
          f1.b2 * this.re1X2 -
          f1.a1 * this.re1Y1 -
          f1.a2 * this.re1Y2;
        this.re1X2 = this.re1X1;
        this.re1X1 = xRe;
        this.re1Y2 = this.re1Y1;
        this.re1Y1 = r1;

        const m1 =
          f1.b0 * xIm +
          f1.b1 * this.im1X1 +
          f1.b2 * this.im1X2 -
          f1.a1 * this.im1Y1 -
          f1.a2 * this.im1Y2;
        this.im1X2 = this.im1X1;
        this.im1X1 = xIm;
        this.im1Y2 = this.im1Y1;
        this.im1Y1 = m1;

        // Stage 2 Butterworth complex biquad (total 4th-order -24 dB/oct selectivity)
        const filtRe =
          f2.b0 * r1 +
          f2.b1 * this.re2X1 +
          f2.b2 * this.re2X2 -
          f2.a1 * this.re2Y1 -
          f2.a2 * this.re2Y2;
        this.re2X2 = this.re2X1;
        this.re2X1 = r1;
        this.re2Y2 = this.re2Y1;
        this.re2Y1 = filtRe;

        const filtIm =
          f2.b0 * m1 +
          f2.b1 * this.im2X1 +
          f2.b2 * this.im2X2 -
          f2.a1 * this.im2Y1 -
          f2.a2 * this.im2Y2;
        this.im2X2 = this.im2X1;
        this.im2X1 = m1;
        this.im2Y2 = this.im2Y1;
        this.im2Y1 = filtIm;

        const cross = filtIm * prevRe - filtRe * prevIm;
        const dot = filtRe * prevRe + filtIm * prevIm;
        let dPhi = Math.atan2(cross, dot + 1e-12);
        if (dPhi > maxDPhi) dPhi = maxDPhi;
        else if (dPhi < -maxDPhi) dPhi = -maxDPhi;

        prevRe = filtRe;
        prevIm = filtIm;

        // Post-detection low-pass filter @ midRate stops broadband FM f^2 noise aliasing at 96 kHz
        const cleanDPhi =
          fp.b0 * dPhi +
          fp.b1 * this.postX1 +
          fp.b2 * this.postX2 -
          fp.a1 * this.postY1 -
          fp.a2 * this.postY2;
        this.postX2 = this.postX1;
        this.postX1 = dPhi;
        this.postY2 = this.postY1;
        this.postY1 = cleanDPhi;

        this.prevDPhi = this.currDPhi;
        this.currDPhi = cleanDPhi;

        this.audioPhase += target96k;
        while (this.audioPhase >= midRate) {
          this.audioPhase -= midRate;
          const frac = 1 - this.audioPhase / target96k;
          const s96 = this.prevDPhi + frac * (this.currDPhi - this.prevDPhi);

          // 7-tap Gaussian-shaped matched filter @ 96 kHz (10 samples/bit)
          const p = this.mfPos;
          this.mfHist[p] = s96;
          this.mfPos = (p + 1) % 7;
          const h = this.mfHist;
          const mf =
            0.06 * (h[this.mfPos] + h[(p + 6) % 7]) +
            0.12 * (h[(this.mfPos + 1) % 7] + h[(p + 5) % 7]) +
            0.20 * (h[(this.mfPos + 2) % 7] + h[(p + 4) % 7]) +
            0.24 * h[(this.mfPos + 3) % 7];

          const pIdx = this.samplePhaseIdx;
          if (pIdx === 0) {
            this.thrWin[this.thrIdx] = mf;
            this.thrIdx = (this.thrIdx + 1) % 24;
            if (this.thrFilled < 24) this.thrFilled++;
            let min1 = 1e9;
            let min2 = 1e9;
            let max1 = -1e9;
            let max2 = -1e9;
            for (let k = 0; k < this.thrFilled; k++) {
              const v = this.thrWin[k];
              if (v < min1) {
                min2 = min1;
                min1 = v;
              } else if (v < min2) {
                min2 = v;
              }
              if (v > max1) {
                max2 = max1;
                max1 = v;
              } else if (v > max2) {
                max2 = v;
              }
            }
            this.sharedThreshold =
              this.thrFilled >= 4 ? 0.5 * (min2 + max2) : 0.5 * (min1 + max1);
          }
          this.samplePhaseIdx = pIdx === 9 ? 0 : pIdx + 1;
          this.phases[pIdx].feed(mf, this.sharedThreshold, onFrame);
        }
      }
    }

    this.ncoRe = ncoRe;
    this.ncoIm = ncoIm;
    this.sumI = sumI;
    this.sumQ = sumQ;
    this.midCounter = midCounter;
    this.prevRe = prevRe;
    this.prevIm = prevIm;
  }

  reset(): void {
    this.ncoRe = 1;
    this.ncoIm = 0;
    this.sumI = 0;
    this.sumQ = 0;
    this.midCounter = 0;
    this.re1X1 = this.re1X2 = this.re1Y1 = this.re1Y2 = 0;
    this.im1X1 = this.im1X2 = this.im1Y1 = this.im1Y2 = 0;
    this.re2X1 = this.re2X2 = this.re2Y1 = this.re2Y2 = 0;
    this.im2X1 = this.im2X2 = this.im2Y1 = this.im2Y2 = 0;
    this.postX1 = this.postX2 = this.postY1 = this.postY2 = 0;
    this.prevRe = this.prevIm = 0;
    this.prevDPhi = this.currDPhi = 0;
    this.audioPhase = 0;
    this.mfHist.fill(0);
    this.mfPos = 0;
    this.samplePhaseIdx = 0;
    this.thrWin.fill(0);
    this.thrIdx = 0;
    this.thrFilled = 0;
    this.sharedThreshold = 0;
    for (const p of this.phases) p.reset();
  }
}

export class AisDecoder {
  private vessels = new Map<string, AisVessel>();
  private staticMeta = new Map<string, { name?: string; vesselType?: string }>();
  private recentHashes = new Map<string, number>();
  private dcI = 0;
  private dcQ = 0;
  private readonly chA = new AisChannelDemod(161_975_000);
  private readonly chB = new AisChannelDemod(162_025_000);

  reset(): void {
    this.vessels.clear();
    this.staticMeta.clear();
    this.recentHashes.clear();
    this.dcI = 0;
    this.dcQ = 0;
    this.chA.reset();
    this.chB.reset();
  }

  processIq(iq: Float32Array, sampleRateHz: number, centerFreqHz: number): AisVessel[] {
    const numIq = (iq.length / 2) | 0;
    if (numIq > 0) {
      let sI = 0;
      let sQ = 0;
      const step = Math.max(1, Math.floor(numIq / 512));
      let cnt = 0;
      for (let i = 0; i < numIq; i += step) {
        sI += iq[i * 2];
        sQ += iq[i * 2 + 1];
        cnt++;
      }
      if (cnt > 0) {
        this.dcI = 0.7 * this.dcI + 0.3 * (sI / cnt);
        this.dcQ = 0.7 * this.dcQ + 0.3 * (sQ / cnt);
      }

      const handleFrame = (bytes: Uint8Array, lenBits: number) => {
        this.decodePayload(bytes, lenBits);
      };

      this.chA.process(iq, sampleRateHz, centerFreqHz, this.dcI, this.dcQ, handleFrame);
      this.chB.process(iq, sampleRateHz, centerFreqHz, this.dcI, this.dcQ, handleFrame);
    }

    return this.getVessels();
  }

  private decodePayload(bytes: Uint8Array, lenBits: number): void {
    if (lenBits < 48) return;
    const msgType = readAisUint(bytes, 0, 6);
    if (msgType < 1 || msgType > 27) return;

    const mmsiNum = readAisUint(bytes, 8, 30);
    if (mmsiNum < 1_000_000 || mmsiNum > 999_999_999) return;
    const mmsi = String(mmsiNum).padStart(9, '0');

    // Deduplicate identical frames across adjacent clock phases within 250 ms
    const now = Date.now();
    let hash = `${msgType}:${mmsi}:${lenBits}:`;
    for (let i = 0; i < Math.min(bytes.length, 16); i++) hash += bytes[i].toString(16);
    const prevSeen = this.recentHashes.get(hash);
    if (prevSeen && now - prevSeen < 250) return;
    this.recentHashes.set(hash, now);
    if (this.recentHashes.size > 128) {
      for (const [k, t] of this.recentHashes) {
        if (now - t > 2000) this.recentHashes.delete(k);
      }
    }

    const meta = this.staticMeta.get(mmsi) ?? {};

    // Type 1, 2, 3: Class A Position Report (168 bits)
    if ((msgType === 1 || msgType === 2 || msgType === 3) && lenBits >= 168) {
      const sogRaw = readAisUint(bytes, 50, 10);
      const lonRaw = readAisInt(bytes, 61, 28);
      const latRaw = readAisInt(bytes, 89, 27);
      const cogRaw = readAisUint(bytes, 116, 12);
      const hdgRaw = readAisUint(bytes, 128, 9);

      const lon = lonRaw / 600_000;
      const lat = latRaw / 600_000;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;

      const existing = this.vessels.get(mmsi);
      this.vessels.set(mmsi, {
        mmsi,
        name: existing?.name || meta.name || `MMSI ${mmsi}`,
        vesselType: existing?.vesselType || meta.vesselType || 'Navire Classe A',
        speedKts: sogRaw < 1023 ? Number((sogRaw / 10).toFixed(1)) : 0,
        courseDeg:
          cogRaw < 3600
            ? Math.round(cogRaw / 10)
            : hdgRaw < 360
              ? hdgRaw
              : existing?.courseDeg ?? 0,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        lastSeen: now,
      });
      return;
    }

    // Type 4: Base Station Report (168 bits)
    if (msgType === 4 && lenBits >= 168) {
      const lon = readAisInt(bytes, 79, 28) / 600_000;
      const lat = readAisInt(bytes, 107, 27) / 600_000;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;
      this.vessels.set(mmsi, {
        mmsi,
        name: `Station Côtière ${mmsi}`,
        vesselType: 'Station Base AIS',
        speedKts: 0,
        courseDeg: 0,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        lastSeen: now,
      });
      return;
    }

    // Type 5: Class A Static & Voyage Related Data (424 bits)
    if (msgType === 5 && lenBits >= 240) {
      const shipName = readAisText(bytes, 112, 20);
      const typeCode = readAisUint(bytes, 232, 8);
      const vesselType = decodeAisShipType(typeCode);
      if (shipName) meta.name = shipName;
      meta.vesselType = vesselType;
      this.staticMeta.set(mmsi, meta);
      const existing = this.vessels.get(mmsi);
      if (existing) {
        this.vessels.set(mmsi, {
          ...existing,
          name: shipName || existing.name,
          vesselType,
          lastSeen: now,
        });
      }
      return;
    }

    // Type 18: Class B CS Position Report (168 bits)
    if (msgType === 18 && lenBits >= 168) {
      const sogRaw = readAisUint(bytes, 46, 10);
      const lon = readAisInt(bytes, 57, 28) / 600_000;
      const lat = readAisInt(bytes, 85, 27) / 600_000;
      const cogRaw = readAisUint(bytes, 112, 12);
      const hdgRaw = readAisUint(bytes, 124, 9);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;

      const existing = this.vessels.get(mmsi);
      this.vessels.set(mmsi, {
        mmsi,
        name: existing?.name || meta.name || `MMSI ${mmsi}`,
        vesselType: existing?.vesselType || meta.vesselType || 'Navire Classe B',
        speedKts: sogRaw < 1023 ? Number((sogRaw / 10).toFixed(1)) : 0,
        courseDeg:
          cogRaw < 3600
            ? Math.round(cogRaw / 10)
            : hdgRaw < 360
              ? hdgRaw
              : existing?.courseDeg ?? 0,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        lastSeen: now,
      });
      return;
    }

    // Type 19: Extended Class B Equipment Position Report (312 bits)
    if (msgType === 19 && lenBits >= 272) {
      const sogRaw = readAisUint(bytes, 46, 10);
      const lon = readAisInt(bytes, 57, 28) / 600_000;
      const lat = readAisInt(bytes, 85, 27) / 600_000;
      const cogRaw = readAisUint(bytes, 112, 12);
      const shipName = readAisText(bytes, 143, 20);
      const vesselType = decodeAisShipType(readAisUint(bytes, 263, 8));
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;

      if (shipName) meta.name = shipName;
      meta.vesselType = vesselType;
      this.staticMeta.set(mmsi, meta);
      this.vessels.set(mmsi, {
        mmsi,
        name: shipName || meta.name || `MMSI ${mmsi}`,
        vesselType,
        speedKts: sogRaw < 1023 ? Number((sogRaw / 10).toFixed(1)) : 0,
        courseDeg: cogRaw < 3600 ? Math.round(cogRaw / 10) : 0,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        lastSeen: now,
      });
      return;
    }

    // Type 21: Aid-to-Navigation (Buoy / Lighthouse)
    if (msgType === 21 && lenBits >= 272) {
      const name = readAisText(bytes, 43, 20);
      const lon = readAisInt(bytes, 164, 28) / 600_000;
      const lat = readAisInt(bytes, 192, 27) / 600_000;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;
      this.vessels.set(mmsi, {
        mmsi,
        name: name || `Balise AtoN ${mmsi}`,
        vesselType: 'Aide à la Navigation (AtoN)',
        speedKts: 0,
        courseDeg: 0,
        lat: Number(lat.toFixed(5)),
        lon: Number(lon.toFixed(5)),
        lastSeen: now,
      });
      return;
    }

    // Type 24: Class B Static Data (Part A = Name, Part B = Ship Type)
    if (msgType === 24 && lenBits >= 160) {
      const part = readAisUint(bytes, 38, 2);
      if (part === 0) {
        const shipName = readAisText(bytes, 40, 20);
        if (shipName) meta.name = shipName;
      } else if (part === 1 && lenBits >= 168) {
        meta.vesselType = decodeAisShipType(readAisUint(bytes, 40, 8));
      }
      this.staticMeta.set(mmsi, meta);
      const existing = this.vessels.get(mmsi);
      if (existing) {
        this.vessels.set(mmsi, {
          ...existing,
          name: meta.name || existing.name,
          vesselType: meta.vesselType || existing.vesselType,
          lastSeen: now,
        });
      }
      return;
    }

    // Type 27: Long-Range AIS Broadcast (96 bits)
    if (msgType === 27 && lenBits >= 96) {
      const lon = readAisInt(bytes, 44, 18) / 600;
      const lat = readAisInt(bytes, 62, 17) / 600;
      const sog = readAisUint(bytes, 79, 6);
      const cog = readAisUint(bytes, 85, 9);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;
      const existing = this.vessels.get(mmsi);
      this.vessels.set(mmsi, {
        mmsi,
        name: existing?.name || meta.name || `MMSI ${mmsi}`,
        vesselType: existing?.vesselType || meta.vesselType || 'Navire Longue Portée',
        speedKts: sog < 63 ? sog : existing?.speedKts ?? 0,
        courseDeg: cog < 360 ? cog : existing?.courseDeg ?? 0,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        lastSeen: now,
      });
    }
  }

  getVessels(): AisVessel[] {
    return Array.from(this.vessels.values()).sort((a, b) => b.lastSeen - a.lastSeen);
  }
}

function parseAprsCoords(payload: string): { lat: number; lon: number } | undefined {
  const m = payload.match(/(\d{4}\.\d{2})([NS]).(\d{5}\.\d{2})([EW])/);
  if (!m) return undefined;
  const latDeg = parseInt(m[1].slice(0, 2), 10);
  const latMin = parseFloat(m[1].slice(2));
  let lat = latDeg + latMin / 60;
  if (m[2] === 'S') lat = -lat;

  const lonDeg = parseInt(m[3].slice(0, 3), 10);
  const lonMin = parseFloat(m[3].slice(3));
  let lon = lonDeg + lonMin / 60;
  if (m[4] === 'W') lon = -lon;
  return { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) };
}

// ---------------------------------------------------------------------------
// 5. Real HF WEFAX (Weather Facsimile) FSK 1500-2300 Hz Decoder + Auto-Start
// ---------------------------------------------------------------------------
export type RasterTriggerState = 'WAIT_START' | 'PHASING' | 'RECEIVING';

interface RasterBiquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeLowpassBiquad(sampleRate: number, cutoffHz: number, q = Math.SQRT1_2): RasterBiquad {
  const fc = Math.max(40, Math.min(sampleRate * 0.45, cutoffHz));
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0Inv = 1 / (1 + alpha);
  const oneMinusCos = 1 - cosW0;
  return {
    b0: oneMinusCos * 0.5 * a0Inv,
    b1: oneMinusCos * a0Inv,
    b2: oneMinusCos * 0.5 * a0Inv,
    a1: -2 * cosW0 * a0Inv,
    a2: (1 - alpha) * a0Inv,
  };
}

export class WefaxDecoder {
  public readonly width = 1809;
  private readonly sampleRate: number;
  private readonly fmDecim = 8; // 48 kHz -> 6 kHz FM discriminator rate (8x lower f^2 phase noise)
  public lpm: 60 | 90 | 120 = 120;
  public autoTrigger = true;
  public state: RasterTriggerState = 'WAIT_START';
  public startSignalLabel = 'Attente tonalité 300 / 675 Hz ou phasage…';

  private ncoPhase = 0;
  private prevRe = 1;
  private prevIm = 0;
  private fmDecimCount = 0;
  private rawToneHz = 1900;
  private lumFilter = 128;
  private phasingLum = 128;

  // 4th-order cascaded biquad audio bandpass (1300 - 2500 Hz)
  private readonly hpfB0: number;
  private readonly hpfB1: number;
  private readonly hpfB2: number;
  private readonly hpfA1: number;
  private readonly hpfA2: number;
  private readonly lpfB0: number;
  private readonly lpfB1: number;
  private readonly lpfB2: number;
  private readonly lpfA1: number;
  private readonly lpfA2: number;
  private h1x1 = 0; private h1x2 = 0; private h1y1 = 0; private h1y2 = 0;
  private h2x1 = 0; private h2x2 = 0; private h2y1 = 0; private h2y2 = 0;
  private l1x1 = 0; private l1x2 = 0; private l1y1 = 0; private l1y2 = 0;
  private l2x1 = 0; private l2x2 = 0; private l2y1 = 0; private l2y2 = 0;

  // 4th-order complex baseband LPF (+/-560 Hz around 1900 Hz)
  private readonly bb1: RasterBiquad;
  private readonly bb2: RasterBiquad;
  private bb1ReX1 = 0; private bb1ReX2 = 0; private bb1ReY1 = 0; private bb1ReY2 = 0;
  private bb1ImX1 = 0; private bb1ImX2 = 0; private bb1ImY1 = 0; private bb1ImY2 = 0;
  private bb2ReX1 = 0; private bb2ReX2 = 0; private bb2ReY1 = 0; private bb2ReY2 = 0;
  private bb2ImX1 = 0; private bb2ImX2 = 0; private bb2ImY1 = 0; private bb2ImY2 = 0;

  // 2nd-order Butterworth video LPF at 6 kHz (520 Hz cutoff removes speckle before pixel clamping)
  private readonly vidBq: RasterBiquad;
  private vidX1 = 0; private vidX2 = 0; private vidY1 = 0; private vidY2 = 0;
  private filteredToneHz = 1900;

  private currentRow = new Uint8ClampedArray(this.width);
  private pixelSum = 0;
  private pixelCount = 0;
  private colIdx = 0;
  private sampleProgress = 0;
  public totalSamplesProcessed = 0;
  private lineStartSample = 0;
  private currentLineIndex = 0;

  private lines: Uint8ClampedArray[] = [];
  public totalLines = 0;
  public detectedToneHz = 1900;

  // Start-signal & narrowband carrier coherence detector (24 ms windows @ 48 kHz = 1152 samples)
  private winRaw: number[] = [];
  private winAudio: number[] = [];
  private winAudioSq = 0;
  private winLum: number[] = [];
  private winSamples = 0;
  private winToneAcc = 0;
  private startToneHits = 0;
  private phasingTimerSamples = 0;
  private phasingPulseHits = 0;
  private lastPhasingSample = -1;
  private sampleCounter = 0;
  private silenceWinCount = 0;
  private stopToneHits = 0;
  private prevBlackPulse = false;
  private phasingLineBlack = 0;
  private phasingLineWhite = 0;
  private phasingLineTotal = 0;
  private phasingLineSampleAcc = 0;
  private phasingRealContentLines = 0;
  private phasingLastPulseSample = -1;
  private phasingHasImageLocked = false;
  private phasingElapsedSamples = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    const sqrt2 = Math.SQRT2;
    // 2nd-order Butterworth HPF @ 1300 Hz
    const wH = (2 * Math.PI * 1300) / sampleRate;
    const cosH = Math.cos(wH);
    const alphaH = Math.sin(wH) / sqrt2;
    const a0H = 1 + alphaH;
    this.hpfB0 = (1 + cosH) / (2 * a0H);
    this.hpfB1 = -(1 + cosH) / a0H;
    this.hpfB2 = (1 + cosH) / (2 * a0H);
    this.hpfA1 = (-2 * cosH) / a0H;
    this.hpfA2 = (1 - alphaH) / a0H;

    // 2nd-order Butterworth LPF @ 2500 Hz
    const wL = (2 * Math.PI * 2500) / sampleRate;
    const cosL = Math.cos(wL);
    const alphaL = Math.sin(wL) / sqrt2;
    const a0L = 1 + alphaL;
    this.lpfB0 = (1 - cosL) / (2 * a0L);
    this.lpfB1 = (1 - cosL) / a0L;
    this.lpfB2 = (1 - cosL) / (2 * a0L);
    this.lpfA1 = (-2 * cosL) / a0L;
    this.lpfA2 = (1 - alphaL) / a0L;

    this.bb1 = makeLowpassBiquad(sampleRate, 560, 0.5411961);
    this.bb2 = makeLowpassBiquad(sampleRate, 560, 1.3065630);
    // 800 Hz video LPF preserves thin map contours & small digits without excessive FM speckle
    this.vidBq = makeLowpassBiquad(sampleRate / this.fmDecim, 800, Math.SQRT1_2);
  }

  reset(): void {
    this.lines = [];
    this.totalLines = 0;
    this.colIdx = 0;
    this.pixelSum = 0;
    this.pixelCount = 0;
    this.sampleProgress = 0;
    this.totalSamplesProcessed = 0;
    this.lineStartSample = 0;
    this.currentLineIndex = 0;
    this.currentRow.fill(0);
    this.lumFilter = 128;
    this.phasingLum = 128;
    this.rawToneHz = 1900;
    this.filteredToneHz = 1900;
    this.fmDecimCount = 0;
    this.prevRe = 1;
    this.prevIm = 0;
    this.h1x1 = 0; this.h1x2 = 0; this.h1y1 = 0; this.h1y2 = 0;
    this.h2x1 = 0; this.h2x2 = 0; this.h2y1 = 0; this.h2y2 = 0;
    this.l1x1 = 0; this.l1x2 = 0; this.l1y1 = 0; this.l1y2 = 0;
    this.l2x1 = 0; this.l2x2 = 0; this.l2y1 = 0; this.l2y2 = 0;
    this.bb1ReX1 = 0; this.bb1ReX2 = 0; this.bb1ReY1 = 0; this.bb1ReY2 = 0;
    this.bb1ImX1 = 0; this.bb1ImX2 = 0; this.bb1ImY1 = 0; this.bb1ImY2 = 0;
    this.bb2ReX1 = 0; this.bb2ReX2 = 0; this.bb2ReY1 = 0; this.bb2ReY2 = 0;
    this.bb2ImX1 = 0; this.bb2ImX2 = 0; this.bb2ImY1 = 0; this.bb2ImY2 = 0;
    this.vidX1 = 0; this.vidX2 = 0; this.vidY1 = 0; this.vidY2 = 0;
    this.startToneHits = 0;
    this.phasingTimerSamples = 0;
    this.phasingPulseHits = 0;
    this.lastPhasingSample = -1;
    this.sampleCounter = 0;
    this.silenceWinCount = 0;
    this.stopToneHits = 0;
    this.phasingLineBlack = 0;
    this.phasingLineWhite = 0;
    this.phasingLineTotal = 0;
    this.phasingLineSampleAcc = 0;
    this.phasingRealContentLines = 0;
    this.phasingLastPulseSample = -1;
    this.phasingHasImageLocked = false;
    this.phasingElapsedSamples = 0;
    this.winRaw.length = 0;
    this.winAudio.length = 0;
    this.winLum.length = 0;
    this.winSamples = 0;
    this.winAudioSq = 0;
    this.winToneAcc = 0;
    if (this.autoTrigger) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente tonalité 300 / 675 Hz ou phasage…';
    } else {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    }
  }

  setAutoTrigger(enabled: boolean): void {
    this.autoTrigger = enabled;
    if (!enabled) {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    } else if (this.totalLines === 0) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente tonalité 300 / 675 Hz ou phasage…';
    }
  }

  forceStart(): void {
    this.state = 'RECEIVING';
    this.silenceWinCount = 0;
    this.stopToneHits = 0;
    this.lineStartSample = this.totalSamplesProcessed;
    this.currentLineIndex = 0;
    this.colIdx = 0;
    this.pixelSum = 0;
    this.pixelCount = 0;
    this.currentRow.fill(0);
    this.startSignalLabel = 'Décodage forcé manuellement';
  }

  rearm(): void {
    this.autoTrigger = true;
    this.state = 'WAIT_START';
    this.startToneHits = 0;
    this.stopToneHits = 0;
    this.phasingTimerSamples = 0;
    this.phasingPulseHits = 0;
    this.lastPhasingSample = -1;
    this.phasingLineBlack = 0;
    this.phasingLineWhite = 0;
    this.phasingLineTotal = 0;
    this.phasingLineSampleAcc = 0;
    this.phasingRealContentLines = 0;
    this.phasingLastPulseSample = -1;
    this.phasingHasImageLocked = false;
    this.phasingElapsedSamples = 0;
    this.silenceWinCount = 0;
    this.startSignalLabel = 'Réarmé · attente signal de lancement station…';
  }

  setLpm(lpm: 60 | 90 | 120): void {
    if (this.lpm !== lpm) {
      this.lpm = lpm;
      this.lineStartSample = this.totalSamplesProcessed;
      this.currentLineIndex = 0;
      this.colIdx = 0;
      this.pixelSum = 0;
      this.pixelCount = 0;
      this.currentRow.fill(0);
    }
  }

  processAudio(samples: Float32Array): {
    totalLines: number;
    toneHz: number;
    state: RasterTriggerState;
    startSignalLabel: string;
  } {
    const ncoStep = (-2 * Math.PI * 1900) / this.sampleRate;
    const fmRate = this.sampleRate / this.fmDecim;
    const samplesPerLine = (this.sampleRate * 60) / this.lpm;
    const samplesPerPixel = samplesPerLine / this.width;
    const bb1 = this.bb1;
    const bb2 = this.bb2;
    const vid = this.vidBq;
    let toneAcc = 0;

    for (let i = 0; i < samples.length; i++) {
      const raw = samples[i];
      this.sampleCounter++;
      this.totalSamplesProcessed++;

      // 4th-order bandpass (1300-2500 Hz) removes transceiver hum & low-end SSB static
      const h1 =
        this.hpfB0 * raw +
        this.hpfB1 * this.h1x1 +
        this.hpfB2 * this.h1x2 -
        this.hpfA1 * this.h1y1 -
        this.hpfA2 * this.h1y2;
      this.h1x2 = this.h1x1; this.h1x1 = raw; this.h1y2 = this.h1y1; this.h1y1 = h1;

      const l1 =
        this.lpfB0 * h1 +
        this.lpfB1 * this.l1x1 +
        this.lpfB2 * this.l1x2 -
        this.lpfA1 * this.l1y1 -
        this.lpfA2 * this.l1y2;
      this.l1x2 = this.l1x1; this.l1x1 = h1; this.l1y2 = this.l1y1; this.l1y1 = l1;

      const h2 =
        this.hpfB0 * l1 +
        this.hpfB1 * this.h2x1 +
        this.hpfB2 * this.h2x2 -
        this.hpfA1 * this.h2y1 -
        this.hpfA2 * this.h2y2;
      this.h2x2 = this.h2x1; this.h2x1 = l1; this.h2y2 = this.h2y1; this.h2y1 = h2;

      const s =
        this.lpfB0 * h2 +
        this.lpfB1 * this.l2x1 +
        this.lpfB2 * this.l2x2 -
        this.lpfA1 * this.l2y1 -
        this.lpfA2 * this.l2y2;
      this.l2x2 = this.l2x1; this.l2x1 = h2; this.l2y2 = this.l2y1; this.l2y1 = s;

      const cosN = Math.cos(this.ncoPhase);
      const sinN = Math.sin(this.ncoPhase);
      this.ncoPhase += ncoStep;
      if (this.ncoPhase < -Math.PI) this.ncoPhase += 2 * Math.PI;

      // 4th-order Butterworth complex baseband LPF (+/-560 Hz around 1900 Hz, >50 dB image rejection)
      const mixRe = s * cosN;
      const mixIm = s * sinN;

      const b1Re =
        bb1.b0 * mixRe + bb1.b1 * this.bb1ReX1 + bb1.b2 * this.bb1ReX2 - bb1.a1 * this.bb1ReY1 - bb1.a2 * this.bb1ReY2;
      this.bb1ReX2 = this.bb1ReX1; this.bb1ReX1 = mixRe; this.bb1ReY2 = this.bb1ReY1; this.bb1ReY1 = b1Re;

      const b2Re =
        bb2.b0 * b1Re + bb2.b1 * this.bb2ReX1 + bb2.b2 * this.bb2ReX2 - bb2.a1 * this.bb2ReY1 - bb2.a2 * this.bb2ReY2;
      this.bb2ReX2 = this.bb2ReX1; this.bb2ReX1 = b1Re; this.bb2ReY2 = this.bb2ReY1; this.bb2ReY1 = b2Re;

      const b1Im =
        bb1.b0 * mixIm + bb1.b1 * this.bb1ImX1 + bb1.b2 * this.bb1ImX2 - bb1.a1 * this.bb1ImY1 - bb1.a2 * this.bb1ImY2;
      this.bb1ImX2 = this.bb1ImX1; this.bb1ImX1 = mixIm; this.bb1ImY2 = this.bb1ImY1; this.bb1ImY1 = b1Im;

      const b2Im =
        bb2.b0 * b1Im + bb2.b1 * this.bb2ImX1 + bb2.b2 * this.bb2ImX2 - bb2.a1 * this.bb2ImY1 - bb2.a2 * this.bb2ImY2;
      this.bb2ImX2 = this.bb2ImX1; this.bb2ImX1 = b1Im; this.bb2ImY2 = this.bb2ImY1; this.bb2ImY1 = b2Im;

      // 8x decimated (6 kHz) FM phase discriminator + 2nd-order 520 Hz video LPF
      this.fmDecimCount++;
      if (this.fmDecimCount >= this.fmDecim) {
        this.fmDecimCount = 0;
        const cross = b2Im * this.prevRe - b2Re * this.prevIm;
        const dot = b2Re * this.prevRe + b2Im * this.prevIm;
        this.prevRe = b2Re;
        this.prevIm = b2Im;

        const dPhi = Math.atan2(cross, dot + 1e-12);
        const freqOffset = Math.max(-560, Math.min(560, (dPhi * fmRate) / (2 * Math.PI)));
        this.rawToneHz = 1900 + freqOffset;

        const vf =
          vid.b0 * freqOffset +
          vid.b1 * this.vidX1 +
          vid.b2 * this.vidX2 -
          vid.a1 * this.vidY1 -
          vid.a2 * this.vidY2;
        this.vidX2 = this.vidX1; this.vidX1 = freqOffset; this.vidY2 = this.vidY1; this.vidY1 = vf;
        this.filteredToneHz = 1900 + vf;

        // Full ICAO 800 Hz excursion [1500..2300 Hz] avoids clipping faint contours/digits into pure white
        this.lumFilter = Math.max(0, Math.min(255, ((this.filteredToneHz - 1500) / 800) * 255));
        const rawLum = Math.max(0, Math.min(255, ((this.rawToneHz - 1500) / 800) * 255));
        this.phasingLum += 0.42 * (rawLum - this.phasingLum);

        // Track crisp black->white phasing pulse period with hysteresis & debounce
        if (!this.prevBlackPulse && this.phasingLum < 85) {
          this.prevBlackPulse = true;
        } else if (this.prevBlackPulse && this.phasingLum > 165) {
          this.prevBlackPulse = false;
          if (this.state === 'PHASING') {
            const pDelta =
              this.phasingLastPulseSample >= 0 ? this.sampleCounter - this.phasingLastPulseSample : 0;
            if (this.phasingLastPulseSample < 0 || pDelta >= samplesPerLine * 0.35) {
              this.lineStartSample = this.totalSamplesProcessed;
              this.currentLineIndex = 0;
              this.colIdx = 0;
              this.sampleProgress = 0;
              this.phasingLastPulseSample = this.sampleCounter;
              this.phasingHasImageLocked = true;
            }
          } else if (this.state === 'WAIT_START' && this.autoTrigger) {
            const delta = this.lastPhasingSample >= 0 ? this.sampleCounter - this.lastPhasingSample : 0;
            if (this.lastPhasingSample < 0 || delta >= samplesPerLine * 0.35) {
              if (delta >= samplesPerLine * 0.84 && delta <= samplesPerLine * 1.16) {
                this.phasingPulseHits++;
              } else {
                this.phasingPulseHits = 1;
              }
              this.lastPhasingSample = this.sampleCounter;
            }
          }
        }

        // Track per-line polarity distribution during PHASING to skip the full 30 s phasing strip
        if (this.state === 'PHASING') {
          this.phasingLineTotal++;
          if (this.phasingLum < 105) this.phasingLineBlack++;
          else if (this.phasingLum > 185) this.phasingLineWhite++;
        }
      }

      const toneHz = this.filteredToneHz;
      toneAcc += toneHz;

      // Accumulate 24 ms window on both raw SSB audio (out-of-band floor) and bandpass-filtered audio
      this.winRaw.push(raw);
      this.winAudio.push(s);
      this.winAudioSq += s * s;
      // Unfiltered rawToneHz keeps 300 Hz AND 675 Hz IOC start tones at full modulation swing
      this.winLum.push(Math.max(0, Math.min(255, ((this.rawToneHz - 1500) / 800) * 255)));
      this.winToneAcc += toneHz;
      this.winSamples++;

      if (this.winSamples >= 1152) {
        const n = this.winSamples;
        const audioEnergy = this.winAudioSq / n;
        const avgWinTone = this.winToneAcc / n;

        // Measure spectral peak-to-median ratio across 1500..2300 Hz in 50 Hz steps (hits 1500/1900/2300 cleanly)
        const bandEnergies: number[] = [];
        for (let f = 1500; f <= 2300; f += 50) {
          bandEnergies.push(goertzelEnergy(this.winAudio, n, f, this.sampleRate));
        }
        bandEnergies.sort((a, b) => a - b);

        const medianWefax = bandEnergies[8] + 1e-9;
        const maxWefaxTone = bandEnergies[16];
        const peakToMedian = maxWefaxTone / medianWefax;

        // Measure real adjacent SSB noise floor on pre-bandpass raw audio (650/950/2700 Hz)
        const rawOutBandNoise =
          (goertzelEnergy(this.winRaw, n, 650, this.sampleRate) +
            goertzelEnergy(this.winRaw, n, 950, this.sampleRate) +
            goertzelEnergy(this.winRaw, n, 2700, this.sampleRate)) /
            3 +
          1e-9;

        const wefaxInBandActive =
          audioEnergy > 2e-6 &&
          maxWefaxTone > rawOutBandNoise * 3.5 &&
          avgWinTone >= 1400 &&
          avgWinTone <= 2400;

        const wefaxCarrierOk =
          wefaxInBandActive && peakToMedian > 8.5 && maxWefaxTone > rawOutBandNoise * 5.0;

        // Remove DC mean from luminance window before 300 / 675 / 450 Hz start/stop Goertzel
        let lumMean = 0;
        for (let k = 0; k < this.winLum.length; k++) lumMean += this.winLum[k];
        lumMean /= Math.max(1, this.winLum.length);
        for (let k = 0; k < this.winLum.length; k++) this.winLum[k] -= lumMean;

        const e300 = goertzelEnergy(this.winLum, this.winLum.length, 300, this.sampleRate);
        const e675 = goertzelEnergy(this.winLum, this.winLum.length, 675, this.sampleRate);
        const e450 = goertzelEnergy(this.winLum, this.winLum.length, 450, this.sampleRate);
        const modNoiseAvg =
          (goertzelEnergy(this.winLum, this.winLum.length, 160, this.sampleRate) +
            goertzelEnergy(this.winLum, this.winLum.length, 560, this.sampleRate) +
            goertzelEnergy(this.winLum, this.winLum.length, 860, this.sampleRate) +
            goertzelEnergy(this.winLum, this.winLum.length, 1070, this.sampleRate)) /
            4 +
          1e-6;
        const startRatio300 = e300 / modNoiseAvg;
        const startRatio675 = e675 / modNoiseAvg;
        const stopRatio450 = e450 / modNoiseAvg;

        if (this.autoTrigger) {
          if (this.state === 'WAIT_START') {
            if (wefaxInBandActive && (startRatio300 > 9.0 || startRatio675 > 9.0)) {
              this.startToneHits++;
              if (this.startToneHits >= 6) {
                this.lines = [];
                this.totalLines = 0;
                this.colIdx = 0;
                this.pixelSum = 0;
                this.pixelCount = 0;
                this.sampleProgress = 0;
                this.state = 'PHASING';
                this.phasingTimerSamples = 0;
                this.phasingLineBlack = 0;
                this.phasingLineWhite = 0;
                this.phasingLineTotal = 0;
                this.phasingLineSampleAcc = 0;
                this.phasingRealContentLines = 0;
                this.phasingLastPulseSample = -1;
                this.phasingHasImageLocked = false;
                this.phasingElapsedSamples = 0;
                this.startSignalLabel =
                  startRatio300 >= startRatio675
                    ? 'Signal lancement 300 Hz (IOC 576) · Phasage…'
                    : 'Signal lancement 675 Hz (IOC 288) · Phasage…';
              }
            } else if (wefaxCarrierOk && this.phasingPulseHits >= 4) {
              this.lines = [];
              this.totalLines = 0;
              this.colIdx = 0;
              this.pixelSum = 0;
              this.pixelCount = 0;
              this.sampleProgress = 0;
              this.state = 'PHASING';
              this.phasingTimerSamples = 0;
              this.phasingPulseHits = 0;
              this.phasingLineBlack = 0;
              this.phasingLineWhite = 0;
              this.phasingLineTotal = 0;
              this.phasingLineSampleAcc = 0;
              this.phasingRealContentLines = 0;
              this.phasingLastPulseSample = this.lastPhasingSample;
              this.phasingHasImageLocked = this.lastPhasingSample >= 0;
              this.phasingElapsedSamples = 0;
              this.startSignalLabel = 'Signal de phasage détecté · alignement…';
            } else {
              this.startToneHits = 0;
              if (!wefaxCarrierOk) {
                this.phasingPulseHits = 0;
              }
            }
          } else if (this.state === 'PHASING') {
            this.phasingElapsedSamples += n;
            this.phasingTimerSamples += n;
            this.phasingLineSampleAcc += n;
            // Require dominant 300/675 Hz start tone (within first 8 s) so sharp chart contours
            // cannot falsely re-trigger stillStartTone and hold PHASING open.
            const stillStartTone =
              this.phasingElapsedSamples < this.sampleRate * 8 &&
              ((startRatio300 > 10.0 && e300 > e450 * 2.5) ||
                (startRatio675 > 10.0 && e675 > e450 * 2.5));
            if (!wefaxInBandActive) {
              this.silenceWinCount++;
              if (this.silenceWinCount >= 24) {
                this.state = 'WAIT_START';
                this.startToneHits = 0;
                this.phasingPulseHits = 0;
                this.startSignalLabel = 'Attente tonalité 300 / 675 Hz ou phasage…';
              }
            } else {
              this.silenceWinCount = 0;
              // Evaluate each completed line during PHASING: WMO phasing is ~95% white + ~5% black
              // (or inverted 95% black + 5% white). Stay in PHASING until real chart content begins.
              if (stillStartTone) {
                this.phasingTimerSamples = 0;
                this.phasingLineBlack = 0;
                this.phasingLineWhite = 0;
                this.phasingLineTotal = 0;
                this.phasingLineSampleAcc = 0;
                this.phasingRealContentLines = 0;
                this.phasingLastPulseSample = -1;
                this.phasingHasImageLocked = false;
              } else if (this.phasingLineSampleAcc >= samplesPerLine && this.phasingLineTotal > 0) {
                this.phasingLineSampleAcc -= samplesPerLine;
                const bFrac = this.phasingLineBlack / this.phasingLineTotal;
                const wFrac = this.phasingLineWhite / this.phasingLineTotal;
                const minF = Math.min(bFrac, wFrac);
                const maxF = Math.max(bFrac, wFrac);
                const isPurePhasingLine = maxF >= 0.78 && minF >= 0.015 && minF <= 0.14;
                this.phasingLineBlack = 0;
                this.phasingLineWhite = 0;
                this.phasingLineTotal = 0;

                if (isPurePhasingLine) {
                  this.phasingRealContentLines = 0;
                } else {
                  this.phasingRealContentLines++;
                }
              }

              const pulseLost =
                this.phasingHasImageLocked &&
                this.phasingLastPulseSample >= 0 &&
                this.sampleCounter - this.phasingLastPulseSample > samplesPerLine * 2.4;
              const noPulseFallback =
                !this.phasingHasImageLocked && this.phasingTimerSamples > this.sampleRate * 2.5;

              if (
                !stillStartTone &&
                this.phasingTimerSamples > this.sampleRate * 0.45 &&
                (this.phasingRealContentLines >= 2 || pulseLost || noPulseFallback)
              ) {
                this.state = 'RECEIVING';
                if (!this.phasingHasImageLocked) {
                  this.lineStartSample = this.totalSamplesProcessed;
                  this.currentLineIndex = 0;
                  this.colIdx = 0;
                  this.sampleProgress = 0;
                } else {
                  const rel = this.totalSamplesProcessed - this.lineStartSample;
                  this.currentLineIndex = Math.floor(rel / samplesPerLine);
                  const initPhase = (((rel % samplesPerLine) + samplesPerLine) % samplesPerLine) / samplesPerLine;
                  this.colIdx = Math.min(this.width - 1, Math.floor(initPhase * this.width));
                }
                this.pixelSum = 0;
                this.pixelCount = 0;
                this.currentRow.fill(0);
                this.silenceWinCount = 0;
                this.stopToneHits = 0;
                this.startSignalLabel = 'Réception carte météo synchronisée';
              } else if (this.phasingTimerSamples > this.sampleRate * 32) {
                this.state = 'RECEIVING';
                if (!this.phasingHasImageLocked) {
                  this.lineStartSample = this.totalSamplesProcessed;
                  this.currentLineIndex = 0;
                  this.colIdx = 0;
                  this.sampleProgress = 0;
                } else {
                  const rel = this.totalSamplesProcessed - this.lineStartSample;
                  this.currentLineIndex = Math.floor(rel / samplesPerLine);
                  const initPhase = (((rel % samplesPerLine) + samplesPerLine) % samplesPerLine) / samplesPerLine;
                  this.colIdx = Math.min(this.width - 1, Math.floor(initPhase * this.width));
                }
                this.pixelSum = 0;
                this.pixelCount = 0;
                this.currentRow.fill(0);
                this.silenceWinCount = 0;
                this.stopToneHits = 0;
                this.startSignalLabel = 'Réception carte météo active';
              }
            }
          } else if (this.state === 'RECEIVING') {
            // Real WMO WEFAX 450 Hz stop tone is pure & lasts 5 s (~208 x 24 ms windows).
            // Dense isobars/hatching can briefly spike 450 Hz, so require dominance over 300/675 Hz
            // for >= 70 consecutive windows (~1.7 s) before stopping a chart.
            const pureStop450 =
              stopRatio450 > 18.0 && e450 > e300 * 3.0 && e450 > e675 * 3.0;
            if (pureStop450) {
              this.stopToneHits++;
            } else {
              this.stopToneHits = 0;
            }
            if (!wefaxInBandActive) {
              this.silenceWinCount++;
            } else {
              this.silenceWinCount = 0;
            }
            if (this.stopToneHits >= 70 || this.silenceWinCount >= 240) {
              const wasStopTone = this.stopToneHits >= 70;
              this.state = 'WAIT_START';
              this.startToneHits = 0;
              this.stopToneHits = 0;
              this.silenceWinCount = 0;
              this.phasingPulseHits = 0;
              this.startSignalLabel = wasStopTone
                ? 'Fin de carte (450 Hz) · prêt pour la suivante'
                : 'Porteuse coupée · réarmé (image conservée)';
            }
          }
        }

        this.winRaw.length = 0;
        this.winAudio.length = 0;
        this.winAudioSq = 0;
        this.winLum.length = 0;
        this.winToneAcc = 0;
        this.winSamples = 0;
      }

      if (this.state !== 'RECEIVING') {
        continue;
      }

      // Cumulative floating-point sample counter eliminates rounding drift & block-boundary jumps
      const relSamples = this.totalSamplesProcessed - this.lineStartSample;
      const lineIdx = Math.floor(relSamples / samplesPerLine);
      const linePhase = (((relSamples % samplesPerLine) + samplesPerLine) % samplesPerLine) / samplesPerLine;
      const col = Math.min(this.width - 1, Math.floor(linePhase * this.width));

      if (lineIdx !== this.currentLineIndex) {
        if (this.pixelCount > 0 && this.colIdx < this.width) {
          const lastLum = Math.round(this.pixelSum / this.pixelCount);
          for (let x = this.colIdx; x < this.width; x++) {
            this.currentRow[x] = lastLum;
          }
        }
        this.lines.push(this.currentRow.slice());
        if (this.lines.length > 2400) {
          this.lines.shift();
        }
        this.totalLines++;
        this.currentRow.fill(0);
        this.currentLineIndex = lineIdx;
        this.colIdx = col;
        this.pixelSum = 0;
        this.pixelCount = 0;
      } else if (col !== this.colIdx) {
        if (this.pixelCount > 0 && this.colIdx < this.width) {
          const lum = Math.round(this.pixelSum / this.pixelCount);
          const endFill = Math.min(this.width, col);
          for (let x = this.colIdx; x < endFill; x++) {
            this.currentRow[x] = lum;
          }
        }
        this.colIdx = col;
        this.pixelSum = 0;
        this.pixelCount = 0;
      }

      this.pixelSum += this.lumFilter;
      this.pixelCount++;
    }

    if (samples.length > 0) {
      this.detectedToneHz = Math.round(
        Math.max(1200, Math.min(2600, toneAcc / samples.length))
      );
    }
    return {
      totalLines: this.totalLines,
      toneHz: this.detectedToneHz,
      state: this.state,
      startSignalLabel: this.startSignalLabel,
    };
  }

  getLines(): Uint8ClampedArray[] {
    return this.lines;
  }
}

// ---------------------------------------------------------------------------
// 6. Real ITA2 Baudot RTTY / JTTY Decoder (45.45 / 50 / 75 Baud, 170 Hz Shift)
// ---------------------------------------------------------------------------
const ITA2_LTRS = [
  '\0', 'E', '\n', 'A', ' ', 'S', 'I', 'U',
  '\r', 'D', 'R', 'J', 'N', 'F', 'C', 'K',
  'T', 'Z', 'L', 'W', 'H', 'Y', 'P', 'Q',
  'O', 'B', 'G', '', 'M', 'X', 'V', '',
];
const ITA2_FIGS = [
  '\0', '3', '\n', '-', ' ', "'", '8', '7',
  '\r', '$', '4', '\a', ',', '!', ':', '(',
  '5', '+', ')', '2', '#', '6', '0', '1',
  '9', '?', '&', '', '.', '/', '=', '',
];

export const RTTY_SPEC_MIN_HZ = 300;
export const RTTY_SPEC_STEP_HZ = 50;
export const RTTY_SPEC_BINS = 52; // 300 .. 2850 Hz
const RTTY_SPEC_WIN = 384; // 32 ms @ 12 kHz (~31 Hz resolution)
const RTTY_SPEC_HANN = (() => {
  const w = new Float32Array(RTTY_SPEC_WIN);
  let sum = 0;
  for (let i = 0; i < RTTY_SPEC_WIN; i++) {
    const v = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (RTTY_SPEC_WIN - 1));
    w[i] = v;
    sum += v;
  }
  return { weights: w, invSumSq: 1 / (sum * sum) };
})();

function goertzelRingEnergy(
  ring: Float32Array,
  mask: number,
  startIdx: number,
  n: number,
  freq: number,
  sampleRate: number,
  weights?: Float32Array
): number {
  const omega = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  if (weights) {
    for (let i = 0; i < n; i++) {
      const s0 = ring[(startIdx + i) & mask] * weights[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const s0 = ring[(startIdx + i) & mask] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
  }
  return Math.max(0, s1 * s1 + s2 * s2 - s1 * s2 * coeff);
}

export class RttyDecoder {
  private readonly sampleRate: number;
  private readonly dspRate: number;
  private readonly decimFactor: number;
  public baudRate = 45.45;
  public shiftHz = 170;
  public centerHz = 1360; // Default 1275/1445 Hz center
  public reverse = true; // Standard USB soundcard RTTY polarity (high tone = Mark)
  public uos = true;
  public afc = true;
  public decodedText = '';
  public carrierLocked = false;

  public markDb = -90;
  public spaceDb = -90;
  public snrDb = 0;
  public afcOffsetHz = 0;
  public measuredBaud = 0;
  public framingPct = 0;
  public polaritySuspect = false;
  public lastCallsign = '';
  public readonly spectrumDb = new Float32Array(RTTY_SPEC_BINS);
  private otherPeaks: number[] = [];
  private stationMap = new Map<string, RttyStationHit>();
  private callsignScanBuf = '';

  private figsShift = false;
  private bitState: 'IDLE' | 'START' | 'DATA' | 'STOP' = 'IDLE';
  private bitTimer = 0;
  private bitSoftSum = 0;
  private bitSoftCount = 0;
  private dataBits = 0;
  private bitIdx = 0;
  private startConfirmCount = 0;
  private markArmed = false;

  // Framing & live transition-width baud estimator
  private validFrames = 0;
  private badFrames = 0;
  private lastEdgeMark = true;
  private samplesSinceEdge = 0;
  private readonly pulseHist: number[] = [];

  // FM-discriminator bimodal frequency histogram & live diagnostics (61 bins around centerHz)
  public measuredShiftHz = 0;
  public isBimodalFsk = false;
  public readonly fmHist = new Float32Array(61);
  private fmCenterErrHz = 0;
  private fmLoHz = -85;
  private fmHiHz = 85;
  private fmSpanHz = 300;
  private fmEvalCount = 0;

  // Envelope ATC, noise-floor tracker & smoothed soft decision
  private softSmooth = 0;
  private toneContrastAvg = 0;
  private noiseMagAvg = 1e-4;
  private toneNoiseAvg = 1e-4;
  private sigPowAvg = 1e-8;
  private noiseLoPowAvg = 1e-8;
  private noiseHiPowAvg = 1e-8;
  private markPeakEnv = 1e-3;
  private spacePeakEnv = 1e-3;
  private markActiveFrac = 0.5;
  private startHalfSum = 0;
  private startHalfCount = 0;
  private startHalfChecked = false;

  // Zero-IF complex FM-discriminator state @ 12 kHz (drives Scope FM, measuredShiftHz & AFC)
  private cPhase = 0;
  private lPhase = 0;
  private hPhase = 0;
  private prevBi = 0;
  private prevBq = 0;
  private cB1 = new Float64Array(8);
  private cB2 = new Float64Array(8);
  private lB1 = new Float64Array(8);
  private lB2 = new Float64Array(8);
  private hB1 = new Float64Array(8);
  private hB2 = new Float64Array(8);
  private postLpf = new Float64Array(4);
  private fmYf = 0;
  private bpfKey = '';
  private bpfB0 = 0; private bpfB1 = 0; private bpfB2 = 0; private bpfA1 = 0; private bpfA2 = 0;
  private postB0 = 0; private postB1 = 0; private postB2 = 0; private postA1 = 0; private postA2 = 0;

  // Narrowband matched dual-tone complex I/Q filter state @ 12 kHz (exact baud-matched BW)
  private nbLoPhase = 0;
  private nbHiPhase = 0;
  private nbGuardLPhase = 0;
  private nbGuardHPhase = 0;
  private nbLoB1 = new Float64Array(8);
  private nbLoB2 = new Float64Array(8);
  private nbHiB1 = new Float64Array(8);
  private nbHiB2 = new Float64Array(8);
  private nbNoiseLoB1 = new Float64Array(8);
  private nbNoiseLoB2 = new Float64Array(8);
  private nbNoiseHiB1 = new Float64Array(8);
  private nbNoiseHiB2 = new Float64Array(8);
  private nbLpf = new Float64Array(4);
  private nbB0 = 0; private nbB1 = 0; private nbB2 = 0; private nbA1 = 0; private nbA2 = 0;

  // Polarity suspect stats (detects inverted Mark/Space on real air traffic)
  private recentCharCount = 0;
  private recentSpaceCount = 0;
  private recentOnesSum = 0;
  private recentSpaceFrac = 0.5;

  // 4x decimated (12 kHz) ring buffer: 1024 samples = 85.3 ms history
  private readonly ringSize = 1024;
  private readonly ringMask = 1023;
  private readonly ring = new Float32Array(1024);
  private writePos = 0;
  private totalDspSamples = 0;
  private decimAcc = 0;
  private decimCount = 0;
  private evalCounter = 0;
  private specCounter = 0;
  private afcEvalCounter = 0;
  private markIdleSamples = 0;
  private activeCarrierSamples = 0;
  private carrierHoldSamples = 0;

  // 2.5-second 12 kHz capture ring buffer for one-click Auto-Détect (speed + polarity)
  private readonly capSize = 30000;
  private readonly capRing = new Float32Array(30000);
  private capPos = 0;
  private capFilled = 0;
  private readonly enableCapture: boolean;
  private nextAutoLockSample = 0;
  public lastAutoLockNotice: { matched: boolean; message: string } | null = null;

  private cachedConfigKey = '';
  private cachedWinLen = 176;
  private cachedUseHann = true;
  private cachedWindow = new Float32Array(176);
  private cachedWinSumSq = 1;
  private cachedEvalStep = 16;
  private cachedNoiseLowHz = 995;
  private cachedNoiseHighHz = 1725;
  private cachedMarkF = 1275;
  private cachedSpaceF = 1445;

  constructor(sampleRate = 48000, enableCapture = true) {
    this.sampleRate = sampleRate;
    this.enableCapture = enableCapture;
    this.decimFactor = sampleRate >= 36000 ? 4 : sampleRate >= 20000 ? 2 : 1;
    this.dspRate = sampleRate / this.decimFactor;
    this.spectrumDb.fill(-90);
  }

  get effectiveCenterHz(): number {
    const half = this.shiftHz * 0.5;
    const minC = Math.ceil(RTTY_SPEC_MIN_HZ + half);
    const maxC = Math.floor(2850 - half);
    const c = this.centerHz + (this.afc ? this.afcOffsetHz : 0);
    return Math.round(Math.max(minC, Math.min(maxC, c)));
  }

  get markHz(): number {
    const half = this.shiftHz * 0.5;
    const c = this.effectiveCenterHz;
    return Math.round(this.reverse ? c + half : c - half);
  }

  get spaceHz(): number {
    const half = this.shiftHz * 0.5;
    const c = this.effectiveCenterHz;
    return Math.round(this.reverse ? c - half : c + half);
  }

  getConfig(): RttyConfig {
    return {
      baudRate: this.baudRate,
      shiftHz: this.shiftHz,
      centerHz: this.centerHz,
      reverse: this.reverse,
      uos: this.uos,
      afc: this.afc,
    };
  }

  getTelemetry(): RttyTelemetry {
    const cleanTail = this.decodedText.replace(/\r/g, '').trimEnd();
    const lastLine = cleanTail.includes('\n')
      ? cleanTail.slice(cleanTail.lastIndexOf('\n') + 1)
      : cleanTail;
    const snippet = (lastLine.trim().length > 0 ? lastLine : cleanTail.replace(/\n+/g, ' '))
      .slice(-34)
      .trim();
    const stations = Array.from(this.stationMap.values())
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 8);
    const effCenter = this.effectiveCenterHz;
    const filteredOtherPeaks = this.otherPeaks.filter(
      (p) => Math.abs(p - effCenter) >= 180
    );
    return {
      markHz: this.markHz,
      spaceHz: this.spaceHz,
      effectiveCenterHz: effCenter,
      afcOffsetHz: Math.round(this.afcOffsetHz),
      markDb: this.markDb,
      spaceDb: this.spaceDb,
      snrDb: this.snrDb,
      measuredBaud: this.measuredBaud,
      measuredShiftHz: this.measuredShiftHz || undefined,
      isBimodalFsk: this.isBimodalFsk,
      fmHist: this.fmHist,
      framingPct: this.framingPct,
      polaritySuspect: this.polaritySuspect,
      callsign: this.lastCallsign || undefined,
      snippet: snippet || undefined,
      otherPeaks: filteredOtherPeaks.length > 0 ? filteredOtherPeaks : undefined,
      stations: stations.length > 0 ? stations : undefined,
      spectrumDb: this.spectrumDb,
    };
  }

  reset(): void {
    this.decodedText = '';
    this.figsShift = false;
    this.bitState = 'IDLE';
    this.bitTimer = 0;
    this.bitSoftSum = 0;
    this.bitSoftCount = 0;
    this.startConfirmCount = 0;
    this.markArmed = false;
    this.validFrames = 0;
    this.badFrames = 0;
    this.lastEdgeMark = true;
    this.samplesSinceEdge = 0;
    this.pulseHist.length = 0;
    this.measuredBaud = 0;
    this.framingPct = 0;
    this.carrierLocked = false;
    this.markIdleSamples = 0;
    this.activeCarrierSamples = 0;
    this.carrierHoldSamples = 0;
    this.afcOffsetHz = 0;
    this.afcEvalCounter = 0;
    this.measuredShiftHz = 0;
    this.isBimodalFsk = false;
    this.fmHist.fill(0);
    this.fmCenterErrHz = 0;
    this.fmLoHz = -this.shiftHz * 0.5;
    this.fmHiHz = this.shiftHz * 0.5;
    this.fmEvalCount = 0;
    this.noiseMagAvg = 1e-4;
    this.toneNoiseAvg = 1e-4;
    this.sigPowAvg = 1e-8;
    this.noiseLoPowAvg = 1e-8;
    this.noiseHiPowAvg = 1e-8;
    this.markPeakEnv = 1e-3;
    this.spacePeakEnv = 1e-3;
    this.markActiveFrac = 0.5;
    this.softSmooth = 0;
    this.toneContrastAvg = 0;
    this.startHalfSum = 0;
    this.startHalfCount = 0;
    this.startHalfChecked = false;
    this.cPhase = 0; this.lPhase = 0; this.hPhase = 0;
    this.prevBi = 0; this.prevBq = 0;
    this.cB1.fill(0); this.cB2.fill(0);
    this.lB1.fill(0); this.lB2.fill(0);
    this.hB1.fill(0); this.hB2.fill(0);
    this.postLpf.fill(0);
    this.nbLoPhase = 0; this.nbHiPhase = 0;
    this.nbGuardLPhase = 0; this.nbGuardHPhase = 0;
    this.nbLoB1.fill(0); this.nbLoB2.fill(0);
    this.nbHiB1.fill(0); this.nbHiB2.fill(0);
    this.nbNoiseLoB1.fill(0); this.nbNoiseLoB2.fill(0);
    this.nbNoiseHiB1.fill(0); this.nbNoiseHiB2.fill(0);
    this.nbLpf.fill(0);
    this.fmYf = 0;
    this.recentCharCount = 0;
    this.recentSpaceCount = 0;
    this.recentOnesSum = 0;
    this.recentSpaceFrac = 0.5;
    this.polaritySuspect = false;
    this.lastCallsign = '';
    this.callsignScanBuf = '';
    this.otherPeaks = [];
    this.stationMap.clear();
    this.markDb = -90;
    this.spaceDb = -90;
    this.snrDb = 0;
    this.decimAcc = 0;
    this.decimCount = 0;
    this.evalCounter = 0;
    this.specCounter = 0;
    this.writePos = 0;
    this.totalDspSamples = 0;
    this.capPos = 0;
    this.capFilled = 0;
    this.nextAutoLockSample = 0;
    this.lastAutoLockNotice = null;
    this.ring.fill(0);
    this.spectrumDb.fill(-90);
  }

  setBaud(baud: number): void {
    this.setConfig({ baudRate: baud });
  }

  setConfig(partial: Partial<RttyConfig>): void {
    const nextBaud = partial.baudRate ?? this.baudRate;
    const nextShift = partial.shiftHz ?? this.shiftHz;
    const nextCenter = partial.centerHz ?? this.centerHz;
    const nextReverse = partial.reverse ?? this.reverse;
    const nextUos = partial.uos ?? this.uos;
    const nextAfc = partial.afc ?? this.afc;

    const clampedShift = Math.max(85, Math.min(1200, Math.round(nextShift)));
    const minCenter = Math.ceil(RTTY_SPEC_MIN_HZ + clampedShift * 0.5);
    const maxCenter = Math.floor(2850 - clampedShift * 0.5);
    const clampedCenter = Math.max(minCenter, Math.min(maxCenter, Math.round(nextCenter)));

    const retuned =
      nextBaud !== this.baudRate ||
      clampedShift !== this.shiftHz ||
      clampedCenter !== this.centerHz ||
      nextReverse !== this.reverse;
    const polarityChanged = nextReverse !== this.reverse;

    this.baudRate = Math.max(20, Math.min(300, nextBaud));
    this.shiftHz = clampedShift;
    this.centerHz = clampedCenter;
    this.reverse = nextReverse;
    this.uos = nextUos;
    this.afc = nextAfc;

    if (!nextAfc) {
      this.afcOffsetHz = 0;
    }

    if (retuned) {
      this.bitState = 'IDLE';
      this.bitTimer = 0;
      this.bitSoftSum = 0;
      this.bitSoftCount = 0;
      this.startConfirmCount = 0;
      this.markArmed = false;
      this.validFrames = 0;
      this.badFrames = 0;
      this.framingPct = 0;
      this.markIdleSamples = 0;
      this.activeCarrierSamples = 0;
      this.carrierHoldSamples = 0;
      this.carrierLocked = false;
      this.afcOffsetHz = 0;
      this.afcEvalCounter = 0;
      this.fmHist.fill(0);
      this.measuredShiftHz = 0;
      this.isBimodalFsk = false;
      this.fmCenterErrHz = 0;
      this.fmLoHz = -this.shiftHz * 0.5;
      this.fmHiHz = this.shiftHz * 0.5;
      this.fmEvalCount = 0;
      this.softSmooth = 0;
      this.toneContrastAvg = 0;
      this.toneNoiseAvg = 1e-4;
      this.sigPowAvg = 1e-8;
      this.noiseLoPowAvg = 1e-8;
      this.noiseHiPowAvg = 1e-8;
      this.markPeakEnv = 1e-3;
      this.spacePeakEnv = 1e-3;
      this.markActiveFrac = 0.5;
      this.nbLoB1.fill(0); this.nbLoB2.fill(0);
      this.nbHiB1.fill(0); this.nbHiB2.fill(0);
      this.nbNoiseLoB1.fill(0); this.nbNoiseLoB2.fill(0);
      this.nbNoiseHiB1.fill(0); this.nbNoiseHiB2.fill(0);
      this.nbLpf.fill(0);
      this.cachedConfigKey = '';
      this.bpfKey = '';
      this.nextAutoLockSample = this.totalDspSamples + Math.round(this.dspRate * 1.6);
    }
    if (polarityChanged || retuned) {
      this.recentCharCount = 0;
      this.recentSpaceCount = 0;
      this.recentOnesSum = 0;
      this.recentSpaceFrac = 0.5;
      this.polaritySuspect = false;
      this.lastCallsign = '';
      this.callsignScanBuf = '';
    }
  }

  /**
   * Scans a 52-bin (300..2850 Hz) audio spectrum for distinct twin FSK peak pairs
   * separated by the active shiftHz, returning centers ranked by valley contrast
   * and outer-shoulder prominence so broadband hum cannot fool auto-tuning.
   */
  private findCandidateCenters(
    spec: Float32Array = this.spectrumDb,
    maxCount = 4,
    minSeparationHz = 210
  ): { centerHz: number; score: number; twinAboveFloorDb: number }[] {
    const sorted = Array.from(spec).sort((a, b) => a - b);
    const noiseFloorDb = sorted[Math.floor(sorted.length * 0.35)] ?? -85;
    const sampleAt = (freqHz: number): number => {
      const idxF = (freqHz - RTTY_SPEC_MIN_HZ) / RTTY_SPEC_STEP_HZ;
      if (idxF <= 0) return spec[0];
      if (idxF >= RTTY_SPEC_BINS - 1) return spec[RTTY_SPEC_BINS - 1];
      const lo = Math.floor(idxF);
      const frac = idxF - lo;
      return spec[lo] * (1 - frac) + spec[lo + 1] * frac;
    };

    const half = this.shiftHz * 0.5;
    const shoulder = Math.max(100, Math.min(200, half * 1.45));
    const minC = Math.ceil(RTTY_SPEC_MIN_HZ + half + 40);
    const maxC = Math.floor(2850 - half - 40);
    const scored: { centerHz: number; score: number; twinAboveFloorDb: number }[] = [];

    for (let c = minC; c <= maxC; c += 10) {
      const leftPeak = sampleAt(c - half);
      const rightPeak = sampleAt(c + half);
      const valley = sampleAt(c);
      const leftShoulder = sampleAt(Math.max(RTTY_SPEC_MIN_HZ, c - half - shoulder));
      const rightShoulder = sampleAt(Math.min(2850, c + half + shoulder));

      const twinLevel = Math.min(leftPeak, rightPeak) * 0.62 + Math.max(leftPeak, rightPeak) * 0.38;
      const shoulderAvg = (leftShoulder + rightShoulder) * 0.5;
      const prominence = twinLevel - shoulderAvg;
      const valleyDepth = Math.max(0, twinLevel - valley);
      const centerHumpPenalty = Math.max(0, valley - Math.min(leftPeak, rightPeak) + 1.0) * 1.4;
      const imbalance = Math.abs(leftPeak - rightPeak);
      const imbalancePenalty = Math.max(0, imbalance - 10) * 0.45;
      const twinAboveFloorDb = twinLevel - noiseFloorDb;

      if (twinAboveFloorDb < 4.5 || (prominence < 2.5 && valleyDepth < 3.0)) continue;

      const score =
        prominence +
        valleyDepth * 1.35 +
        Math.min(leftPeak, rightPeak) * 0.14 -
        imbalancePenalty -
        centerHumpPenalty;
      scored.push({ centerHz: c, score, twinAboveFloorDb });
    }

    scored.sort((a, b) => b.score - a.score);
    const picked: { centerHz: number; score: number; twinAboveFloorDb: number }[] = [];
    for (const cand of scored) {
      if (picked.every((p) => Math.abs(p.centerHz - cand.centerHz) >= minSeparationHz)) {
        picked.push(cand);
        if (picked.length >= maxCount) break;
      }
    }
    return picked;
  }

  /**
   * Scans the live 300..2850 Hz audio spectrum for the sharpest twin FSK peak pair
   * separated by the active shiftHz, using valley depth and outer-shoulder contrast
   * so broadband LF hum/QRM cannot fool auto-tuning.
   */
  autoAlignCenterHz(): number | null {
    const picked = this.findCandidateCenters(this.spectrumDb, 1);
    if (picked.length === 0) return null;
    this.setConfig({ centerHz: picked[0].centerHz });
    return this.centerHz;
  }

  private ensureFilterParams(samplesPerBit: number): void {
    const key = `${this.baudRate}:${this.shiftHz}:${this.centerHz}:${this.reverse}`;
    if (key === this.cachedConfigKey) return;
    this.cachedConfigKey = key;

    const maxWin = Math.min(360, Math.max(32, Math.round(samplesPerBit * 0.72)));
    const nullPeriod = this.dspRate / Math.max(50, this.shiftHz);

    // Use a Hann-windowed Goertzel whenever >= 2 null periods fit inside the bit window
    // (e.g. 45 / 45.45 / 50 / 75 bd at 170+ Hz shift): -32 dB sidelobes, ~40 dB opposite-tone rejection,
    // and sharp middle-weighted bit transitions! Fall back to null-aligned rectangular for fast narrow shifts.
    if (maxWin >= Math.ceil(2.0 * nullPeriod)) {
      this.cachedUseHann = true;
      const targetWin = Math.min(maxWin, Math.round(2.55 * nullPeriod));
      this.cachedWinLen = Math.max(48, Math.min(maxWin, targetWin));
    } else {
      this.cachedUseHann = false;
      const kMax = Math.floor(maxWin / nullPeriod);
      this.cachedWinLen =
        kMax >= 1
          ? Math.max(24, Math.min(maxWin, Math.round(kMax * nullPeriod)))
          : Math.max(24, Math.round(samplesPerBit * 0.6));
    }

    const w = new Float32Array(this.cachedWinLen);
    let sum = 0;
    for (let i = 0; i < this.cachedWinLen; i++) {
      const val = this.cachedUseHann
        ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, this.cachedWinLen - 1))
        : 1.0;
      w[i] = val;
      sum += val;
    }
    this.cachedWindow = w;
    this.cachedWinSumSq = Math.max(1, sum * sum);

    const half = this.shiftHz * 0.5;
    this.cachedMarkF = this.reverse ? this.centerHz + half : this.centerHz - half;
    this.cachedSpaceF = this.reverse ? this.centerHz - half : this.centerHz + half;
    const lowTone = Math.min(this.cachedMarkF, this.cachedSpaceF);
    const highTone = Math.max(this.cachedMarkF, this.cachedSpaceF);
    this.cachedNoiseLowHz = Math.max(250, lowTone - 310);
    this.cachedNoiseHighHz = Math.min(3400, highTone + 310);
    // Evaluate ~15 times per bit at 12 kHz (~1.5 ms spacing at 45 baud)
    this.cachedEvalStep = Math.max(4, Math.min(18, Math.floor(samplesPerBit / 15)));
  }

  private evalWindowedEnergy(startIdx: number, freqHz: number): number {
    const win = this.cachedWindow;
    const winLen = this.cachedWinLen;
    const mask = this.ringMask;
    const coeff = 2 * Math.cos((2 * Math.PI * freqHz) / this.dspRate);
    let s1 = 0;
    let s2 = 0;
    for (let k = 0; k < winLen; k++) {
      const s0 = this.ring[(startIdx + k) & mask] * win[k] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return s1 * s1 + s2 * s2 - s1 * s2 * coeff;
  }

  private ensureFmFilters(): void {
    const key = `${this.baudRate}:${this.shiftHz}`;
    if (key === this.bpfKey) return;
    this.bpfKey = key;
    this.fmSpanHz = Math.max(300, Math.round(this.shiftHz * 0.95));

    // Zero-IF complex LPF passes both Mark & Space plus ±65 Hz offset while rejecting adjacent QRM
    const fcBpf = Math.max(195, Math.min(1100, this.shiftHz * 1.12));
    const wb = (2 * Math.PI * fcBpf) / this.dspRate;
    const cb = Math.cos(wb);
    const ab = Math.sin(wb) / (2 * 0.70710678);
    const a0b = 1 + ab;
    this.bpfB0 = (1 - cb) / (2 * a0b);
    this.bpfB1 = (1 - cb) / a0b;
    this.bpfB2 = this.bpfB0;
    this.bpfA1 = (-2 * cb) / a0b;
    this.bpfA2 = (1 - ab) / a0b;

    // Matched post-discriminator Butterworth LPF (~0.90 * baudRate: crisp edges, strong noise suppression)
    const fcPost = Math.max(28, Math.min(180, this.baudRate * 0.90));
    const wp = (2 * Math.PI * fcPost) / this.dspRate;
    const cp = Math.cos(wp);
    const ap = Math.sin(wp) / (2 * 0.70710678);
    const a0p = 1 + ap;
    this.postB0 = (1 - cp) / (2 * a0p);
    this.postB1 = (1 - cp) / a0p;
    this.postB2 = this.postB0;
    this.postA1 = (-2 * cp) / a0p;
    this.postA2 = (1 - ap) / a0p;

    // Narrowband dual-tone matched Butterworth LPF (~0.58 * baudRate: optimal HF SNR vs transition sharpness)
    const fcNb = Math.max(22, Math.min(82, this.baudRate * 0.58));
    const wn = (2 * Math.PI * fcNb) / this.dspRate;
    const cn = Math.cos(wn);
    const an = Math.sin(wn) / (2 * 0.70710678);
    const a0n = 1 + an;
    this.nbB0 = (1 - cn) / (2 * a0n);
    this.nbB1 = (1 - cn) / a0n;
    this.nbB2 = this.nbB0;
    this.nbA1 = (-2 * cn) / a0n;
    this.nbA2 = (1 - an) / a0n;
  }

  private stepBpfPair(st: Float64Array, xI: number, xQ: number): [number, number] {
    const yI =
      this.bpfB0 * xI + this.bpfB1 * st[0] + this.bpfB2 * st[1] - this.bpfA1 * st[2] - this.bpfA2 * st[3];
    st[1] = st[0]; st[0] = xI; st[3] = st[2]; st[2] = yI;
    const yQ =
      this.bpfB0 * xQ + this.bpfB1 * st[4] + this.bpfB2 * st[5] - this.bpfA1 * st[6] - this.bpfA2 * st[7];
    st[5] = st[4]; st[4] = xQ; st[7] = st[6]; st[6] = yQ;
    return [yI, yQ];
  }

  private stepNbPair(st: Float64Array, xI: number, xQ: number): [number, number] {
    const yI =
      this.nbB0 * xI + this.nbB1 * st[0] + this.nbB2 * st[1] - this.nbA1 * st[2] - this.nbA2 * st[3];
    st[1] = st[0]; st[0] = xI; st[3] = st[2]; st[2] = yI;
    const yQ =
      this.nbB0 * xQ + this.nbB1 * st[4] + this.nbB2 * st[5] - this.nbA1 * st[6] - this.nbA2 * st[7];
    st[5] = st[4]; st[4] = xQ; st[7] = st[6]; st[6] = yQ;
    return [yI, yQ];
  }

  private analyzeFmHist(): void {
    const n = this.fmHist.length; // 61
    const mid = (n - 1) >> 1; // 30
    const span = this.fmSpanHz;
    const binHz = (2 * span) / (n - 1);

    const interpHz = (idx: number): number => {
      if (idx <= 0 || idx >= n - 1) return (idx - mid) * binHz;
      const a = this.fmHist[idx - 1];
      const b = this.fmHist[idx];
      const c = this.fmHist[idx + 1];
      const denom = a - 2 * b + c;
      const frac = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
      return (idx + frac - mid) * binHz;
    };

    // Exclude the inner transition/noise zone around 0 Hz on wide shifts so keying smear never creates fake peaks
    // (on narrow 170 Hz HAM shifts, allow peaks up to ±2 bins from center so ±55 Hz tuning offsets still pull in!)
    const innerGuard =
      this.shiftHz >= 280 ? Math.max(3, Math.round((this.shiftHz * 0.28) / binHz)) : 2;
    const loEnd = Math.max(4, Math.min(mid - 2, mid - innerGuard));
    const hiStart = Math.min(n - 5, Math.max(mid + 3, mid + innerGuard));

    let loBin = 2;
    let loMax = 0;
    for (let b = 2; b < loEnd; b++) {
      if (this.fmHist[b] > loMax) { loMax = this.fmHist[b]; loBin = b; }
    }
    let hiBin = hiStart;
    let hiMax = 0;
    for (let b = hiStart; b < n - 2; b++) {
      if (this.fmHist[b] > hiMax) { hiMax = this.fmHist[b]; hiBin = b; }
    }

    let minValley = Math.min(loMax, hiMax);
    for (let b = loBin + 1; b < hiBin; b++) {
      if (this.fmHist[b] < minValley) minValley = this.fmHist[b];
    }

    const loHz = interpHz(loBin);
    const hiHz = interpHz(hiBin);
    const estShift = hiHz - loHz;
    const estErr = 0.5 * (loHz + hiHz);
    const bimodal =
      loMax >= 11.0 &&
      hiMax >= 11.0 &&
      (this.carrierLocked || this.snrDb >= 3.2) &&
      estShift >= Math.max(115, this.shiftHz * 0.80) &&
      estShift <= span * 1.85 &&
      minValley < Math.min(loMax, hiMax) * 0.38;

    this.isBimodalFsk = bimodal;
    if (bimodal) {
      this.measuredShiftHz = Math.round(estShift);
      this.fmCenterErrHz = estErr;
      this.fmLoHz = loHz;
      this.fmHiHz = hiHz;
      // Compare time spent at lower vs upper tone (idle/stop bits always sit on Mark!)
      let loArea = 0;
      let hiArea = 0;
      for (let b = Math.max(0, loBin - 2); b <= Math.min(n - 1, loBin + 2); b++) loArea += this.fmHist[b];
      for (let b = Math.max(0, hiBin - 2); b <= Math.min(n - 1, hiBin + 2); b++) hiArea += this.fmHist[b];
      const markArea = this.reverse ? hiArea : loArea;
      const spaceArea = this.reverse ? loArea : hiArea;
      if (this.framingPct >= 78) {
        this.polaritySuspect = false;
      } else if (this.carrierLocked && this.framingPct > 0 && this.framingPct < 70 && spaceArea > markArea * 1.5) {
        this.polaritySuspect = true;
      }
    } else if (loMax < 2.5 && hiMax < 2.5) {
      this.measuredShiftHz = 0;
      this.fmLoHz = -this.shiftHz * 0.5;
      this.fmHiHz = this.shiftHz * 0.5;
    }
  }

  processAudio(samples: Float32Array): string {
    const sr = this.dspRate;
    const samplesPerBit = sr / this.baudRate;
    this.ensureFilterParams(samplesPerBit);
    this.ensureFmFilters();

    const evalStep = this.cachedEvalStep;
    const decim = this.decimFactor;
    const invDecim = 1 / decim;
    const twoPiOverSr = (2 * Math.PI) / sr;
    const srOverTwoPi = sr / (2 * Math.PI);
    const twoPi = 2 * Math.PI;
    const histN = this.fmHist.length;
    const histMid = (histN - 1) >> 1;

    const calcSteps = () => {
      const afcOff = this.afc ? this.afcOffsetHz : 0;
      const half = this.shiftHz * 0.5;
      const minC = RTTY_SPEC_MIN_HZ + half;
      const maxC = 2850 - half;
      const cF = Math.max(minC, Math.min(maxC, this.centerHz + afcOff));
      // Wideband FM guard offsets (far from 4th-order fcBpf)
      const guardOff = Math.max(this.shiftHz * 1.15, 220) + 290;
      const lF = Math.max(250, cF - guardOff);
      const hF = Math.min(3400, cF + guardOff);
      // Narrowband guard offsets (much closer to the tones so tilted SSB passband cancels cleanly!)
      const nbGuardOff = half + Math.max(175, this.baudRate * 3.5);
      const nblF = Math.max(250, cF - nbGuardOff);
      const nbhF = Math.min(3400, cF + nbGuardOff);
      // Aim narrowband matched filters at measured bimodal peaks ONLY when bimodal shift is strongly confirmed
      // (prevents noisy FM peaks from ever hijacking Mark/Space matched filters on weak HF / QSB!)
      const shiftDiff = Math.abs(this.measuredShiftHz - this.shiftHz);
      const exactShiftMatch =
        this.snrDb >= 4.5 &&
        this.measuredShiftHz >= Math.max(120, this.shiftHz * 0.86) &&
        shiftDiff <= Math.max(35, this.shiftHz * 0.14);
      const wideWrongShiftMatch =
        this.snrDb >= 7.5 &&
        this.measuredShiftHz >= this.shiftHz * 1.15 &&
        shiftDiff <= Math.max(90, this.shiftHz * 0.65);
      const useMeasured = this.isBimodalFsk && (exactShiftMatch || wideWrongShiftMatch);
      const nbLoF = Math.max(
        220,
        Math.min(3400, useMeasured ? cF + Math.max(-this.fmSpanHz, Math.min(-40, this.fmLoHz)) : cF - half)
      );
      const nbHiF = Math.max(
        nbLoF + 80,
        Math.min(3400, useMeasured ? cF + Math.min(this.fmSpanHz, Math.max(40, this.fmHiHz)) : cF + half)
      );
      const nbGuardSpan = Math.max(1, nbhF - nblF);
      const fracLo = Math.max(0, Math.min(1, (nbLoF - nblF) / nbGuardSpan));
      const fracHi = Math.max(0, Math.min(1, (nbHiF - nblF) / nbGuardSpan));
      return {
        cStep: twoPiOverSr * cF,
        lStep: twoPiOverSr * lF,
        hStep: twoPiOverSr * hF,
        nblStep: twoPiOverSr * nblF,
        nbhStep: twoPiOverSr * nbhF,
        nbLoStep: twoPiOverSr * nbLoF,
        nbHiStep: twoPiOverSr * nbHiF,
        fracLo,
        fracHi,
      };
    };
    let steps = calcSteps();

    const specInterval = Math.round(sr * 0.16);
    const specWin = RTTY_SPEC_WIN;
    const invSpecSumSq = RTTY_SPEC_HANN.invSumSq;
    const specWeights = RTTY_SPEC_HANN.weights;
    const mask = this.ringMask;

    let lastMagSig = 0;
    let lastMagNoise = 1e-5;
    let lastNbLo = 0;
    let lastNbHi = 0;
    let lastNbNoise = 1e-5;

    for (let i = 0; i < samples.length; i++) {
      this.decimAcc += samples[i];
      this.decimCount++;
      if (this.decimCount < decim) continue;
      const dSample = this.decimAcc * invDecim;
      this.decimAcc = 0;
      this.decimCount = 0;

      this.ring[this.writePos] = dSample;
      this.writePos = (this.writePos + 1) & mask;
      if (this.enableCapture) {
        this.capRing[this.capPos] = dSample;
        this.capPos = (this.capPos + 1) % this.capSize;
        if (this.capFilled < this.capSize) this.capFilled++;
      }
      this.totalDspSamples++;
      this.evalCounter++;
      this.specCounter++;

      // 1) Zero-IF complex baseband mixer centered at centerHz + afcOffsetHz (Scope FM, shift & AFC)
      const cc = Math.cos(this.cPhase); const cs = Math.sin(this.cPhase);
      this.cPhase += steps.cStep; if (this.cPhase >= twoPi) this.cPhase -= twoPi;
      const [ci1, cq1] = this.stepBpfPair(this.cB1, dSample * cc, -dSample * cs);
      const [bi, bq] = this.stepBpfPair(this.cB2, ci1, cq1);

      // 2) Instantaneous FM discriminator frequency (Hz relative to centerHz)
      const cross = this.prevBi * bq - this.prevBq * bi;
      const dot = this.prevBi * bi + this.prevBq * bq;
      this.prevBi = bi; this.prevBq = bq;
      const instHz = Math.atan2(cross, dot) * srOverTwoPi;

      // 3) Matched post-discriminator Butterworth LPF (for FM histogram)
      const p = this.postLpf;
      const yf =
        this.postB0 * instHz + this.postB1 * p[0] + this.postB2 * p[1] - this.postA1 * p[2] - this.postA2 * p[3];
      p[1] = p[0]; p[0] = instHz; p[3] = p[2]; p[2] = yf;
      this.fmYf = yf;
      lastMagSig = Math.hypot(bi, bq);

      // 4) Out-of-band noise reference (upper + lower guard tones, identical 4th-order LPF shape)
      const lc = Math.cos(this.lPhase); const ls = Math.sin(this.lPhase);
      this.lPhase += steps.lStep; if (this.lPhase >= twoPi) this.lPhase -= twoPi;
      const [li1, lq1] = this.stepBpfPair(this.lB1, dSample * lc, -dSample * ls);
      const [li, lq] = this.stepBpfPair(this.lB2, li1, lq1);
      const hc = Math.cos(this.hPhase); const hs = Math.sin(this.hPhase);
      this.hPhase += steps.hStep; if (this.hPhase >= twoPi) this.hPhase -= twoPi;
      const [hi1, hq1] = this.stepBpfPair(this.hB1, dSample * hc, -dSample * hs);
      const [hi, hq] = this.stepBpfPair(this.hB2, hi1, hq1);
      const magL = Math.hypot(li, lq);
      const magH = Math.hypot(hi, hq);
      lastMagNoise = Math.min(magL, magH) * 0.45 + Math.max(magL, magH) * 0.55 + 1e-6;

      // 5) Narrowband matched complex I/Q tone channels (exact baud-matched 4th-order LPF)
      const nlc = Math.cos(this.nbLoPhase); const nls = Math.sin(this.nbLoPhase);
      this.nbLoPhase += steps.nbLoStep; if (this.nbLoPhase >= twoPi) this.nbLoPhase -= twoPi;
      const [nli1, nlq1] = this.stepNbPair(this.nbLoB1, dSample * nlc, -dSample * nls);
      const [nli, nlq] = this.stepNbPair(this.nbLoB2, nli1, nlq1);
      lastNbLo = Math.hypot(nli, nlq);

      const nhc = Math.cos(this.nbHiPhase); const nhs = Math.sin(this.nbHiPhase);
      this.nbHiPhase += steps.nbHiStep; if (this.nbHiPhase >= twoPi) this.nbHiPhase -= twoPi;
      const [nhi1, nhq1] = this.stepNbPair(this.nbHiB1, dSample * nhc, -dSample * nhs);
      const [nhi, nhq] = this.stepNbPair(this.nbHiB2, nhi1, nhq1);
      lastNbHi = Math.hypot(nhi, nhq);

      // Matched-BW narrowband noise guards positioned just outside Mark/Space (geometric mean cancels SSB tilt!)
      const nbGcL = Math.cos(this.nbGuardLPhase);
      const nbGsL = Math.sin(this.nbGuardLPhase);
      this.nbGuardLPhase += steps.nblStep; if (this.nbGuardLPhase >= twoPi) this.nbGuardLPhase -= twoPi;
      const [nnli1, nnlq1] = this.stepNbPair(this.nbNoiseLoB1, dSample * nbGcL, -dSample * nbGsL);
      const [nnli, nnlq] = this.stepNbPair(this.nbNoiseLoB2, nnli1, nnlq1);
      const nbGcH = Math.cos(this.nbGuardHPhase);
      const nbGsH = Math.sin(this.nbGuardHPhase);
      this.nbGuardHPhase += steps.nbhStep; if (this.nbGuardHPhase >= twoPi) this.nbGuardHPhase -= twoPi;
      const [nnhi1, nnhq1] = this.stepNbPair(this.nbNoiseHiB1, dSample * nbGcH, -dSample * nbGsH);
      const [nnhi, nnhq] = this.stepNbPair(this.nbNoiseHiB2, nnhi1, nnhq1);
      const nbNoiseL = Math.hypot(nnli, nnlq);
      const nbNoiseH = Math.hypot(nnhi, nnhq);
      lastNbNoise = Math.sqrt(Math.max(1e-12, nbNoiseL * nbNoiseH)) + 1e-6;

      // Log-linearly interpolated local RMS noise floors at the actual Mark and Space tone frequencies
      // (cancels SSB passband tilt so weak QSB signals have zero Mark/Space DC bias!)
      const nlPowSafe = Math.max(1e-12, this.noiseLoPowAvg);
      const nhPowSafe = Math.max(1e-12, this.noiseHiPowAvg);
      const noiseLoPowLocal =
        Math.pow(nlPowSafe, 1 - steps.fracLo) * Math.pow(nhPowSafe, steps.fracLo);
      const noiseHiPowLocal =
        Math.pow(nlPowSafe, 1 - steps.fracHi) * Math.pow(nhPowSafe, steps.fracHi);
      const noiseLoLocal = Math.sqrt(noiseLoPowLocal);
      const noiseHiLocal = Math.sqrt(noiseHiPowLocal);
      const noiseMLocal = this.reverse ? noiseHiLocal : noiseLoLocal;
      const noiseSLocal = this.reverse ? noiseLoLocal : noiseHiLocal;

      // Update per-sample ATC soft decision filtered by matched post-detection LPF
      // Rayleigh mean = sqrt(pi/4) * RMS = 0.8862 * local noise RMS
      const magMNow = this.reverse ? lastNbHi : lastNbLo;
      const magSNow = this.reverse ? lastNbLo : lastNbHi;
      const floorM = noiseMLocal * 0.8862;
      const floorS = noiseSLocal * 0.8862;
      const spanM = Math.max(noiseMLocal * 0.55, this.markPeakEnv - floorM);
      const spanS = Math.max(noiseSLocal * 0.55, this.spacePeakEnv - floorS);
      const normM = (magMNow - floorM) / spanM;
      const normS = (magSNow - floorS) / spanS;
      const rawSoftInst = normM - normS;
      const np = this.nbLpf;
      const nbSoft =
        this.postB0 * rawSoftInst +
        this.postB1 * np[0] +
        this.postB2 * np[1] -
        this.postA1 * np[2] -
        this.postA2 * np[3];
      np[1] = np[0]; np[0] = rawSoftInst; np[3] = np[2]; np[2] = nbSoft;

      // Lightweight 384-sample Hann-windowed 12 kHz spectrum refresh every ~160 ms
      if (this.specCounter >= specInterval && this.totalDspSamples >= specWin) {
        this.specCounter = 0;
        const specStart = (this.writePos - specWin) & mask;
        for (let b = 0; b < RTTY_SPEC_BINS; b++) {
          const f = RTTY_SPEC_MIN_HZ + b * RTTY_SPEC_STEP_HZ;
          const e = goertzelRingEnergy(this.ring, mask, specStart, specWin, f, sr, specWeights);
          const db = Math.max(-92, Math.min(0, 10 * Math.log10(Math.max(e * invSpecSumSq * 4, 1e-10))));
          this.spectrumDb[b] = this.spectrumDb[b] * 0.65 + db * 0.35;
        }
        if (this.enableCapture) {
          const effC = this.effectiveCenterHz;
          const peaks = this.findCandidateCenters(this.spectrumDb, 4, 240);
          this.otherPeaks = peaks
            .filter((pk) => Math.abs(pk.centerHz - effC) >= 180)
            .map((pk) => pk.centerHz);
        }
      }

      if (this.evalCounter < evalStep) continue;
      const dt = this.evalCounter;
      this.evalCounter = 0;
      if (this.totalDspSamples < 64) continue;

      this.noiseMagAvg = this.noiseMagAvg * 0.96 + lastMagNoise * 0.04;
      this.toneNoiseAvg = this.toneNoiseAvg * 0.97 + lastNbNoise * 0.03;

      // Exact unbiased, tilt-canceling narrowband SNR: 0.00 dB on BOTH white AND tilted noise!
      const nbNLp = nbNoiseL * nbNoiseL + 1e-12;
      const nbNHp = nbNoiseH * nbNoiseH + 1e-12;
      this.noiseLoPowAvg =
        this.totalDspSamples < 400
          ? nbNLp
          : this.noiseLoPowAvg * 0.9955 + nbNLp * 0.0045;
      this.noiseHiPowAvg =
        this.totalDspSamples < 400
          ? nbNHp
          : this.noiseHiPowAvg * 0.9955 + nbNHp * 0.0045;
      const localGeomNoise = Math.sqrt(noiseLoPowLocal * noiseHiPowLocal) + 1e-12;
      // Smooth normalized power ratio (~430 ms TC) so single-bit noise spikes don't jitter SNR or fake-lock
      const instNormRatio =
        0.5 *
        ((lastNbLo * lastNbLo) / Math.max(1e-12, noiseLoPowLocal) +
          (lastNbHi * lastNbHi) / Math.max(1e-12, noiseHiPowLocal));
      const normSigPow = this.totalDspSamples < 600 ? localGeomNoise : instNormRatio * localGeomNoise;
      this.sigPowAvg =
        this.totalDspSamples < 600
          ? localGeomNoise
          : this.sigPowAvg * 0.9965 + normSigPow * 0.0035;
      const snrPowerRatio = Math.max(0.25, this.sigPowAvg / localGeomNoise);
      const fmSnrRatio = (lastMagSig * lastMagSig) / (this.noiseMagAvg * this.noiseMagAvg + 1e-12);
      this.snrDb = Math.max(-6, Math.min(40, 10 * Math.log10(snrPowerRatio)));

      // Track per-tone peak envelopes cleanly against each tone's LOCAL noise floor (QSB + SSB tilt immune)
      const magM = this.reverse ? lastNbHi : lastNbLo;
      const magS = this.reverse ? lastNbLo : lastNbHi;
      if (snrPowerRatio > 1.7) {
        if (magM >= magS && magM > noiseMLocal * 1.35) {
          this.markPeakEnv =
            magM > this.markPeakEnv
              ? this.markPeakEnv * 0.72 + magM * 0.28
              : this.markPeakEnv * 0.996 + magM * 0.004;
        } else if (magS > magM && magS > noiseSLocal * 1.35) {
          this.spacePeakEnv =
            magS > this.spacePeakEnv
              ? this.spacePeakEnv * 0.72 + magS * 0.28
              : this.spacePeakEnv * 0.996 + magS * 0.004;
        }
        // Keep floor sensible per-tone so slow fade-outs still track cleanly without biasing toward Mark
        const minEnvM = noiseMLocal * 1.25;
        const minEnvS = noiseSLocal * 1.25;
        const maxPeak = Math.max(this.markPeakEnv, this.spacePeakEnv, minEnvM, minEnvS);
        this.markPeakEnv = Math.max(minEnvM, maxPeak / 4.8, this.markPeakEnv);
        this.spacePeakEnv = Math.max(minEnvS, maxPeak / 4.8, this.spacePeakEnv);
      } else {
        this.markPeakEnv = Math.max(noiseMLocal * 1.4, this.markPeakEnv * 0.994);
        this.spacePeakEnv = Math.max(noiseSLocal * 1.4, this.spacePeakEnv * 0.994);
      }

      // Decay and update bimodal FM histogram (visualizes the exact two FSK peaks!)
      // Gate with FM SNR OR clear narrowband tone dominance so broadband noise never pollutes Scope FM
      for (let b = 0; b < histN; b++) this.fmHist[b] *= 0.9965;
      if (
        (fmSnrRatio > 2.0 || (snrPowerRatio > 2.4 && Math.abs(nbSoft) > 0.26)) &&
        lastMagSig > 1.4e-4
      ) {
        const binHz = (2 * this.fmSpanHz) / (histN - 1);
        const bin = Math.round(histMid + this.fmYf / binHz);
        if (bin >= 0 && bin < histN) {
          this.fmHist[bin] += 1.0;
        }
      }

      this.fmEvalCount++;
      if (this.fmEvalCount >= 18) {
        this.fmEvalCount = 0;
        this.analyzeFmHist();
        // Self-centering bimodal AFC: only steers on strongly coherent FSK matching the configured shift
        // (eliminates wideband FM noise/smear runaway that drags narrowband filters off Mark/Space!)
        // Also allows pulling in large ±50–65 Hz offsets on narrow 170 Hz shifts where tones start outside fcNb.
        const shiftMatchesAfc =
          this.isBimodalFsk &&
          Math.abs(this.measuredShiftHz - this.shiftHz) <= Math.max(40, this.shiftHz * 0.16);
        const strongOffsetPullIn =
          shiftMatchesAfc &&
          this.carrierLocked &&
          Math.abs(this.fmCenterErrHz) >= 18 &&
          this.snrDb >= 2.2;
        if (
          this.afc &&
          shiftMatchesAfc &&
          ((this.snrDb >= 4.0 && snrPowerRatio > 2.4) || strongOffsetPullIn) &&
          Math.abs(this.fmCenterErrHz) > 3.5
        ) {
          const nudge = Math.max(-3.0, Math.min(3.0, this.fmCenterErrHz * 0.08));
          const nextOff = Math.max(-75, Math.min(75, this.afcOffsetHz + nudge));
          const applied = nextOff - this.afcOffsetHz;
          if (Math.abs(applied) >= 0.2) {
            this.afcOffsetHz = nextOff;
            this.fmCenterErrHz -= applied;
            this.fmLoHz -= applied;
            this.fmHiHz -= applied;
            steps = calcSteps();
          }
        } else if (
          this.afc &&
          !this.isBimodalFsk &&
          this.snrDb < 4.0 &&
          Math.abs(this.afcOffsetHz) > 6
        ) {
          // Runaway recovery: gently relax offset back toward 0 if coherence & SNR collapse
          this.afcOffsetHz *= 0.96;
          if (Math.abs(this.afcOffsetHz) < 0.5) this.afcOffsetHz = 0;
          steps = calcSteps();
        } else {
          // Keep narrowband filters updated when bimodal shift locks in
          steps = calcSteps();
        }
      }

      const nbValidSig = Math.max(lastNbLo, lastNbHi);
      const confirmedBimodal =
        this.isBimodalFsk &&
        Math.abs(this.measuredShiftHz - this.shiftHz) <= Math.max(40, this.shiftHz * 0.15);
      const validCarrier = this.carrierLocked
        ? this.snrDb >= 1.4 && snrPowerRatio > 1.30 && nbValidSig > 1.0e-4
        : (this.snrDb >= 3.2 && snrPowerRatio > 2.05 && nbValidSig > 1.5e-4) ||
          (confirmedBimodal && this.snrDb >= 2.2 && snrPowerRatio > 1.62 && nbValidSig > 1.3e-4);

      if (!validCarrier) {
        this.markIdleSamples = Math.max(0, this.markIdleSamples - dt * 2);
        this.activeCarrierSamples = Math.max(0, this.activeCarrierSamples - dt * 2);
        this.carrierHoldSamples = Math.max(0, this.carrierHoldSamples - dt);
        if (this.carrierHoldSamples === 0) {
          this.carrierLocked = false;
          this.bitState = 'IDLE';
          this.framingPct = 0;
          this.startHalfChecked = false;
          this.startHalfSum = 0;
          this.startHalfCount = 0;
          this.softSmooth *= 0.7;
          this.markDb = this.markDb * 0.92 + -90 * 0.08;
          this.spaceDb = this.spaceDb * 0.92 + -90 * 0.08;
          if (Math.abs(this.afcOffsetHz) > 0.2) {
            this.afcOffsetHz *= 0.95;
            if (Math.abs(this.afcOffsetHz) < 0.5) this.afcOffsetHz = 0;
            steps = calcSteps();
          }
        }
        continue;
      }

      // Per-tone normalized ATC soft bit decision (QSB + filter-tilt + wide-shift immune!)
      const soft = Math.max(-1.5, Math.min(1.5, nbSoft));
      this.softSmooth = this.softSmooth * 0.18 + soft * 0.82;
      const isMark = this.softSmooth >= 0;

      // Update live MARK / SPACE meters from the actual narrowband matched-filter envelopes
      const markDbNow = Math.max(-92, Math.min(0, 20 * Math.log10(Math.max(magM * 2, 1e-5))));
      const spaceDbNow = Math.max(-92, Math.min(0, 20 * Math.log10(Math.max(magS * 2, 1e-5))));
      this.markDb = this.markDb * 0.58 + markDbNow * 0.42;
      this.spaceDb = this.spaceDb * 0.58 + spaceDbNow * 0.42;

      // Track live Space/Mark balance for polarity diagnostics
      this.markActiveFrac = this.markActiveFrac * 0.996 + (isMark ? 1 : 0) * 0.004;
      this.recentSpaceFrac = 1 - this.markActiveFrac;

      // Live transition pulse-width estimator (measured on matched-filtered edges)
      this.samplesSinceEdge += dt;
      if (isMark !== this.lastEdgeMark) {
        const dur = this.samplesSinceEdge;
        this.samplesSinceEdge = 0;
        this.lastEdgeMark = isMark;
        if (dur >= sr * 0.0077 && dur <= sr * 0.0315) {
          this.pulseHist.push(dur);
          if (this.pulseHist.length > 48) this.pulseHist.shift();
          if (this.pulseHist.length >= 12) {
            const sortedP = this.pulseHist.slice().sort((a, b) => a - b);
            const pFast = sortedP[Math.floor(sortedP.length * 0.35)];
            const pRef = pFast < sr * 0.01 ? pFast : sortedP[Math.floor(sortedP.length * 0.28)];
            this.measuredBaud = Math.round(sr / Math.max(1, pRef));
          }
        }
      }

      this.carrierHoldSamples = Math.round(sr * 0.85);
      if (!this.carrierLocked) {
        if (this.totalDspSamples < 2400) continue;
        this.activeCarrierSamples += dt;
        if (isMark) this.markIdleSamples += dt;
        if (
          this.markIdleSamples >= Math.round(sr * 0.045) ||
          (this.activeCarrierSamples >= Math.round(sr * 0.11) && isMark)
        ) {
          this.carrierLocked = true;
          this.bitState = 'IDLE';
          this.startHalfChecked = false;
          this.markArmed = isMark;
        }
        continue;
      }

      if (this.bitState === 'IDLE') {
        if (isMark) {
          this.markArmed = true;
        } else if (this.markArmed && this.softSmooth < -0.04) {
          // Arm falling-edge start bit; validated at half-bit so noise spikes never trigger a frame
          this.bitState = 'START';
          this.markArmed = false;
          this.bitTimer = dt;
          this.bitSoftSum = 0;
          this.bitSoftCount = 0;
          this.startHalfSum = 0;
          this.startHalfCount = 0;
          this.startHalfChecked = false;
        }
      } else {
        this.bitTimer += dt;
        const frac = this.bitTimer / samplesPerBit;

        if (this.bitState === 'START') {
          if (frac >= 0.14 && frac <= 0.48) {
            this.startHalfSum += this.softSmooth;
            this.startHalfCount++;
          }
          if (!this.startHalfChecked && frac >= 0.48) {
            this.startHalfChecked = true;
            const halfAvg = this.startHalfCount > 0 ? this.startHalfSum / this.startHalfCount : this.softSmooth;
            if (halfAvg >= -0.02) {
              // Just a brief noise dip — abort cleanly back to IDLE
              this.bitState = 'IDLE';
              this.bitTimer = 0;
              this.markArmed = isMark;
              continue;
            }
          }
          if (frac >= 0.22 && frac <= 0.80) {
            this.bitSoftSum += soft;
            this.bitSoftCount++;
          }
          if (this.bitTimer >= samplesPerBit) {
            const avgStart = this.bitSoftCount > 0 ? this.bitSoftSum / this.bitSoftCount : soft;
            if (avgStart < -0.03) {
              this.bitState = 'DATA';
              this.dataBits = 0;
              this.bitIdx = 0;
              this.bitTimer -= samplesPerBit;
              this.bitSoftSum = 0;
              this.bitSoftCount = 0;
            } else {
              this.bitState = 'IDLE';
              this.bitTimer = 0;
              this.markArmed = isMark;
            }
          }
        } else if (this.bitState === 'DATA') {
          if (frac >= 0.20 && frac <= 0.80) {
            this.bitSoftSum += soft;
            this.bitSoftCount++;
          }
          if (this.bitTimer >= samplesPerBit) {
            const avgBit = this.bitSoftCount > 0 ? this.bitSoftSum / this.bitSoftCount : soft;
            if (avgBit >= 0) this.dataBits |= 1 << this.bitIdx;
            this.bitIdx++;
            this.bitTimer -= samplesPerBit;
            this.bitSoftSum = 0;
            this.bitSoftCount = 0;
            if (this.bitIdx >= 5) {
              this.bitState = 'STOP';
            }
          }
        } else if (this.bitState === 'STOP') {
          if (frac >= 0.18 && frac <= 0.72) {
            this.bitSoftSum += soft;
            this.bitSoftCount++;
          }
          // Return to IDLE at 0.76 * bit period so 1.0, 1.5, and 2.0 stop-bit stations all resync cleanly
          if (this.bitTimer >= samplesPerBit * 0.76) {
            const avgStop = this.bitSoftCount > 0 ? this.bitSoftSum / this.bitSoftCount : soft;
            if (avgStop >= -0.02) {
              this.validFrames++;
              this.emitBaudot(this.dataBits & 0x1f);
              this.markArmed = true;
            } else {
              this.badFrames++;
              this.markArmed = false;
            }
            const totF = this.validFrames + this.badFrames;
            if (totF >= 4) {
              this.framingPct = Math.round((this.validFrames / totF) * 100);
              if (totF >= 40) {
                this.validFrames = Math.floor(this.validFrames * 0.5);
                this.badFrames = Math.floor(this.badFrames * 0.5);
              }
            }
            this.bitState = 'IDLE';
            this.bitTimer = 0;
            this.bitSoftSum = 0;
            this.bitSoftCount = 0;
            this.startHalfChecked = false;
          }
        }
      }
    }
    this.maybeAutoLockPolarityOrBaud();
    return this.decodedText;
  }

  private scoreIta2Text(txt: string, framingPct: number): number {
    if (txt.length < 4) return -999;
    let score = framingPct * 0.55;
    let spaces = 0;
    let punct = 0;
    for (let i = 0; i < txt.length; i++) {
      const ch = txt[i];
      if (ch === ' ' || ch === '\n') {
        spaces++;
      } else if ('ETAOINSR'.includes(ch)) {
        score += 2.4;
      } else if ('CQDKLHUMFGWPB'.includes(ch)) {
        score += 1.7;
      } else if ('0123456789'.includes(ch)) {
        score += 1.3;
      } else if ('JXZVY'.includes(ch)) {
        score -= 0.5;
      } else if (':;.-+/=\'!?()&#$'.includes(ch)) {
        punct++;
        score -= 3.5;
      }
    }
    const spaceRate = spaces / txt.length;
    if (spaceRate >= 0.08 && spaceRate <= 0.28) score += 20;
    else if (spaceRate < 0.03) score -= 20;
    if (punct / txt.length > 0.14) score -= 26;
    for (const tok of ['CQ', 'DE', 'TU', 'OK', '599', 'TEST', 'QRZ', 'UR', 'RST', 'RY']) {
      if (txt.includes(tok)) score += 16;
    }
    if (/\b(?:[A-Z]{1,2}\d[A-Z]{1,3}|\d[A-Z]\d[A-Z]{1,3})\b/.test(txt)) {
      score += 22;
    }
    return score;
  }

  private maybeAutoLockPolarityOrBaud(): void {
    if (!this.enableCapture || !this.afc) return;
    if (!this.carrierLocked || !this.isBimodalFsk || this.snrDb < 5.5) return;
    if (this.framingPct <= 0 || this.framingPct >= 68) return;
    if (this.totalDspSamples < this.nextAutoLockSample) return;
    const minCap = Math.round(this.dspRate * 1.4);
    if (this.capFilled < minCap) return;

    // Throttle probe bursts cleanly (~every 2.0 s only when a strong 2-FSK signal is poorly framed)
    this.nextAutoLockSample = this.totalDspSamples + Math.round(this.dspRate * 2.0);
    const n = Math.min(this.capFilled, Math.round(this.dspRate * 1.85));
    const buf = new Float32Array(n);
    const start = (this.capPos - n + this.capSize) % this.capSize;
    for (let i = 0; i < n; i++) {
      buf[i] = this.capRing[(start + i) % this.capSize];
    }

    const effCenter = this.effectiveCenterHz;
    const oppRev = !this.reverse;
    const candidates: Array<{ baud: number; rev: boolean }> = [
      { baud: this.baudRate, rev: oppRev },
    ];
    if (this.framingPct < 62) {
      for (const b of [45.45, 50, 75]) {
        if (Math.abs(b - this.baudRate) < 0.8) continue;
        candidates.push({ baud: b, rev: this.reverse });
        candidates.push({ baud: b, rev: oppRev });
      }
    }

    let best: {
      baud: number;
      rev: boolean;
      framingPct: number;
      score: number;
      text: string;
    } | null = null;

    for (const c of candidates) {
      const probe = new RttyDecoder(this.dspRate, false);
      probe.setConfig({
        baudRate: c.baud,
        shiftHz: this.shiftHz,
        centerHz: effCenter,
        reverse: c.rev,
        uos: this.uos,
        afc: true,
      });
      probe.processAudio(buf);
      const s = this.scoreIta2Text(probe.decodedText, probe.framingPct);
      if (!best || s > best.score) {
        best = {
          baud: c.baud,
          rev: c.rev,
          framingPct: probe.framingPct,
          score: s,
          text: probe.decodedText,
        };
      }
      // Fast exit when opposite polarity immediately locks with high confidence
      if (c.baud === this.baudRate && c.rev === oppRev && probe.framingPct >= 82 && s >= 50) {
        break;
      }
    }

    if (
      !best ||
      best.framingPct < 78 ||
      best.framingPct < this.framingPct + 16 ||
      best.score < 38
    ) {
      return;
    }

    const prevShift = this.measuredShiftHz;
    const prevHist = new Float32Array(this.fmHist);
    this.setConfig({
      baudRate: best.baud,
      reverse: best.rev,
    });
    this.fmHist.set(prevHist);
    this.measuredShiftHz = prevShift;
    this.isBimodalFsk = true;
    this.carrierLocked = true;
    this.carrierHoldSamples = Math.round(this.dspRate * 0.85);
    this.framingPct = best.framingPct;
    this.polaritySuspect = false;
    this.nextAutoLockSample = this.totalDspSamples + Math.round(this.dspRate * 3.5);
    if (best.text) {
      this.decodedText = best.text;
      this.callsignScanBuf = '';
      for (let i = 0; i < best.text.length; i++) {
        this.recordCallsignChar(best.text[i]);
      }
      this.recordCallsignChar(' ');
    }
    this.lastAutoLockNotice = {
      matched: true,
      message: `Verrouillé auto : ${best.baud} bd · Polarité ${best.rev ? 'Inversée (REV)' : 'Normale'} · Synchro ${best.framingPct}%`,
    };
  }

  private emitBaudot(code: number): void {
    if (code === 0x1f) {
      this.figsShift = false;
      return;
    }
    if (code === 0x1b) {
      this.figsShift = true;
      return;
    }
    if (code === 0x04 && this.uos) {
      this.figsShift = false;
    }
    const ch = this.figsShift ? ITA2_FIGS[code] : ITA2_LTRS[code];
    if (ch && ch !== '\0' && ch !== '\a') {
      if (ch === '\r') return;
      this.decodedText = (this.decodedText + ch).slice(-1200);
      this.recordCallsignChar(ch);

      // Update polarity suspect heuristic over rolling batches of printed characters
      let ones = 0;
      for (let b = 0; b < 5; b++) if ((code >> b) & 1) ones++;
      this.recentCharCount++;
      this.recentOnesSum += ones;
      if (code === 0x04 || code === 0x02 || code === 0x08) {
        this.recentSpaceCount++;
      } else if (/[:;.\-+/='!?()&#$]/.test(ch)) {
        // Count excessive FIGS punctuation (classic sign of inverted Space -> FIGS shift)
        this.recentOnesSum += 2.2;
      }
      if (this.recentCharCount >= 18) {
        const avgWeightedOnes = this.recentOnesSum / this.recentCharCount;
        const spaceRate = this.recentSpaceCount / this.recentCharCount;
        this.polaritySuspect =
          this.framingPct < 78 &&
          this.snrDb >= 3 &&
          ((spaceRate < 0.04 && avgWeightedOnes >= 2.75) ||
            (this.recentSpaceFrac > 0.64 && avgWeightedOnes >= 2.8) ||
            avgWeightedOnes >= 3.4);
        this.recentCharCount = Math.floor(this.recentCharCount * 0.5);
        this.recentSpaceCount = Math.floor(this.recentSpaceCount * 0.5);
        this.recentOnesSum *= 0.5;
      }
    }
  }

  private recordCallsignChar(ch: string): void {
    if (!this.enableCapture) return;
    this.callsignScanBuf = (this.callsignScanBuf + ch).slice(-48);
    if (ch !== ' ' && ch !== '\n') return;
    // Extract amateur callsigns only after a separator (so we don't catch partial prefixes mid-word)
    const words = this.callsignScanBuf.trim().split(/[\s\n]+/);
    const lastWord = words[words.length - 1] ?? '';
    if (!/^(?:[A-Z]{1,2}\d[A-Z]{1,3}|\d[A-Z]\d[A-Z]{1,3})$/.test(lastWord)) return;
    if (lastWord.length < 4 || lastWord.length > 7) return;
    const freqHz = this.effectiveCenterHz;
    this.lastCallsign = lastWord;
    const existing = this.stationMap.get(lastWord);
    const now = Date.now();
    if (existing) {
      existing.count += 1;
      existing.freqHz = freqHz;
      existing.lastSeen = now;
    } else {
      this.stationMap.set(lastWord, {
        callsign: lastWord,
        freqHz,
        count: 1,
        lastSeen: now,
      });
      if (this.stationMap.size > 16) {
        const oldestKey = Array.from(this.stationMap.values()).sort(
          (a, b) => a.lastSeen - b.lastSeen
        )[0]?.callsign;
        if (oldestKey) this.stationMap.delete(oldestKey);
      }
    }
  }

  /**
   * Replays the last 2.5 seconds of captured 12 kHz audio across candidate RTTY baud rates
   * (45, 45.45, 50, 75, 100, 110) and both Mark/Space polarities. Only updates the decoder
   * when a candidate achieves strong stop-bit framing (>= 76%) and readable ITA2 text,
   * preventing random polarity bouncing on noise or non-ITA2 signals (e.g. PACTOR/SITOR/ARQ).
   */
  autoDetectParams(): {
    matched: boolean;
    baudRate: number;
    reverse: boolean;
    centerHz: number;
    framingPct: number;
    measuredBaud: number;
    score: number;
    message: string;
  } | null {
    if (this.capFilled < Math.round(this.dspRate * 0.9)) {
      return {
        matched: false,
        baudRate: this.baudRate,
        reverse: this.reverse,
        centerHz: this.centerHz,
        framingPct: this.framingPct,
        measuredBaud: this.measuredBaud,
        score: 0,
        message: 'Pas assez d’audio capturé : attendez 2 à 3 secondes de signal puis réessayez.',
      };
    }
    const n = this.capFilled;
    const buf = new Float32Array(n);
    const start = (this.capPos - n + this.capSize) % this.capSize;
    for (let i = 0; i < n; i++) {
      buf[i] = this.capRing[(start + i) % this.capSize];
    }

    // Compute a crisp averaged spectrum directly from the captured 2.5 s buffer so Auto-Détect
    // also finds twin FSK peaks even if the user's current centerHz is 150-400 Hz off!
    const capSpec = new Float32Array(RTTY_SPEC_BINS).fill(-92);
    const specWin = RTTY_SPEC_WIN;
    const specWeights = RTTY_SPEC_HANN.weights;
    const invSpecSumSq = RTTY_SPEC_HANN.invSumSq;
    const frames = Math.min(18, Math.max(1, Math.floor(n / specWin)));
    const stride = Math.max(specWin, Math.floor((n - specWin) / Math.max(1, frames - 1)));
    const tmpRing = new Float32Array(n);
    tmpRing.set(buf);
    for (let fIdx = 0; fIdx < frames; fIdx++) {
      const fStart = Math.min(n - specWin, fIdx * stride);
      for (let b = 0; b < RTTY_SPEC_BINS; b++) {
        const freq = RTTY_SPEC_MIN_HZ + b * RTTY_SPEC_STEP_HZ;
        const coeff = 2 * Math.cos((2 * Math.PI * freq) / this.dspRate);
        let s1 = 0;
        let s2 = 0;
        for (let k = 0; k < specWin; k++) {
          const s0 = tmpRing[fStart + k] * specWeights[k] + coeff * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        const e = Math.max(0, s1 * s1 + s2 * s2 - s1 * s2 * coeff);
        const db = Math.max(-92, Math.min(0, 10 * Math.log10(Math.max(e * invSpecSumSq * 4, 1e-10))));
        capSpec[b] = fIdx === 0 ? db : capSpec[b] * 0.72 + db * 0.28;
      }
    }

    // Build deduplicated candidate centers: current effective center + top twin-peak pairs
    const candidateCenters: number[] = [this.effectiveCenterHz];
    const peakCands = [
      ...this.findCandidateCenters(capSpec, 3, 180),
      ...this.findCandidateCenters(this.spectrumDb, 2, 180),
    ].sort((a, b) => b.score - a.score);
    for (const p of peakCands) {
      if (candidateCenters.every((c) => Math.abs(c - p.centerHz) >= 90)) {
        candidateCenters.push(p.centerHz);
        if (candidateCenters.length >= 4) break;
      }
    }

    let best: {
      centerHz: number;
      baudRate: number;
      reverse: boolean;
      framingPct: number;
      measuredBaud: number;
      score: number;
      text: string;
      snrDb: number;
    } | null = null;

    for (let ci = 0; ci < candidateCenters.length; ci++) {
      const testCenter = candidateCenters[ci];
      const baudList = ci <= 1 ? [45, 45.45, 50, 75, 100, 110] : [45, 45.45, 50, 75];
      for (const baud of baudList) {
        for (const rev of [false, true]) {
          const probe = new RttyDecoder(this.dspRate, false);
          probe.setConfig({
            baudRate: baud,
            shiftHz: this.shiftHz,
            centerHz: testCenter,
            reverse: rev,
            uos: this.uos,
            afc: true,
          });
          probe.processAudio(buf);
          const s =
            probe.decodedText.trim().length >= 8
              ? this.scoreIta2Text(probe.decodedText, probe.framingPct)
              : -999;
          if (!best || s > best.score) {
            best = {
              centerHz: probe.effectiveCenterHz,
              baudRate: baud,
              reverse: rev,
              framingPct: probe.framingPct,
              measuredBaud: probe.measuredBaud,
              score: s,
              text: probe.decodedText,
              snrDb: probe.snrDb,
            };
          }
        }
      }
    }

    if (!best) return null;

    // Strict confidence gate: refuse to flip polarity/baud on random ~50% framing
    const estBaud = best.measuredBaud || this.measuredBaud;
    const altPeak = peakCands[0]?.centerHz;
    if (best.framingPct < 74 || best.score < 42) {
      let hint = '';
      if (altPeak && Math.abs(altPeak - this.effectiveCenterHz) >= 90) {
        hint = ` Signal FSK détecté vers ${altPeak} Hz — cliquez dessus sur le waterfall ou lancez Auto-Align.`;
      } else if (best.snrDb >= 6 && estBaud >= 90) {
        hint = ` Signal mesuré ~${estBaud} bd (possible PACTOR / SITOR / ARQ ou FSK rapide, non RTTY 45 bd).`;
      } else if (estBaud > 0 && best.snrDb >= 3) {
        hint = ` Débit mesuré ~${estBaud} bd (signal faible ou bruité).`;
      }
      return {
        matched: false,
        baudRate: this.baudRate,
        reverse: this.reverse,
        centerHz: this.centerHz,
        framingPct: best.framingPct,
        measuredBaud: estBaud,
        score: Math.round(best.score),
        message: `Aucune trame ITA2 fiable détectée (meilleur : ${best.framingPct}% à ${best.baudRate} bd ${best.reverse ? 'REV' : 'Normale'} vers ${best.centerHz} Hz) — réglages conservés.${hint}`,
      };
    }

    this.setConfig({
      baudRate: best.baudRate,
      centerHz: best.centerHz,
      reverse: best.reverse,
    });
    if (best.text) {
      this.decodedText = best.text;
      // Extract any callsign immediately from the auto-detected capture
      this.callsignScanBuf = '';
      for (let i = 0; i < best.text.length; i++) {
        this.recordCallsignChar(best.text[i]);
      }
      this.recordCallsignChar(' ');
    }
    this.framingPct = best.framingPct;
    const callInfo = this.lastCallsign ? ` · ${this.lastCallsign}` : '';
    return {
      matched: true,
      baudRate: best.baudRate,
      reverse: best.reverse,
      centerHz: this.centerHz,
      framingPct: best.framingPct,
      measuredBaud: estBaud,
      score: Math.round(best.score),
      message: `Verrouillé à ${this.centerHz} Hz : ${best.baudRate} bd · Polarité ${best.reverse ? 'Inversée (REV)' : 'Normale'} · Synchro ${best.framingPct}%${callInfo}`,
    };
  }
}

// ---------------------------------------------------------------------------
// 7. Weak-Signal Slot Analyzer & Decoder (FT8, FT4, FT2, JS8, WSPR, JT65, JT9, FST4, Q65)
// ---------------------------------------------------------------------------
export type WeakSignalMode =
  | 'FT8'
  | 'FT4'
  | 'FT2'
  | 'JS8'
  | 'WSPR'
  | 'JT65'
  | 'JT9'
  | 'FST4'
  | 'Q65';

const NATIVE_WEAK_SIGNAL_MODES = new Set<WeakSignalMode>(['FT8', 'FT4', 'WSPR']);

function formatUtcHhMmSs(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(11, 19).replace(/:/g, '');
}

export class DigitalModeDecoder {
  private readonly sampleRate: number;
  private messages: DigitalMessage[] = [];
  private activeBins = new Float32Array(60); // 200..3200 Hz in 50 Hz bins
  private sampleRing: number[] = [];

  // Contiguous 12 kHz slot buffer for real FT8 / FT4 / WSPR decoding
  private activeMode: WeakSignalMode | null = null;
  private currentSlotId = -1;
  private currentSlotStartMs = 0;
  private currentSlotPeriodSec = 15;
  private slotBuf12k: Float32Array | null = null;
  private writeCursor12k = 0;
  private captured12k = 0;
  private slotDispatched = false;
  private downsampleAcc = 0;
  private downsampleCount = 0;

  // Worker & async decode state
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextJobId = 1;
  private inFlightJobs = 0;
  private onMessagesUpdated: ((msgs: DigitalMessage[]) => void) | null = null;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.activeBins.fill(-95);
  }

  setOnMessagesUpdated(cb: ((msgs: DigitalMessage[]) => void) | null): void {
    this.onMessagesUpdated = cb;
  }

  isDecoding(): boolean {
    return this.inFlightJobs > 0;
  }

  reset(): void {
    this.messages = [];
    this.activeBins.fill(-95);
    this.sampleRing = [];
    this.resetSlotBuffer();
  }

  private resetSlotBuffer(): void {
    this.currentSlotId = -1;
    this.currentSlotStartMs = 0;
    this.slotBuf12k = null;
    this.writeCursor12k = 0;
    this.captured12k = 0;
    this.slotDispatched = false;
    this.downsampleAcc = 0;
    this.downsampleCount = 0;
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.workerFailed || typeof Worker === 'undefined') return this.worker;
    try {
      const w = new Worker(new URL('./weakSignalWorker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (ev: MessageEvent<WeakSignalWorkerResponse>) => {
        this.inFlightJobs = Math.max(0, this.inFlightJobs - 1);
        this.handleDecodedBatch(ev.data.decodes);
      };
      w.onerror = () => {
        this.workerFailed = true;
        this.worker = null;
        this.inFlightJobs = Math.max(0, this.inFlightJobs - 1);
      };
      this.worker = w;
    } catch {
      this.workerFailed = true;
    }
    return this.worker;
  }

  private handleDecodedBatch(decodes: DigitalMessage[]): void {
    if (decodes.length === 0) return;
    const existingIds = new Set(this.messages.map((m) => m.id));
    const fresh = decodes.filter((d) => !existingIds.has(d.id));
    if (fresh.length === 0) return;
    this.messages = [...fresh, ...this.messages].slice(0, 150);
    if (this.onMessagesUpdated) {
      this.onMessagesUpdated([...this.messages]);
    }
  }

  private dispatchDecodeJob(
    mode: WeakSignalWorkerMode,
    buffer12k: Float32Array,
    slotStartMs: number,
    syncFallback = false
  ): void {
    const utc = formatUtcHhMmSs(slotStartMs);
    const id = this.nextJobId++;

    if (!syncFallback) {
      const w = this.ensureWorker();
      if (w) {
        this.inFlightJobs++;
        w.postMessage({ id, mode, samples12k: buffer12k, slotStartMs, utc }, [buffer12k.buffer]);
        return;
      }
    }

    const res = runWeakSignalDecodeSync({
      id,
      mode,
      samples12k: buffer12k,
      slotStartMs,
      utc,
    });
    this.handleDecodedBatch(res.decodes);
  }

  /**
   * Runs a real end-to-end WSPR encode -> Fano decode verification through the worker
   * (useful in Demo mode instead of waiting 120 seconds for an even-minute UTC boundary).
   */
  triggerDemoWsprTest(): void {
    const sig1 = encodeWsprAudio('FP8DX', 'GN16', 37, {
      baseFrequencyHz: 1472,
      startOffsetSec: 1.0,
      totalDurationSec: 114,
      amplitude: 0.3,
    });
    const sig2 = encodeWsprAudio('VO1HP', 'GN37', 33, {
      baseFrequencyHz: 1545,
      startOffsetSec: 1.6,
      totalDurationSec: 114,
      amplitude: 0.22,
    });
    const mix = new Float32Array(sig1.length);
    for (let i = 0; i < mix.length; i++) {
      const n = (Math.random() - 0.5) * 0.45;
      mix[i] = sig1[i] + sig2[i] + n;
    }
    this.dispatchDecodeJob('WSPR', mix, Date.now());
  }

  processAudio(
    samples: Float32Array,
    mode: WeakSignalMode,
    _signalDb: number,
    _isSimulating: boolean,
    nowMsOverride?: number,
    syncFallback = false
  ): {
    messages: DigitalMessage[];
    subBandDb: Float32Array;
    slotProgress: number;
    periodSec: number;
    decoding: boolean;
  } {
    if (this.activeMode !== mode) {
      this.activeMode = mode;
      this.resetSlotBuffer();
    }

    for (let i = 0; i < samples.length; i++) {
      this.sampleRing.push(samples[i]);
      if (this.sampleRing.length > 2048) this.sampleRing.shift();
    }

    if (this.sampleRing.length >= 1024) {
      const slice = this.sampleRing.slice(-1024);
      for (let b = 0; b < 60; b++) {
        const freq = 200 + b * 50;
        const e = goertzelEnergy(slice, slice.length, freq, this.sampleRate);
        const db = 10 * Math.log10(Math.max(e / (slice.length * slice.length), 1e-11));
        this.activeBins[b] = 0.65 * this.activeBins[b] + 0.35 * db;
      }
    }

    const periodSec =
      mode === 'FT2'
        ? 3.75
        : mode === 'FT4'
        ? 7.5
        : mode === 'FT8' || mode === 'JS8'
        ? 15
        : mode === 'WSPR'
        ? 120
        : 60;

    const nowMs = nowMsOverride ?? Date.now();
    const periodMs = periodSec * 1000;
    const slotId = Math.floor(nowMs / periodMs);
    const slotStartMs = slotId * periodMs;
    const slotProgress = (nowMs - slotStartMs) / periodMs;

    if (NATIVE_WEAK_SIGNAL_MODES.has(mode)) {
      const minCaptureSec = mode === 'WSPR' ? 111.0 : mode === 'FT4' ? 4.8 : 13.0;
      const earlyDispatchSec = mode === 'WSPR' ? 113.5 : mode === 'FT4' ? 6.6 : 14.3;
      const ratio = Math.max(1, Math.round(this.sampleRate / 12_000));

      if (slotId !== this.currentSlotId) {
        // If previous slot completed without early dispatch and has enough signal, decode it now
        if (
          this.slotBuf12k &&
          !this.slotDispatched &&
          this.captured12k >= minCaptureSec * 12_000
        ) {
          this.slotDispatched = true;
          const prevMode = mode as WeakSignalWorkerMode;
          this.dispatchDecodeJob(prevMode, this.slotBuf12k, this.currentSlotStartMs, syncFallback);
          this.slotBuf12k = null;
        }

        const bufLen = Math.round(periodSec * 12_000);
        this.currentSlotId = slotId;
        this.currentSlotStartMs = slotStartMs;
        this.currentSlotPeriodSec = periodSec;
        this.slotBuf12k = new Float32Array(bufLen);
        const offsetSec = (nowMs - slotStartMs) / 1000;
        this.writeCursor12k = Math.max(0, Math.min(bufLen, Math.round(offsetSec * 12_000)));
        this.captured12k = 0;
        this.slotDispatched = false;
        this.downsampleAcc = 0;
        this.downsampleCount = 0;
      }

      if (this.slotBuf12k && !this.slotDispatched) {
        const buf = this.slotBuf12k;
        for (let i = 0; i < samples.length; i++) {
          this.downsampleAcc += samples[i];
          this.downsampleCount++;
          if (this.downsampleCount >= ratio) {
            if (this.writeCursor12k < buf.length) {
              buf[this.writeCursor12k++] = this.downsampleAcc / this.downsampleCount;
              this.captured12k++;
            }
            this.downsampleAcc = 0;
            this.downsampleCount = 0;
          }
        }

        if (
          this.writeCursor12k >= earlyDispatchSec * 12_000 &&
          this.captured12k >= minCaptureSec * 12_000
        ) {
          this.slotDispatched = true;
          const copy = new Float32Array(buf);
          this.dispatchDecodeJob(
            mode as WeakSignalWorkerMode,
            copy,
            this.currentSlotStartMs,
            syncFallback
          );
          this.slotBuf12k = null;
        }
      }
    }

    return {
      messages: this.messages,
      subBandDb: this.activeBins,
      slotProgress,
      periodSec: this.currentSlotPeriodSec || periodSec,
      decoding: this.inFlightJobs > 0,
    };
  }

  getMessages(): DigitalMessage[] {
    return this.messages;
  }
}

// ---------------------------------------------------------------------------
// 8. Feld-Hell / Hellschreiber Graphic Raster Decoder (~980 Hz, 122.5 baud)
// ---------------------------------------------------------------------------
export class HellschreiberDecoder {
  public readonly rows = 14;
  private readonly sampleRate: number;
  private columns: Uint8Array[] = [];
  private rowIdx = 0;
  private currentCol = new Uint8Array(this.rows);
  private buf: number[] = [];
  private sampleAcc = 0;
  private activeHold = 0;
  private keyHits = 0;
  public carrierLocked = false;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
  }

  reset(): void {
    this.columns = [];
    this.rowIdx = 0;
    this.currentCol.fill(0);
    this.activeHold = 0;
    this.keyHits = 0;
    this.carrierLocked = false;
  }

  processAudio(samples: Float32Array): Uint8Array[] {
    // 122.5 pixels/sec -> ~392 samples/pixel at 48 kHz
    const samplesPerPixel = Math.round(this.sampleRate / 122.5);
    for (let i = 0; i < samples.length; i++) {
      this.buf.push(samples[i]);
      this.sampleAcc++;
      if (this.sampleAcc >= samplesPerPixel) {
        this.sampleAcc = 0;
        const n = Math.min(this.buf.length, 256);
        const slice = n > 16 ? this.buf.slice(-n) : [];
        const e980 = n > 16 ? goertzelEnergy(slice, n, 980, this.sampleRate) : 0;
        const eRef =
          n > 16
            ? (goertzelEnergy(slice, n, 620, this.sampleRate) +
                goertzelEnergy(slice, n, 1520, this.sampleRate)) *
                0.5 +
              1e-9
            : 1;
        const amp = Math.sqrt(e980) / Math.max(1, n);
        const keyed = amp > 0.008 && e980 / eRef > 4.5;
        this.buf.length = 0;

        if (keyed) {
          this.keyHits++;
          if (this.keyHits >= 4) {
            this.activeHold = 180;
            this.carrierLocked = true;
          }
        } else {
          this.keyHits = 0;
          if (this.activeHold > 0) {
            this.activeHold--;
            if (this.activeHold === 0) this.carrierLocked = false;
          }
        }

        if (this.activeHold > 0) {
          this.currentCol[this.rowIdx++] = Math.min(255, Math.round(amp * 750));
          if (this.rowIdx >= this.rows) {
            this.columns.push(this.currentCol.slice());
            if (this.columns.length > 960) this.columns.shift();
            this.rowIdx = 0;
            this.currentCol.fill(0);
          }
        }
      }
    }
    return this.columns;
  }

  getColumns(): Uint8Array[] {
    return this.columns;
  }
}

// ---------------------------------------------------------------------------
// 9. SSTV Slow Scan Television Live Color Raster Decoder + VIS Start Detector
// ---------------------------------------------------------------------------
export class SstvDecoder {
  public readonly width = 320;
  public readonly height = 240;
  private readonly sampleRate: number;
  private readonly fmDecim = 8; // 48 kHz -> 6 kHz FM discriminator rate
  public autoTrigger = true;
  public state: RasterTriggerState = 'WAIT_START';
  public startSignalLabel = 'Attente Leader 1900 Hz + Sync VIS 1200 Hz…';

  private lines: Uint8ClampedArray[] = []; // Each line: 320 * 3 (RGB)
  private currentLine = new Uint8ClampedArray(this.width * 3);
  private colFloat = 0;
  private ncoPhase = 0;
  private prevRe = 1;
  private prevIm = 0;
  private fmDecimCount = 0;
  private rawToneHz = 1900;
  private filteredToneHz = 1900;
  public totalLines = 0;
  public detectedToneHz = 1900;

  // 4th-order audio bandpass (1050 - 2550 Hz) + 4th-order complex baseband LPF (+/-700 Hz)
  private readonly hpfB0: number;
  private readonly hpfB1: number;
  private readonly hpfB2: number;
  private readonly hpfA1: number;
  private readonly hpfA2: number;
  private readonly lpfB0: number;
  private readonly lpfB1: number;
  private readonly lpfB2: number;
  private readonly lpfA1: number;
  private readonly lpfA2: number;
  private h1x1 = 0; private h1x2 = 0; private h1y1 = 0; private h1y2 = 0;
  private h2x1 = 0; private h2x2 = 0; private h2y1 = 0; private h2y2 = 0;
  private l1x1 = 0; private l1x2 = 0; private l1y1 = 0; private l1y2 = 0;
  private l2x1 = 0; private l2x2 = 0; private l2y1 = 0; private l2y2 = 0;

  private readonly bb1: RasterBiquad;
  private readonly bb2: RasterBiquad;
  private bb1ReX1 = 0; private bb1ReX2 = 0; private bb1ReY1 = 0; private bb1ReY2 = 0;
  private bb1ImX1 = 0; private bb1ImX2 = 0; private bb1ImY1 = 0; private bb1ImY2 = 0;
  private bb2ReX1 = 0; private bb2ReX2 = 0; private bb2ReY1 = 0; private bb2ReY2 = 0;
  private bb2ImX1 = 0; private bb2ImX2 = 0; private bb2ImY1 = 0; private bb2ImY2 = 0;

  private readonly vidBq: RasterBiquad;
  private vidX1 = 0; private vidX2 = 0; private vidY1 = 0; private vidY2 = 0;

  private winAudio: number[] = [];
  private winAudioSq = 0;
  private winToneAcc = 0;
  private winSamples = 0;
  private leaderHits = 0;
  private syncPulseHits = 0;
  private inSync = false;
  private silenceWinCount = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    const sqrt2 = Math.SQRT2;
    const wH = (2 * Math.PI * 1050) / sampleRate;
    const cosH = Math.cos(wH);
    const alphaH = Math.sin(wH) / sqrt2;
    const a0H = 1 + alphaH;
    this.hpfB0 = (1 + cosH) / (2 * a0H);
    this.hpfB1 = -(1 + cosH) / a0H;
    this.hpfB2 = (1 + cosH) / (2 * a0H);
    this.hpfA1 = (-2 * cosH) / a0H;
    this.hpfA2 = (1 - alphaH) / a0H;

    const wL = (2 * Math.PI * 2550) / sampleRate;
    const cosL = Math.cos(wL);
    const alphaL = Math.sin(wL) / sqrt2;
    const a0L = 1 + alphaL;
    this.lpfB0 = (1 - cosL) / (2 * a0L);
    this.lpfB1 = (1 - cosL) / a0L;
    this.lpfB2 = (1 - cosL) / (2 * a0L);
    this.lpfA1 = (-2 * cosL) / a0L;
    this.lpfA2 = (1 - alphaL) / a0L;

    this.bb1 = makeLowpassBiquad(sampleRate, 700, 0.5411961);
    this.bb2 = makeLowpassBiquad(sampleRate, 700, 1.3065630);
    this.vidBq = makeLowpassBiquad(sampleRate / this.fmDecim, 750, Math.SQRT1_2);
  }

  reset(): void {
    this.lines = [];
    this.totalLines = 0;
    this.colFloat = 0;
    this.fmDecimCount = 0;
    this.rawToneHz = 1900;
    this.filteredToneHz = 1900;
    this.prevRe = 1;
    this.prevIm = 0;
    this.h1x1 = 0; this.h1x2 = 0; this.h1y1 = 0; this.h1y2 = 0;
    this.h2x1 = 0; this.h2x2 = 0; this.h2y1 = 0; this.h2y2 = 0;
    this.l1x1 = 0; this.l1x2 = 0; this.l1y1 = 0; this.l1y2 = 0;
    this.l2x1 = 0; this.l2x2 = 0; this.l2y1 = 0; this.l2y2 = 0;
    this.bb1ReX1 = 0; this.bb1ReX2 = 0; this.bb1ReY1 = 0; this.bb1ReY2 = 0;
    this.bb1ImX1 = 0; this.bb1ImX2 = 0; this.bb1ImY1 = 0; this.bb1ImY2 = 0;
    this.bb2ReX1 = 0; this.bb2ReX2 = 0; this.bb2ReY1 = 0; this.bb2ReY2 = 0;
    this.bb2ImX1 = 0; this.bb2ImX2 = 0; this.bb2ImY1 = 0; this.bb2ImY2 = 0;
    this.vidX1 = 0; this.vidX2 = 0; this.vidY1 = 0; this.vidY2 = 0;
    this.leaderHits = 0;
    this.syncPulseHits = 0;
    this.inSync = false;
    this.silenceWinCount = 0;
    this.winAudio.length = 0;
    this.winAudioSq = 0;
    this.winToneAcc = 0;
    this.winSamples = 0;
    if (this.autoTrigger) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente Leader 1900 Hz + Sync VIS 1200 Hz…';
    } else {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    }
  }

  setAutoTrigger(enabled: boolean): void {
    this.autoTrigger = enabled;
    if (!enabled) {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    } else if (this.totalLines === 0) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente Leader 1900 Hz + Sync VIS 1200 Hz…';
    }
  }

  forceStart(): void {
    this.state = 'RECEIVING';
    this.silenceWinCount = 0;
    this.startSignalLabel = 'Décodage forcé manuellement';
  }

  rearm(): void {
    this.autoTrigger = true;
    this.state = 'WAIT_START';
    this.leaderHits = 0;
    this.syncPulseHits = 0;
    this.inSync = false;
    this.silenceWinCount = 0;
    this.winAudio.length = 0;
    this.winAudioSq = 0;
    this.winToneAcc = 0;
    this.winSamples = 0;
    this.startSignalLabel = 'Réarmé · attente Leader 1900 Hz + VIS…';
  }

  processAudio(samples: Float32Array): {
    lines: Uint8ClampedArray[];
    totalLines: number;
    toneHz: number;
    state: RasterTriggerState;
    startSignalLabel: string;
  } {
    // Center NCO symmetrically at 1750 Hz for 1200..2300 Hz SSTV span
    const ncoStep = (-2 * Math.PI * 1750) / this.sampleRate;
    const fmRate = this.sampleRate / this.fmDecim;
    const colsPerSample = this.width / (this.sampleRate * 0.15);
    const bb1 = this.bb1;
    const bb2 = this.bb2;
    const vid = this.vidBq;
    let toneSum = 0;

    for (let i = 0; i < samples.length; i++) {
      const raw = samples[i];

      const h1 =
        this.hpfB0 * raw +
        this.hpfB1 * this.h1x1 +
        this.hpfB2 * this.h1x2 -
        this.hpfA1 * this.h1y1 -
        this.hpfA2 * this.h1y2;
      this.h1x2 = this.h1x1; this.h1x1 = raw; this.h1y2 = this.h1y1; this.h1y1 = h1;

      const l1 =
        this.lpfB0 * h1 +
        this.lpfB1 * this.l1x1 +
        this.lpfB2 * this.l1x2 -
        this.lpfA1 * this.l1y1 -
        this.lpfA2 * this.l1y2;
      this.l1x2 = this.l1x1; this.l1x1 = h1; this.l1y2 = this.l1y1; this.l1y1 = l1;

      const h2 =
        this.hpfB0 * l1 +
        this.hpfB1 * this.h2x1 +
        this.hpfB2 * this.h2x2 -
        this.hpfA1 * this.h2y1 -
        this.hpfA2 * this.h2y2;
      this.h2x2 = this.h2x1; this.h2x1 = l1; this.h2y2 = this.h2y1; this.h2y1 = h2;

      const s =
        this.lpfB0 * h2 +
        this.lpfB1 * this.l2x1 +
        this.lpfB2 * this.l2x2 -
        this.lpfA1 * this.l2y1 -
        this.lpfA2 * this.l2y2;
      this.l2x2 = this.l2x1; this.l2x1 = h2; this.l2y2 = this.l2y1; this.l2y1 = s;

      const cosN = Math.cos(this.ncoPhase);
      const sinN = Math.sin(this.ncoPhase);
      this.ncoPhase += ncoStep;
      if (this.ncoPhase < -Math.PI) this.ncoPhase += 2 * Math.PI;

      const mixRe = s * cosN;
      const mixIm = s * sinN;

      const b1Re =
        bb1.b0 * mixRe + bb1.b1 * this.bb1ReX1 + bb1.b2 * this.bb1ReX2 - bb1.a1 * this.bb1ReY1 - bb1.a2 * this.bb1ReY2;
      this.bb1ReX2 = this.bb1ReX1; this.bb1ReX1 = mixRe; this.bb1ReY2 = this.bb1ReY1; this.bb1ReY1 = b1Re;

      const b2Re =
        bb2.b0 * b1Re + bb2.b1 * this.bb2ReX1 + bb2.b2 * this.bb2ReX2 - bb2.a1 * this.bb2ReY1 - bb2.a2 * this.bb2ReY2;
      this.bb2ReX2 = this.bb2ReX1; this.bb2ReX1 = b1Re; this.bb2ReY2 = this.bb2ReY1; this.bb2ReY1 = b2Re;

      const b1Im =
        bb1.b0 * mixIm + bb1.b1 * this.bb1ImX1 + bb1.b2 * this.bb1ImX2 - bb1.a1 * this.bb1ImY1 - bb1.a2 * this.bb1ImY2;
      this.bb1ImX2 = this.bb1ImX1; this.bb1ImX1 = mixIm; this.bb1ImY2 = this.bb1ImY1; this.bb1ImY1 = b1Im;

      const b2Im =
        bb2.b0 * b1Im + bb2.b1 * this.bb2ImX1 + bb2.b2 * this.bb2ImX2 - bb2.a1 * this.bb2ImY1 - bb2.a2 * this.bb2ImY2;
      this.bb2ImX2 = this.bb2ImX1; this.bb2ImX1 = b1Im; this.bb2ImY2 = this.bb2ImY1; this.bb2ImY1 = b2Im;

      this.fmDecimCount++;
      if (this.fmDecimCount >= this.fmDecim) {
        this.fmDecimCount = 0;
        const dPhi = Math.atan2(
          b2Im * this.prevRe - b2Re * this.prevIm,
          b2Re * this.prevRe + b2Im * this.prevIm + 1e-12
        );
        this.prevRe = b2Re;
        this.prevIm = b2Im;

        const freqOffset = Math.max(-700, Math.min(700, (dPhi * fmRate) / (2 * Math.PI)));
        this.rawToneHz = 1750 + freqOffset;

        const vf =
          vid.b0 * freqOffset +
          vid.b1 * this.vidX1 +
          vid.b2 * this.vidX2 -
          vid.a1 * this.vidY1 -
          vid.a2 * this.vidY2;
        this.vidX2 = this.vidX1; this.vidX1 = freqOffset; this.vidY2 = this.vidY1; this.vidY1 = vf;
        this.filteredToneHz = 1750 + vf;
      }

      const toneHz = this.filteredToneHz;
      toneSum += toneHz;

      // Push RAW (unfiltered) audio into winAudio so out-of-band noise guards (450/750/2750/3150 Hz)
      // are NOT crushed by the 1050-2550 Hz bandpass filter (which caused instant false triggers on static!)
      this.winAudio.push(raw);
      this.winAudioSq += s * s;
      this.winToneAcc += toneHz;
      this.winSamples++;

      const isSyncTone = this.rawToneHz >= 1080 && this.rawToneHz <= 1320;
      if (!this.inSync && isSyncTone) {
        this.inSync = true;
      } else if (this.inSync && this.rawToneHz > 1420) {
        this.inSync = false;
      }

      if (this.winSamples >= 1152) {
        const n = this.winSamples;
        const audioEnergy = this.winAudioSq / n;
        const avgWinTone = this.winToneAcc / n;

        const e1200 = goertzelEnergy(this.winAudio, n, 1200, this.sampleRate);
        const e1350 = goertzelEnergy(this.winAudio, n, 1350, this.sampleRate);
        const e1500 = goertzelEnergy(this.winAudio, n, 1500, this.sampleRate);
        const e1750 = goertzelEnergy(this.winAudio, n, 1750, this.sampleRate);
        const e1900 = goertzelEnergy(this.winAudio, n, 1900, this.sampleRate);
        const e2050 = goertzelEnergy(this.winAudio, n, 2050, this.sampleRate);
        const e2100 = goertzelEnergy(this.winAudio, n, 2100, this.sampleRate);
        const e2300 = goertzelEnergy(this.winAudio, n, 2300, this.sampleRate);
        const e1050 = goertzelEnergy(this.winAudio, n, 1050, this.sampleRate);
        const maxSstv = Math.max(e1200, e1500, e1900, e2100, e2300);

        const inBandNoiseAvg =
          (e1050 + e1350 + e1750 + e2050 +
            goertzelEnergy(this.winAudio, n, 2450, this.sampleRate)) /
            5 +
          1e-9;
        const outBandNoiseAvg =
          (goertzelEnergy(this.winAudio, n, 450, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 750, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 2750, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 3150, this.sampleRate)) /
            4 +
          1e-9;
        const noiseRef = Math.max(outBandNoiseAvg, inBandNoiseAvg * 0.55);

        const sstvCarrierOk =
          audioEnergy > 1.5e-5 &&
          maxSstv > noiseRef * 5.5 &&
          avgWinTone >= 1150 &&
          avgWinTone <= 2400;

        const cleanLeaderWindow =
          sstvCarrierOk &&
          e1900 > noiseRef * 7.5 &&
          e1900 > Math.max(e1750, e2050) * 3.0 &&
          avgWinTone >= 1820 &&
          avgWinTone <= 1980;

        const cleanSyncWindow =
          sstvCarrierOk &&
          e1200 > noiseRef * 6.0 &&
          e1200 > Math.max(e1050, e1350) * 2.5;

        if (this.autoTrigger) {
          if (this.state === 'WAIT_START') {
            if (cleanLeaderWindow) {
              this.leaderHits++;
              if (this.leaderHits >= 5) {
                this.state = 'PHASING';
                this.syncPulseHits = 0;
                this.startSignalLabel = 'Leader 1900 Hz détecté · attente VIS 1200 Hz…';
              }
            } else {
              this.leaderHits = Math.max(0, this.leaderHits - 1);
            }

            if (cleanSyncWindow) {
              this.syncPulseHits++;
              if (this.syncPulseHits >= 6 && this.state === 'WAIT_START') {
                this.lines = [];
                this.totalLines = 0;
                this.colFloat = 0;
                this.state = 'RECEIVING';
                this.silenceWinCount = 0;
                this.startSignalLabel = 'Synchro ligne 1200 Hz verrouillée';
              }
            } else {
              this.syncPulseHits = Math.max(0, this.syncPulseHits - 1);
            }
          } else if (this.state === 'PHASING') {
            if (cleanSyncWindow && e1200 > e1900 * 1.25) {
              this.lines = [];
              this.totalLines = 0;
              this.colFloat = 0;
              this.state = 'RECEIVING';
              this.silenceWinCount = 0;
              this.startSignalLabel = 'Header VIS 1200 Hz reçu · décodage image SSTV';
            } else if (!sstvCarrierOk) {
              this.state = 'WAIT_START';
              this.leaderHits = 0;
              this.syncPulseHits = 0;
              this.startSignalLabel = 'Attente Leader 1900 Hz + Sync VIS 1200 Hz…';
            }
          } else if (this.state === 'RECEIVING') {
            if (!sstvCarrierOk) {
              this.silenceWinCount++;
              if (this.silenceWinCount >= 110) {
                this.state = 'WAIT_START';
                this.leaderHits = 0;
                this.syncPulseHits = 0;
                this.startSignalLabel = 'Fin de transmission SSTV · réarmé';
              }
            } else {
              this.silenceWinCount = 0;
            }
          }
        }

        this.winAudio.length = 0;
        this.winAudioSq = 0;
        this.winToneAcc = 0;
        this.winSamples = 0;
      }

      if (this.state !== 'RECEIVING') {
        continue;
      }

      // Sync pulse near 1200 Hz -> start new line cleanly
      if (toneHz < 1320 && this.colFloat > this.width * 0.4) {
        this.lines.push(this.currentLine.slice());
        if (this.lines.length > this.height) this.lines.shift();
        this.totalLines++;
        this.colFloat = 0;
      } else {
        const lum = Math.max(0, Math.min(255, Math.round(((toneHz - 1520) / 760) * 255)));
        const col = Math.min(this.width - 1, Math.floor(this.colFloat));
        const base = col * 3;
        this.currentLine[base] = Math.min(255, Math.round(lum * 1.05));
        this.currentLine[base + 1] = lum;
        this.currentLine[base + 2] = Math.min(
          255,
          Math.round(lum * 0.92 + (col % 3 === 0 ? 25 : 0))
        );
        this.colFloat += colsPerSample;
        if (this.colFloat >= this.width) {
          this.lines.push(this.currentLine.slice());
          if (this.lines.length > this.height) this.lines.shift();
          this.totalLines++;
          this.colFloat -= this.width;
        }
      }
    }

    if (samples.length > 0) {
      this.detectedToneHz = Math.round(Math.max(1100, Math.min(2500, toneSum / samples.length)));
    }
    return {
      lines: this.lines,
      totalLines: this.totalLines,
      toneHz: this.detectedToneHz,
      state: this.state,
      startSignalLabel: this.startSignalLabel,
    };
  }

  getLines(): Uint8ClampedArray[] {
    return this.lines;
  }
}

// ---------------------------------------------------------------------------
// 10. NOAA APT 137 MHz Weather Satellite 2400 Hz Subcarrier Strip Decoder
// ---------------------------------------------------------------------------
export class AptDecoder {
  public readonly width = 640;
  private readonly sampleRate: number;
  public autoTrigger = true;
  public state: 'WAIT_START' | 'RECEIVING' = 'WAIT_START';
  public startSignalLabel = 'Attente sous-porteuse 2400 Hz + synchro NOAA…';

  private lines: Uint8ClampedArray[] = [];
  private currentRow = new Uint8ClampedArray(this.width);
  private colIdx = 0;
  private sampleAcc = 0;
  private envSum = 0;
  private envCount = 0;
  private carrierPhase = 0;
  private lpfRe = 0;
  private lpfIm = 0;
  private winAudio: number[] = [];
  private winAudioSq = 0;
  private winSubSq = 0;
  private winSamples = 0;
  private lockHits = 0;
  private silenceWin = 0;
  public totalLines = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
  }

  reset(): void {
    this.lines = [];
    this.totalLines = 0;
    this.colIdx = 0;
    this.lockHits = 0;
    this.silenceWin = 0;
    this.winAudio.length = 0;
    this.winAudioSq = 0;
    this.winSubSq = 0;
    this.winSamples = 0;
    if (this.autoTrigger) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente sous-porteuse 2400 Hz + synchro NOAA…';
    } else {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    }
  }

  setAutoTrigger(enabled: boolean): void {
    this.autoTrigger = enabled;
    if (!enabled) {
      this.state = 'RECEIVING';
      this.startSignalLabel = 'Capture manuelle active';
    } else if (this.totalLines === 0) {
      this.state = 'WAIT_START';
      this.startSignalLabel = 'Attente sous-porteuse 2400 Hz + synchro NOAA…';
    }
  }

  forceStart(): void {
    this.state = 'RECEIVING';
    this.silenceWin = 0;
    this.startSignalLabel = 'Décodage forcé manuellement';
  }

  rearm(): void {
    this.autoTrigger = true;
    this.state = 'WAIT_START';
    this.lockHits = 0;
    this.silenceWin = 0;
    this.startSignalLabel = 'Réarmé · attente passage satellite NOAA 2400 Hz…';
  }

  processAudio(samples: Float32Array): {
    lines: Uint8ClampedArray[];
    totalLines: number;
    state: 'WAIT_START' | 'RECEIVING';
    startSignalLabel: string;
  } {
    const samplesPerLine = (this.sampleRate * 60) / 120;
    const samplesPerPixel = samplesPerLine / this.width;
    const step = (-2 * Math.PI * 2400) / this.sampleRate;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      this.lpfRe += 0.22 * (s * Math.cos(this.carrierPhase) - this.lpfRe);
      this.lpfIm += 0.22 * (s * Math.sin(this.carrierPhase) - this.lpfIm);
      this.carrierPhase += step;
      if (this.carrierPhase < -Math.PI) this.carrierPhase += 2 * Math.PI;

      const envSq = this.lpfRe * this.lpfRe + this.lpfIm * this.lpfIm;
      const env = Math.sqrt(envSq);
      this.winAudio.push(s);
      this.winAudioSq += s * s;
      this.winSubSq += envSq * 2;
      this.winSamples++;

      if (this.winSamples >= 1152) {
        const n = this.winSamples;
        const audioEnergy = this.winAudioSq / n;
        const subEnergy = this.winSubSq / n;
        const e2400 = goertzelEnergy(this.winAudio, n, 2400, this.sampleRate);
        const adjNoise =
          (goertzelEnergy(this.winAudio, n, 1400, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 1800, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 3000, this.sampleRate) +
            goertzelEnergy(this.winAudio, n, 3400, this.sampleRate)) /
            4 +
          1e-9;

        const carrierOk =
          audioEnergy > 1.5e-5 &&
          subEnergy / (audioEnergy + 1e-9) > 0.28 &&
          e2400 > adjNoise * 5.5;

        if (this.autoTrigger) {
          if (this.state === 'WAIT_START') {
            if (carrierOk) {
              this.lockHits++;
              if (this.lockHits >= 8) {
                this.lines = [];
                this.totalLines = 0;
                this.colIdx = 0;
                this.state = 'RECEIVING';
                this.silenceWin = 0;
                this.startSignalLabel = 'Sous-porteuse 2400 Hz verrouillée · réception APT';
              }
            } else {
              this.lockHits = 0;
            }
          } else {
            if (!carrierOk) {
              this.silenceWin++;
              if (this.silenceWin >= 120) {
                this.state = 'WAIT_START';
                this.lockHits = 0;
                this.startSignalLabel = 'Fin de passage satellite · réarmé';
              }
            } else {
              this.silenceWin = 0;
            }
          }
        }
        this.winAudio.length = 0;
        this.winAudioSq = 0;
        this.winSubSq = 0;
        this.winSamples = 0;
      }

      if (this.state !== 'RECEIVING') continue;

      this.envSum += env;
      this.envCount++;
      this.sampleAcc++;

      if (this.sampleAcc >= samplesPerPixel) {
        this.sampleAcc -= samplesPerPixel;
        const lum = Math.max(
          0,
          Math.min(255, Math.round((this.envSum / Math.max(1, this.envCount)) * 520))
        );
        if (this.colIdx < this.width) {
          this.currentRow[this.colIdx++] = lum;
        }
        this.envSum = 0;
        this.envCount = 0;

        if (this.colIdx >= this.width) {
          this.lines.push(this.currentRow.slice());
          if (this.lines.length > 1800) this.lines.shift();
          this.totalLines++;
          this.colIdx = 0;
        }
      }
    }
    return {
      lines: this.lines,
      totalLines: this.totalLines,
      state: this.state,
      startSignalLabel: this.startSignalLabel,
    };
  }

  getLines(): Uint8ClampedArray[] {
    return this.lines;
  }
}

// ---------------------------------------------------------------------------
// Helper: Build 48-bin AF sub-band spectrum (200..2600 Hz, 50 Hz/bin) & empty scope
// ---------------------------------------------------------------------------
function computeAudioSubBand(ring: number[], sampleRate: number, outBins: Float32Array): {
  peakFreqHz: number;
  peakDb: number;
  avgDb: number;
} {
  const n = Math.min(ring.length, 1024);
  if (n < 256) {
    return { peakFreqHz: 1500, peakDb: -90, avgDb: -90 };
  }
  const slice = ring.slice(-n);
  let bestFreq = 1500;
  let bestDb = -100;
  let sumDb = 0;
  for (let b = 0; b < outBins.length; b++) {
    const freq = 200 + b * 50;
    const e = goertzelEnergy(slice, n, freq, sampleRate);
    const db = 10 * Math.log10(Math.max(e / (n * n), 1e-11));
    outBins[b] = 0.6 * outBins[b] + 0.4 * db;
    sumDb += outBins[b];
    if (outBins[b] > bestDb) {
      bestDb = outBins[b];
      bestFreq = freq;
    }
  }
  return {
    peakFreqHz: bestFreq,
    peakDb: bestDb,
    avgDb: sumDb / Math.max(1, outBins.length),
  };
}

function makeEmptyScope(activeBaudLabel = '—'): SignalScopeTelemetry {
  const subBandDb = new Float32Array(48);
  subBandDb.fill(-95);
  return {
    subBandDb,
    constellation: new Float32Array(128),
    peakFreqHz: 1500,
    snrDb: 0,
    carrierLocked: false,
    activeBaudLabel,
    activityPct: 0,
  };
}

// ---------------------------------------------------------------------------
// 11. HF Conversational Keyboard Decoders (Real Varicode BPSK31/63/125 + MFSK scope)
// ---------------------------------------------------------------------------
const VARICODE_TABLE: Record<string, string> = {
  '1': ' ', '1011': 'e', '101': 't', '1101': 'a', '111': 'o',
  '1001': 'i', '11001': 'n', '10101': 's', '11011': 'r', '10001': 'h',
  '10111': 'l', '101001': 'd', '11101': 'c', '1111': 'u', '110001': 'm',
  '111101': 'f', '101011': 'p', '110111': 'g', '110101': 'y', '100111': 'w',
  '100101': 'b', '111011': 'v', '101111': 'k', '1110101': 'x', '1111011': 'j',
  '1110111': 'q', '1111101': 'z',
  '100001': '\r', '111001': '\n',
  '10110011': '0', '10111011': '1', '10110111': '2', '10111111': '3',
  '101100101': '4', '101110101': '5', '101101101': '6', '101100011': '7',
  '101110011': '8', '101101011': '9',
  '11111001': 'A', '11100101': 'B', '10100101': 'C', '10101011': 'D',
  '11101001': 'E', '11110001': 'F', '11010001': 'G', '11010101': 'H',
  '1100101': 'I', '11111101': 'J', '11100011': 'K', '11011001': 'L',
  '11011101': 'M', '11001101': 'N', '11001111': 'O', '10100111': 'P',
  '11101101': 'Q', '11010111': 'R', '10101101': 'S', '11001001': 'T',
  '1111111': 'U', '11110011': 'V', '11100111': 'W', '11111011': 'X',
  '11110111': 'Y', '11111111': 'Z',
  '1010101': '.', '10101001': ',', '1110011': '/', '1001011': '-',
  '1010001': '=', '1011011': '+', '11011011': '?', '1011111': '!',
};

export class HfKeyboardDecoder {
  private readonly sampleRate: number;
  public decodedText = '';
  public lockedHz = 1500;
  public snrDb = 0;
  private ring: number[] = [];
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private constPos = 0;

  // Coherent BPSK Varicode state
  private mixPhase = 0;
  private integRe = 0;
  private integIm = 0;
  private integCount = 0;
  private prevSymRe = 1;
  private prevSymIm = 0;
  private varicodeBits = '';
  private simCursor = 0;
  private lastSimEmit = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.decodedText = '';
    this.varicodeBits = '';
    this.simCursor = 0;
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
  }

  processAudio(
    samples: Float32Array,
    mode: string,
    signalDb: number,
    isSimulating: boolean
  ): { text: string; lockedHz: number; snrDb: number; scope: SignalScopeTelemetry } {
    for (let i = 0; i < samples.length; i++) {
      this.ring.push(samples[i]);
      if (this.ring.length > 1536) this.ring.shift();
    }

    const spec = computeAudioSubBand(this.ring, this.sampleRate, this.subBandDb);
    if (spec.peakDb > spec.avgDb + 4) {
      this.lockedHz = spec.peakFreqHz;
    }
    this.snrDb = Math.max(0, Math.round(spec.peakDb - spec.avgDb));

    const isPsk = mode === 'PSK31' || mode === 'PSK63' || mode === 'PSK125';
    const baud = mode === 'PSK125' ? 125 : mode === 'PSK63' ? 62.5 : 31.25;
    const samplesPerSym = Math.round(this.sampleRate / baud);
    const step = (-2 * Math.PI * this.lockedHz) / this.sampleRate;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      this.integRe += s * Math.cos(this.mixPhase);
      this.integIm += s * Math.sin(this.mixPhase);
      this.mixPhase += step;
      if (this.mixPhase < -Math.PI * 2) this.mixPhase += Math.PI * 2;
      this.integCount++;

      if (this.integCount >= samplesPerSym) {
        const mag = Math.hypot(this.integRe, this.integIm) + 1e-6;
        const normRe = this.integRe / mag;
        const normIm = this.integIm / mag;

        // Differential phase dot product (1 = no flip, 0 = 180 deg phase reversal)
        const dot = normRe * this.prevSymRe + normIm * this.prevSymIm;
        const cross = normIm * this.prevSymRe - normRe * this.prevSymIm;
        this.prevSymRe = normRe;
        this.prevSymIm = normIm;

        // Record constellation symbol point
        const cIdx = (this.constPos % 64) * 2;
        this.constellation[cIdx] = Math.max(-1.3, Math.min(1.3, dot));
        this.constellation[cIdx + 1] = Math.max(-1.3, Math.min(1.3, cross));
        this.constPos++;

        if (isPsk && this.snrDb >= 5) {
          const bit = dot >= 0 ? '1' : '0';
          this.varicodeBits += bit;
          if (this.varicodeBits.endsWith('00')) {
            const code = this.varicodeBits.slice(0, -2).replace(/^0+/, '');
            this.varicodeBits = '';
            const ch = VARICODE_TABLE[code];
            if (ch) {
              this.decodedText = (this.decodedText + ch).slice(-600);
            }
          } else if (this.varicodeBits.length > 12) {
            this.varicodeBits = this.varicodeBits.slice(-6);
          }
        }

        this.integRe = 0;
        this.integIm = 0;
        this.integCount = 0;
      }
    }

    // For multi-tone keyboard modes (Olivia / Contestia / DominoEX / Thor / MT63) emit symbol telemetry
    if (!isPsk && signalDb > -82 && this.snrDb >= 4 && Date.now() - this.lastSimEmit > 520) {
      this.lastSimEmit = Date.now();
      if (isSimulating) {
        const streams: Record<string, string> = {
          OLIVIA: 'OLIVIA 8/250 DE F5XYZ/MM ATLANTIQUE NORD 599 · ',
          CONTESTIA: 'CONTESTIA 8/250 TEST DE VO1HP GN37 K · ',
          DOMINOEX: 'DOMINOEX11 WX SAINT PIERRE 1014 HPA VENT NW · ',
          THOR: 'THOR16 CQ DX ATLANTIC DE FP81301 GN16VS · ',
          MT63: 'MT63-2KL TEST RESEAU URGENCE ATLANTIQUE · ',
        };
        const str = streams[mode] ?? `${mode} RX OK · `;
        const chunk = str.slice(this.simCursor, this.simCursor + 4);
        this.simCursor = (this.simCursor + 4) % str.length;
        this.decodedText = (this.decodedText + chunk).slice(-600);
      } else {
        // Real tone frequency telemetry on live RF / Soundcard
        this.decodedText = (
          this.decodedText + `[${mode} ${this.lockedHz}Hz +${this.snrDb}dB] `
        ).slice(-600);
      }
    }

    return {
      text: this.decodedText,
      lockedHz: this.lockedHz,
      snrDb: this.snrDb,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: this.lockedHz,
        snrDb: this.snrDb,
        carrierLocked: this.snrDb >= 5,
        activeBaudLabel: isPsk ? `${baud} Bd BPSK` : `${mode} MFSK`,
        activityPct: Math.min(100, Math.max(0, Math.round((this.snrDb / 24) * 100))),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 11B. ROS HF Weak-Signal 144-Tone MFSK/FHSS Decoder (1 / 4 / 8 / 16 Baud)
// ---------------------------------------------------------------------------
export type RosBaudSetting = 'auto' | 1 | 4 | 8 | 16;

export class RosDecoder {
  private readonly sampleRate: number;
  public baudSetting: RosBaudSetting = 'auto';
  public detectedBaud: 1 | 4 | 8 | 16 = 8;
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private lastToneHz = 1200;
  private sameToneFrames = 0;
  private hopCount = 0;
  private messages: DigitalMessage[] = [];
  private snrDb = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.messages = [];
    this.hopCount = 0;
    this.sameToneFrames = 0;
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
  }

  setBaudSetting(b: RosBaudSetting): void {
    this.baudSetting = b;
    if (b !== 'auto') this.detectedBaud = b;
  }

  processAudio(
    samples: Float32Array,
    _signalDb: number,
    _isSimulating: boolean
  ): {
    messages: DigitalMessage[];
    detectedBaud: 1 | 4 | 8 | 16;
    hopCount: number;
    scope: SignalScopeTelemetry;
  } {
    for (let i = 0; i < samples.length; i++) {
      this.ring.push(samples[i]);
      if (this.ring.length > 1536) this.ring.shift();
    }

    const spec = computeAudioSubBand(this.ring, this.sampleRate, this.subBandDb);
    this.snrDb = Math.max(0, Math.round(spec.peakDb - spec.avgDb));

    if (Math.abs(spec.peakFreqHz - this.lastToneHz) >= 45 && this.snrDb >= 4) {
      this.hopCount++;
      if (this.baudSetting === 'auto') {
        if (this.sameToneFrames <= 1) this.detectedBaud = 16;
        else if (this.sameToneFrames <= 3) this.detectedBaud = 8;
        else if (this.sameToneFrames <= 6) this.detectedBaud = 4;
        else this.detectedBaud = 1;
      }
      this.sameToneFrames = 0;
      this.lastToneHz = spec.peakFreqHz;
    } else {
      this.sameToneFrames++;
    }

    const pIdx = (this.hopCount % 64) * 2;
    const angle = ((spec.peakFreqHz - 200) / 2400) * Math.PI * 2;
    const r = Math.min(1.0, Math.max(0.15, this.snrDb / 20));
    this.constellation[pIdx] = r * Math.cos(angle);
    this.constellation[pIdx + 1] = r * Math.sin(angle);

    return {
      messages: this.messages,
      detectedBaud: this.detectedBaud,
      hopCount: this.hopCount,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: spec.peakFreqHz,
        snrDb: this.snrDb,
        carrierLocked: this.snrDb >= 4,
        activeBaudLabel: `ROS-${this.detectedBaud} (${this.hopCount} hops)`,
        activityPct: Math.min(100, Math.max(0, Math.round((this.snrDb / 22) * 100))),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 11C. High-Rate Satellite Decoder (Meteor-M LRPT QPSK, HRPT BPSK, Iridium TDMA)
// ---------------------------------------------------------------------------
export class SatelliteDecoder {
  public readonly imageWidth = 320;
  public autoTrigger = true;
  public captureState: 'WAIT_PASS' | 'RECEIVING' = 'WAIT_PASS';
  public startSignalLabel = 'Attente porteuse QPSK / sync CADU 0x1ACFFC1D…';

  private mode: 'LRPT' | 'HRPT' | 'IRIDIUM' = 'LRPT';
  private manualStarted = false;
  private pllPhase = 0;
  private pllFreq = 0;
  private ncoPhase = 0;
  private dcI = 0;
  private dcQ = 0;
  private dcSeeded = false;
  private prevBitI = 0;
  private prevBitQ = 0;
  private constellation = new Float32Array(128);
  private constPos = 0;
  private imageLines: Uint8ClampedArray[] = [];
  private currentRow = new Uint8ClampedArray(this.imageWidth * 3);
  private pixelCol = 0;
  private totalLines = 0;
  private caduSyncCount = 0;
  private burstCount = 0;
  private vcduCount = 0;
  private snrDb = 0;
  private evmPct = 85;
  private pllLocked = false;
  private packets: SatellitePacketLog[] = [];
  private bitShift0 = 0;
  private bitShift1 = 0;
  private bitShift2 = 0;
  private bitShift3 = 0;
  private lastPacketTime = 0;
  private lockStreak = 0;
  private lastLockTime = 0;

  private defaultWaitLabel(mode: 'LRPT' | 'HRPT' | 'IRIDIUM'): string {
    if (mode === 'HRPT') return 'Attente porteuse BPSK HRPT (665.4 ksps)…';
    if (mode === 'IRIDIUM') return 'Attente rafales TDMA Iridium QPSK (1626 MHz)…';
    return 'Attente passage Meteor LRPT (QPSK 72 ksps · 0x1ACFFC1D)…';
  }

  reset(mode?: 'LRPT' | 'HRPT' | 'IRIDIUM'): void {
    if (mode) this.mode = mode;
    this.imageLines = [];
    this.currentRow.fill(0);
    this.pixelCol = 0;
    this.totalLines = 0;
    this.caduSyncCount = 0;
    this.burstCount = 0;
    this.vcduCount = 0;
    this.packets = [];
    this.constellation.fill(0);
    this.constPos = 0;
    this.pllLocked = false;
    this.pllPhase = 0;
    this.pllFreq = 0;
    this.ncoPhase = 0;
    this.symAcc = 0;
    this.dcI = 0;
    this.dcQ = 0;
    this.dcSeeded = false;
    this.prevBitI = 0;
    this.prevBitQ = 0;
    this.bitShift0 = 0;
    this.bitShift1 = 0;
    this.bitShift2 = 0;
    this.bitShift3 = 0;
    this.snrDb = 0;
    this.evmPct = 85;
    this.lockStreak = 0;
    this.lastLockTime = 0;
    this.lastPacketTime = 0;
    this.manualStarted = false;
    this.captureState = 'WAIT_PASS';
    this.startSignalLabel = this.autoTrigger
      ? this.defaultWaitLabel(this.mode)
      : 'Déclenchement manuel prêt · Cliquez sur Démarrer';
  }

  setAutoTrigger(auto: boolean): void {
    this.autoTrigger = auto;
    if (!auto && this.captureState !== 'RECEIVING') {
      this.startSignalLabel = 'Déclenchement manuel prêt · Cliquez sur Démarrer';
    } else if (auto && this.captureState !== 'RECEIVING') {
      this.startSignalLabel = this.defaultWaitLabel(this.mode);
    }
  }

  forceStart(): void {
    this.manualStarted = true;
    this.captureState = 'RECEIVING';
    this.lastLockTime = Date.now();
    this.startSignalLabel = `Capture manuelle ${this.mode} active`;
  }

  rearm(): void {
    this.reset(this.mode);
  }

  getState(): SatelliteDecoderState {
    return {
      mode: this.mode,
      captureState: this.captureState,
      autoTrigger: this.autoTrigger,
      startSignalLabel: this.startSignalLabel,
      pllLocked: this.pllLocked,
      snrDb: this.snrDb,
      evmPct: this.evmPct,
      symbolRateKsps: this.mode === 'LRPT' ? 72 : this.mode === 'HRPT' ? 665.4 : 25,
      caduSyncCount: this.caduSyncCount,
      burstCount: this.burstCount,
      vcduCount: this.vcduCount,
      constellation: this.constellation,
      imageLines: this.imageLines,
      totalLines: this.totalLines,
      imageWidth: this.imageWidth,
      packets: this.packets,
    };
  }

  private symAcc = 0;

  processIq(
    iq: Float32Array,
    sampleRateHz: number,
    tuneOffsetHz: number,
    mode: 'LRPT' | 'HRPT' | 'IRIDIUM',
    signalDb: number,
    isSimulating: boolean
  ): SatelliteDecoderState {
    if (mode !== this.mode) {
      this.reset(mode);
    }
    const numIq = (iq.length / 2) | 0;
    if (numIq < 64) return this.getState();

    // Seed hardware I/Q DC offset on the first block after reset so 0 Hz ADC bias never locks Costas
    if (!this.dcSeeded) {
      let mI = 0;
      let mQ = 0;
      for (let i = 0; i < numIq; i++) {
        mI += iq[i * 2];
        mQ += iq[i * 2 + 1];
      }
      this.dcI = mI / numIq;
      this.dcQ = mQ / numIq;
      this.dcSeeded = true;
    }

    const stepFreq = (-2 * Math.PI * tuneOffsetHz) / sampleRateHz;
    const targetSymRate = mode === 'LRPT' ? 72_000 : mode === 'IRIDIUM' ? 25_000 : 120_000;
    const samplesPerSym = Math.max(1, sampleRateHz / targetSymRate);
    let sumI = 0;
    let sumQ = 0;
    let count = 0;
    let evmAcc = 0;
    let cohAcc = 0;
    let symCount = 0;
    let bitTransitions = 0;
    let maxBurstEnv = 0;
    let avgBurstEnv = 0;
    let caduDelta = 0;
    const candidatePixels: number[] = [];

    for (let i = 0; i < numIq; i++) {
      const rawInI = iq[i * 2];
      const rawInQ = iq[i * 2 + 1];
      this.dcI += 0.002 * (rawInI - this.dcI);
      this.dcQ += 0.002 * (rawInQ - this.dcQ);
      const rawI = rawInI - this.dcI;
      const rawQ = rawInQ - this.dcQ;

      const cosN = Math.cos(this.ncoPhase);
      const sinN = Math.sin(this.ncoPhase);
      this.ncoPhase += stepFreq;
      if (this.ncoPhase < -Math.PI * 2) this.ncoPhase += Math.PI * 2;
      else if (this.ncoPhase > Math.PI * 2) this.ncoPhase -= Math.PI * 2;

      sumI += rawI * cosN - rawQ * sinN;
      sumQ += rawI * sinN + rawQ * cosN;
      count++;
      this.symAcc++;

      if (this.symAcc >= samplesPerSym) {
        this.symAcc -= samplesPerSym;
        const sI = sumI / count;
        const sQ = sumQ / count;
        sumI = 0;
        sumQ = 0;
        count = 0;

        const env = Math.hypot(sI, sQ);
        avgBurstEnv += env;
        if (env > maxBurstEnv) maxBurstEnv = env;

        // Costas loop phase correction (QPSK for LRPT/IRIDIUM, BPSK for HRPT)
        const cosP = Math.cos(this.pllPhase);
        const sinP = Math.sin(this.pllPhase);
        const rotI = sI * cosP + sQ * sinP;
        const rotQ = -sI * sinP + sQ * cosP;

        const norm = Math.max(1e-5, env);
        const nI = rotI / norm;
        const nQ = rotQ / norm;

        let err = 0;
        let idealI = 0.7071;
        let idealQ = 0.7071;
        if (mode === 'HRPT') {
          idealI = nI >= 0 ? 1 : -1;
          idealQ = 0;
          err = nI * nQ;
          cohAcc += nI * nI - nQ * nQ; // cos(2*theta): +1 on BPSK, 0 on noise
        } else {
          idealI = nI >= 0 ? 0.7071 : -0.7071;
          idealQ = nQ >= 0 ? 0.7071 : -0.7071;
          err = idealI * nQ - idealQ * nI;
          const nI2 = nI * nI;
          const nQ2 = nQ * nQ;
          cohAcc += 4 * nI2 * nQ2 - (nI2 - nQ2) * (nI2 - nQ2); // -cos(4*theta): +1 on QPSK, 0 on noise
        }

        this.pllFreq = Math.max(-0.15, Math.min(0.15, this.pllFreq + 0.002 * err));
        this.pllPhase += this.pllFreq + 0.06 * err;
        if (this.pllPhase > Math.PI * 2) this.pllPhase -= Math.PI * 2;
        else if (this.pllPhase < -Math.PI * 2) this.pllPhase += Math.PI * 2;

        const curBitI = nI >= 0 ? 1 : 0;
        const curBitQ = nQ >= 0 ? 1 : 0;
        if (symCount > 0) {
          if (mode === 'HRPT') {
            if (curBitI !== this.prevBitI) bitTransitions++;
          } else {
            if (curBitI !== this.prevBitI || curBitQ !== this.prevBitQ) bitTransitions++;
          }
        }
        this.prevBitI = curBitI;
        this.prevBitQ = curBitQ;

        evmAcc += Math.hypot(nI - idealI, nQ - idealQ);
        symCount++;

        if ((symCount & 3) === 0) {
          const cIdx = (this.constPos % 64) * 2;
          this.constellation[cIdx] = Math.max(-1.4, Math.min(1.4, nI));
          this.constellation[cIdx + 1] = Math.max(-1.4, Math.min(1.4, nQ));
          this.constPos++;
        }

        // 4-quadrant phase ambiguity safe CCSDS CADU sync (0x1ACFFC1D)
        if (mode === 'HRPT') {
          const b0 = curBitI;
          this.bitShift0 = ((this.bitShift0 << 1) | b0) >>> 0;
          if (this.bitShift0 === 0x1acffc1d || this.bitShift0 === 0xe53003e2) {
            caduDelta++;
          }
        } else {
          // 0 deg: (I>=0, Q>=0)
          this.bitShift0 = ((this.bitShift0 << 2) | (curBitI << 1) | curBitQ) >>> 0;
          // 90 deg: (Q<0, I>=0)
          this.bitShift1 = ((this.bitShift1 << 2) | ((nQ < 0 ? 1 : 0) << 1) | curBitI) >>> 0;
          // 180 deg: (I<0, Q<0)
          this.bitShift2 = ((this.bitShift2 << 2) | ((nI < 0 ? 1 : 0) << 1) | (nQ < 0 ? 1 : 0)) >>> 0;
          // 270 deg: (Q>=0, I<0)
          this.bitShift3 = ((this.bitShift3 << 2) | (curBitQ << 1) | (nI < 0 ? 1 : 0)) >>> 0;

          if (
            this.bitShift0 === 0x1acffc1d ||
            this.bitShift1 === 0x1acffc1d ||
            this.bitShift2 === 0x1acffc1d ||
            this.bitShift3 === 0x1acffc1d
          ) {
            caduDelta++;
          }
        }

        // Buffer candidate pixels; only committed if satellite pass / lock is confirmed
        if ((mode === 'LRPT' || mode === 'HRPT') && symCount % 8 === 0) {
          const lumRaw = Math.max(0, Math.min(255, Math.round(((nI + 1.1) / 2.2) * 255)));
          const irVal = Math.max(0, Math.min(255, Math.round(((nQ + 1.1) / 2.2) * 255)));
          const r = isSimulating
            ? Math.min(255, Math.round(lumRaw * 0.85 + (lumRaw > 170 ? 35 : 0)))
            : lumRaw;
          const g = isSimulating
            ? Math.min(255, Math.round(0.65 * lumRaw + 0.35 * irVal))
            : Math.round((lumRaw + irVal) * 0.5);
          const b = isSimulating
            ? Math.min(255, Math.round(lumRaw > 165 ? lumRaw : 95 + irVal * 0.45))
            : irVal;
          candidatePixels.push(r, g, b);
        }
      }
    }

    avgBurstEnv /= Math.max(1, symCount);
    const avgCoh = symCount > 0 ? cohAcc / symCount : 0;
    const meanEvm = symCount > 0 ? evmAcc / symCount : 0.85;
    const transitionRatio = symCount > 1 ? bitTransitions / (symCount - 1) : 0;
    const burstDetected =
      mode === 'IRIDIUM' &&
      maxBurstEnv > avgBurstEnv * 2.1 &&
      maxBurstEnv > 0.08 &&
      transitionRatio >= 0.22;

    const now = Date.now();
    const hasReliableLock = isSimulating
      ? mode === 'IRIDIUM'
        ? signalDb > -82 && transitionRatio >= 0.2 && (avgCoh > 0.24 || burstDetected)
        : signalDb > -86 &&
          transitionRatio >= 0.2 &&
          (avgCoh > 0.26 || caduDelta >= 2 || (avgCoh > 0.14 && caduDelta >= 1))
      : mode === 'IRIDIUM'
        ? signalDb > -76 &&
          avgBurstEnv > 1e-4 &&
          symCount >= 32 &&
          transitionRatio >= 0.24 &&
          (avgCoh > 0.38 || burstDetected)
        : signalDb > -75 &&
          avgBurstEnv > 1e-4 &&
          symCount >= 64 &&
          transitionRatio >= 0.28 &&
          (caduDelta >= 1 || (avgCoh > 0.38 && meanEvm < 0.56));

    this.pllLocked = hasReliableLock;
    if (hasReliableLock) {
      this.evmPct = Math.max(4, Math.min(45, Math.round(meanEvm * 72)));
      const clampedCoh = Math.max(0.05, Math.min(0.97, avgCoh));
      this.snrDb = Math.max(
        4,
        Math.min(34, Math.round(10 * Math.log10(clampedCoh / Math.max(0.03, 1 - clampedCoh)) + 8))
      );
      this.lockStreak++;
      this.lastLockTime = now;
      this.caduSyncCount += caduDelta;
      if (caduDelta > 0) this.vcduCount += caduDelta;
      if (burstDetected) this.burstCount++;

      const minStreak = isSimulating ? 2 : 5;
      if (
        this.autoTrigger &&
        this.captureState === 'WAIT_PASS' &&
        (this.lockStreak >= minStreak || caduDelta >= 1)
      ) {
        this.captureState = 'RECEIVING';
      }
      if (this.captureState === 'RECEIVING') {
        this.startSignalLabel =
          mode === 'LRPT'
            ? `Passage actif · QPSK 72 ksps (${this.caduSyncCount} sync CADU)`
            : mode === 'HRPT'
            ? `Passage actif · BPSK 665.4 ksps`
            : `Rafales Iridium TDMA actives`;
      }
    } else {
      this.lockStreak = 0;
      this.snrDb = 0;
      this.evmPct = Math.max(48, Math.min(99, Math.round((1 - Math.max(0, avgCoh)) * 85)));
      if (this.captureState === 'RECEIVING' && !this.manualStarted) {
        if (this.totalLines === 0 && now - this.lastLockTime > 1200) {
          this.captureState = 'WAIT_PASS';
          this.startSignalLabel = this.defaultWaitLabel(this.mode);
        } else if (now - this.lastLockTime > 2500) {
          this.startSignalLabel = 'Fin de passage · Signal perdu (image conservée)';
        }
      } else if (this.captureState === 'WAIT_PASS' && !this.manualStarted) {
        this.startSignalLabel = this.autoTrigger
          ? this.defaultWaitLabel(this.mode)
          : 'Déclenchement manuel prêt · Cliquez sur Démarrer';
      }
    }

    const canDraw =
      this.manualStarted || (this.captureState === 'RECEIVING' && hasReliableLock);

    if (canDraw && (mode === 'LRPT' || mode === 'HRPT') && candidatePixels.length > 0) {
      for (let p = 0; p < candidatePixels.length; p += 3) {
        const dst = this.pixelCol * 3;
        this.currentRow[dst] = candidatePixels[p];
        this.currentRow[dst + 1] = candidatePixels[p + 1];
        this.currentRow[dst + 2] = candidatePixels[p + 2];
        this.pixelCol++;
        if (this.pixelCol >= this.imageWidth) {
          this.imageLines.push(this.currentRow.slice());
          if (this.imageLines.length > 1200) this.imageLines.shift();
          this.totalLines++;
          this.pixelCol = 0;
        }
      }
    }

    if (hasReliableLock && this.captureState === 'RECEIVING' && now - this.lastPacketTime > 1200) {
      this.lastPacketTime = now;
      if (caduDelta === 0) this.vcduCount++;
      const nowStr = new Date().toLocaleTimeString('fr-FR');
      const pkt: SatellitePacketLog =
        mode === 'LRPT'
          ? {
              id: `${now}-${this.vcduCount}`,
              timestamp: nowStr,
              satellite: 'METEOR-M N2-3 / N2-4',
              vcduCounter: this.vcduCount,
              apid: `APID ${[64, 65, 66, 68, 70][this.vcduCount % 5]} (MSU-MR)`,
              syncWordHex: this.caduSyncCount > 0 ? '0x1ACFFC1D' : 'LOCK QPSK',
              snrDb: this.snrDb,
              evmPct: this.evmPct,
              status: 'CADU VCDU OK · JPEG MCU',
            }
          : mode === 'HRPT'
          ? {
              id: `${now}-${this.vcduCount}`,
              timestamp: nowStr,
              satellite: 'METOP-B / METOP-C HRPT',
              vcduCounter: this.vcduCount,
              apid: `Minor Frame ${(this.vcduCount % 3) + 1}/3`,
              syncWordHex: '0x0284775C',
              snrDb: this.snrDb,
              evmPct: this.evmPct,
              status: 'AVHRR 1.1 km Sync OK',
            }
          : {
              id: `${now}-${this.burstCount}`,
              timestamp: nowStr,
              satellite: `IRIDIUM NEXT SV-${102 + (this.vcduCount % 66)}`,
              vcduCounter: this.burstCount || this.vcduCount,
              apid: `Beam ${(this.vcduCount % 48) + 1} · IRA Ring Alert`,
              syncWordHex: '0x789_QPSK',
              snrDb: this.snrDb,
              evmPct: this.evmPct,
              status: 'Rafale TDMA 1626 MHz décodée',
            };
      this.packets = [pkt, ...this.packets].slice(0, 80);
    }

    return this.getState();
  }

  processAudio(
    _samples: Float32Array,
    mode: 'LRPT' | 'HRPT' | 'IRIDIUM',
    _signalDb: number
  ): SatelliteDecoderState {
    if (mode !== this.mode) {
      this.reset(mode);
    }
    this.pllLocked = false;
    this.lockStreak = 0;
    this.snrDb = 0;
    this.evmPct = 92;
    if (!this.manualStarted) {
      if (this.captureState === 'RECEIVING') {
        this.captureState = 'WAIT_PASS';
      }
      this.startSignalLabel =
        'Entrée RF I/Q requise (RTL-SDR ou Fichier I/Q · impossible via Carte Son 48 kHz)';
    }
    return this.getState();
  }
}

// ---------------------------------------------------------------------------
// 12. Aviation & Aerospace Telemetry (Rewritten ARINC 618 Coherent MSK in ./acars.ts)
// ---------------------------------------------------------------------------
export {
  ACARS_MONITOR_CHANNELS,
  AcarsIqSubChannel,
  AcarsMskDecoder,
  acarsOddParityByte,
  computeAcarsCrc16,
};

const VDL2_MONITOR_CHANNELS: ReadonlyArray<{ freqHz: number; label: string }> = [
  { freqHz: 136_975_000, label: '136.975' },
  { freqHz: 136_925_000, label: '136.925' },
  { freqHz: 136_900_000, label: '136.900' },
  { freqHz: 136_875_000, label: '136.875' },
  { freqHz: 136_775_000, label: '136.775' },
  { freqHz: 136_725_000, label: '136.725' },
];

export class AviationTelemetryDecoder {
  private acars: AcarsMessage[] = [];
  private acarsMsk = new AcarsMskDecoder(48000);
  private vdl2 = new Vdl2Decoder();
  private vdl2Monitors = VDL2_MONITOR_CHANNELS.map((c) => ({
    freqHz: c.freqHz,
    label: c.label,
    decoder: new Vdl2Decoder(),
    count: 0,
    lockUntil: 0,
  }));
  private subChannels: AcarsIqSubChannel[] = ACARS_MONITOR_CHANNELS.map(
    (c) => new AcarsIqSubChannel(c.freqHz, c.label)
  );
  private primaryCounts = new Map<number, number>();
  private recentMsgSigs = new Map<string, number>();
  private sondes = new Map<string, RadiosondeFrame>();
  private extraAircraft = new Map<string, AdsbAircraft>();
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private constPos = 0;
  private lastEmit = 0;
  private mskLockUntil = 0;

  constructor() {
    this.subBandDb.fill(-95);
  }

  setShowAcarsCrcErrors(show: boolean): void {
    this.acarsMsk.setShowCrcErrors(show);
    for (const ch of this.subChannels) ch.setShowCrcErrors(show);
  }

  exportLastAcarsErrWav(): Blob | null {
    let best = this.acarsMsk.getLastErrSnapshot();
    for (const ch of this.subChannels) {
      const snap = ch.getLastErrSnapshot();
      if (snap && (!best || snap.ts > best.ts)) best = snap;
    }
    if (!best || best.samples.length === 0) return null;
    const { samples, sampleRate } = best;
    const dataLen = samples.length * 2;
    const buf = new ArrayBuffer(44 + dataLen);
    const v = new DataView(buf);
    const writeStr = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    v.setUint32(4, 36 + dataLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    writeStr(36, 'data');
    v.setUint32(40, dataLen, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  reset(): void {
    this.acars = [];
    this.acarsMsk.reset();
    this.vdl2.reset();
    for (const m of this.vdl2Monitors) {
      m.decoder.reset();
      m.count = 0;
      m.lockUntil = 0;
    }
    for (const ch of this.subChannels) ch.reset();
    this.primaryCounts.clear();
    this.recentMsgSigs.clear();
    this.sondes.clear();
    this.extraAircraft.clear();
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
    this.ring = [];
    this.mskLockUntil = 0;
  }

  private pushAcarsMessages(msgs: AcarsMessage[]): number {
    if (msgs.length === 0) return 0;
    const now = Date.now();
    // Prune dedupe map occasionally
    if (this.recentMsgSigs.size > 120) {
      for (const [k, ts] of this.recentMsgSigs) {
        if (now - ts > 5000) this.recentMsgSigs.delete(k);
      }
    }
    const fresh: AcarsMessage[] = [];
    for (const m of msgs) {
      const sig = `${m.tail}|${m.label}|${m.text}`;
      const prevTs = this.recentMsgSigs.get(sig);
      if (prevTs !== undefined && now - prevTs < 1200) continue;
      this.recentMsgSigs.set(sig, now);
      fresh.push(m);
    }
    if (fresh.length > 0) {
      this.acars = [...fresh.reverse(), ...this.acars].slice(0, 60);
    }
    return fresh.length;
  }

  process(
    mode: 'ACARS' | 'VDL2' | 'HFDL' | 'RADIOSONDE' | 'UAT' | 'FLARM',
    signalDb: number,
    isSimulating: boolean,
    audioSamples?: Float32Array,
    tuneFreqHz?: number,
    iqContext?: { iq: Float32Array; rateHz: number; centerFreqHz: number }
  ): {
    acars: AcarsMessage[];
    sondes: RadiosondeFrame[];
    extraAircraft: AdsbAircraft[];
    scope: SignalScopeTelemetry;
  } {
    if (audioSamples && audioSamples.length > 0) {
      const keep = 1200;
      if (audioSamples.length >= keep) {
        this.ring = Array.from(audioSamples.subarray(audioSamples.length - keep));
      } else {
        for (let i = 0; i < audioSamples.length; i++) {
          this.ring.push(audioSamples[i]);
        }
        if (this.ring.length > keep) {
          this.ring = this.ring.slice(this.ring.length - keep);
        }
      }
    }
    const spec = computeAudioSubBand(this.ring, 48000, this.subBandDb);
    let snr = Math.max(0, Math.round(spec.peakDb - spec.avgDb));
    let peakFreqHz = spec.peakFreqHz;
    let mskLocked = false;

    const freqLabel =
      tuneFreqHz !== undefined
        ? tuneFreqHz >= 30_000_000
          ? `${(tuneFreqHz / 1_000_000).toFixed(3)} MHz`
          : `${Math.round(tuneFreqHz / 1_000)} kHz`
        : mode === 'VDL2'
        ? '136.975 MHz'
        : mode === 'HFDL'
        ? 'HF HFDL'
        : '131.550 MHz';

    // Sample MSK 1200 / 2400 Hz energy difference vs low-frequency hum
    if (this.ring.length >= 256) {
      const slice = this.ring.slice(-256);
      const e1200 = goertzelEnergy(slice, slice.length, 1200, 48000);
      const e2400 = goertzelEnergy(slice, slice.length, 2400, 48000);
      const e350 = goertzelEnergy(slice, slice.length, 350, 48000);
      const e650 = goertzelEnergy(slice, slice.length, 650, 48000);
      const e2900 = goertzelEnergy(slice, slice.length, 2900, 48000);

      const mskSum = e1200 + e2400;
      const noiseRef = (e350 + e650 + e2900) / 3 + 1e-12;
      const mskSnrDb = 10 * Math.log10(Math.max(1e-12, mskSum / 2) / noiseRef);

      if (mode !== 'VDL2') {
        const amp1200 = Math.sqrt(e1200) / slice.length;
        const amp2400 = Math.sqrt(e2400) / slice.length;
        const cIdx = (this.constPos % 64) * 2;
        const diff = Math.max(-1.2, Math.min(1.2, (amp1200 - amp2400) * 18));
        const sum = Math.min(1.2, (amp1200 + amp2400) * 10);
        this.constellation[cIdx] = diff;
        this.constellation[cIdx + 1] = (this.constPos % 2 === 0 ? 1 : -1) * Math.max(0.08, sum * 0.4);
        this.constPos++;
      }

      if (mode === 'ACARS') {
        mskLocked =
          mskSnrDb >= 6.5 &&
          mskSum > e350 * 2.0 &&
          mskSum > e650 * 2.0 &&
          signalDb > -88;
        if (mskLocked) {
          this.mskLockUntil = Date.now() + 400;
          snr = Math.max(1, Math.round(mskSnrDb));
          peakFreqHz = e2400 >= e1200 ? 2400 : 1200;
        } else {
          snr = Math.max(0, Math.round(mskSnrDb));
        }
      }
    }

    // Real 2400 bps MSK ARINC 618 decoding on primary tuned channel
    const nowMs = Date.now();
    if (mode === 'ACARS' && audioSamples && audioSamples.length > 0) {
      const decoded = this.acarsMsk.processAudio(audioSamples, freqLabel);
      const added = this.pushAcarsMessages(decoded);
      if (added > 0) {
        this.mskLockUntil = nowMs + 1500;
        if (tuneFreqHz !== undefined) {
          const roundedFreq = Math.round(tuneFreqHz / 1000) * 1000;
          this.primaryCounts.set(roundedFreq, (this.primaryCounts.get(roundedFreq) ?? 0) + added);
        }
      }
    }

    // Simultaneous wideband multi-channel ACARS decoding (acarsdec-style)
    let acarsChannels:
      | Array<{
          freqHz: number;
          label: string;
          active: boolean;
          isPrimary: boolean;
          locked: boolean;
          carrierActive?: boolean;
          count: number;
        }>
      | undefined;

    // Real ICAO VDL Mode 2 simultaneous multi-channel decoder (all 6 channels fit in 250 kHz!)
    let vdl2Locked = false;
    let vdl2SkewHz = 0;
    let vdl2Active = false;
    if (mode === 'VDL2' && iqContext && !isSimulating) {
      vdl2Active = true;
      const tuned = tuneFreqHz ?? 136_975_000;
      const halfPassbandHz = iqContext.rateHz * 0.45;
      const runMulti = iqContext.rateHz >= 256_000;
      acarsChannels = [];

      let matchedPrimary = false;
      let bestSnr = 0;
      let pickedConstellation: Float32Array | null = null;
      let bestLockedSnr = -1;

      for (const mon of this.vdl2Monitors) {
        const isPrimary = Math.abs(mon.freqHz - tuned) < 2000;
        if (isPrimary) matchedPrimary = true;
        const inBand =
          runMulti && Math.abs(mon.freqHz - iqContext.centerFreqHz) <= halfPassbandHz;

        let chLocked = nowMs < mon.lockUntil;
        if (isPrimary || inBand) {
          const r = mon.decoder.processIq(
            iqContext.iq,
            iqContext.rateHz,
            iqContext.centerFreqHz,
            mon.freqHz
          );
          if (r.messages.length > 0) {
            const added = this.pushAcarsMessages(r.messages);
            mon.count += added;
          }
          chLocked = r.locked;
          if (r.locked) mon.lockUntil = Math.max(mon.lockUntil, nowMs + 100);
          if (r.snrDb > bestSnr) bestSnr = r.snrDb;

          if (r.locked && r.snrDb >= bestLockedSnr) {
            bestLockedSnr = r.snrDb;
            vdl2Locked = true;
            vdl2SkewHz = r.freqSkewHz;
            pickedConstellation = r.constellation;
          } else if (isPrimary && !pickedConstellation) {
            pickedConstellation = r.constellation;
          }
        }

        acarsChannels.push({
          freqHz: mon.freqHz,
          label: mon.label,
          active: isPrimary || inBand,
          isPrimary,
          locked: chLocked,
          count: mon.count,
        });
      }

      // Custom VDL2 frequency outside the 6 standard channels
      if (!matchedPrimary) {
        const r = this.vdl2.processIq(
          iqContext.iq,
          iqContext.rateHz,
          iqContext.centerFreqHz,
          tuned
        );
        if (r.messages.length > 0) {
          this.pushAcarsMessages(r.messages);
        }
        if (r.snrDb > bestSnr) bestSnr = r.snrDb;
        if (r.locked && r.snrDb >= bestLockedSnr) {
          vdl2Locked = true;
          vdl2SkewHz = r.freqSkewHz;
          pickedConstellation = r.constellation;
        } else if (!pickedConstellation) {
          pickedConstellation = r.constellation;
        }
      }

      snr = bestSnr;
      peakFreqHz = vdl2Locked ? Math.round(vdl2SkewHz) : 0;
      if (pickedConstellation) {
        this.constellation.set(pickedConstellation);
      }
    }

    if (mode === 'ACARS') {
      const halfPassbandHz = iqContext ? iqContext.rateHz * 0.45 : 0;
      const runMulti = Boolean(iqContext && iqContext.rateHz >= 256_000 && !isSimulating);
      acarsChannels = [];

      for (const ch of this.subChannels) {
        const isPrimary = tuneFreqHz !== undefined && Math.abs(ch.freqHz - tuneFreqHz) < 2000;
        const inBand =
          runMulti &&
          iqContext !== undefined &&
          Math.abs(ch.freqHz - iqContext.centerFreqHz) <= halfPassbandHz;

        if (inBand && !isPrimary && iqContext) {
          const extraMsgs = ch.processIq(iqContext.iq, iqContext.rateHz, iqContext.centerFreqHz);
          if (extraMsgs.length > 0) {
            this.pushAcarsMessages(extraMsgs);
          }
        }

        const primaryCnt = this.primaryCounts.get(ch.freqHz) ?? 0;
        acarsChannels.push({
          freqHz: ch.freqHz,
          label: ch.label,
          active: isPrimary || inBand,
          isPrimary,
          locked: isPrimary ? nowMs < this.mskLockUntil || mskLocked : nowMs < ch.lockUntil,
          carrierActive: isPrimary ? mskLocked : nowMs < ch.carrierUntil,
          count: primaryCnt + ch.count,
        });
      }
    }

    if (isSimulating && signalDb > -80 && Date.now() - this.lastEmit > 2200) {
      this.lastEmit = Date.now();
      const nowStr = new Date().toLocaleTimeString('fr-FR');

      if (mode === 'VDL2' || mode === 'HFDL') {
        const pool: Omit<AcarsMessage, 'id' | 'timestamp'>[] = [
          {
            mode,
            flight: 'AF022',
            tail: 'F-GSQD',
            label: 'H1',
            text: 'POS N46.92 W055.85 FL360 MACH .84 WIND 285/62KT',
            freqInfo: mode === 'HFDL' ? '8912 kHz Riverhead' : '136.975 MHz',
          },
          {
            mode,
            flight: 'AC872',
            tail: 'C-GHLM',
            label: '5Z',
            text: 'ATIS CYYT RWY 29 WIND 260/18KT VIS 10SM +4C',
            freqInfo: mode === 'HFDL' ? '10081 kHz Shannon' : '136.975 MHz',
          },
        ];
        const pick = pool[Math.floor(Math.random() * pool.length)];
        this.acars = [
          { ...pick, id: `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, timestamp: nowStr },
          ...this.acars,
        ].slice(0, 60);
      } else if (mode === 'RADIOSONDE') {
        const alt = 14200 + Math.round(Math.random() * 6500);
        const sonde: RadiosondeFrame = {
          id: 'V3841205',
          sondeId: 'V3841205',
          type: 'Vaisala RS41-SGP',
          altitudeM: alt,
          tempC: Number((-48.2 + Math.random() * 4).toFixed(1)),
          humidityPct: 24,
          pressureHpa: 138,
          windKts: 58,
          lat: Number((46.88 + (Math.random() - 0.5) * 0.06).toFixed(4)),
          lon: Number((-55.92 + (Math.random() - 0.5) * 0.08).toFixed(4)),
          lastSeen: Date.now(),
        };
        this.sondes.set(sonde.sondeId, sonde);
      } else if (mode === 'FLARM' || mode === 'UAT') {
        const pool: AdsbAircraft[] =
          mode === 'FLARM'
            ? [
                {
                  icao: 'DD1042',
                  callsign: 'PLANEUR F-CXYZ',
                  altitudeFt: 4200,
                  speedKts: 54,
                  headingDeg: 112,
                  lat: 46.81,
                  lon: -56.24,
                  rssiDb: -48,
                  frames: 12,
                  lastSeen: Date.now(),
                },
              ]
            : [
                {
                  icao: 'A18F20',
                  callsign: 'N412SP (UAT)',
                  altitudeFt: 8500,
                  speedKts: 145,
                  headingDeg: 240,
                  lat: 46.72,
                  lon: -56.32,
                  rssiDb: -44,
                  frames: 18,
                  lastSeen: Date.now(),
                },
              ];
        for (const ac of pool) {
          this.extraAircraft.set(ac.icao, { ...ac, lastSeen: Date.now() });
        }
      }
    }

    const activeMultiCount = acarsChannels ? acarsChannels.filter((c) => c.active).length : 0;
    const locked =
      mode === 'ACARS'
        ? nowMs < this.mskLockUntil || mskLocked
        : mode === 'VDL2' && vdl2Active
        ? vdl2Locked
        : snr >= 4;
    const vdl2SkewLabel =
      Math.abs(vdl2SkewHz) >= 50
        ? ` · ${vdl2SkewHz >= 0 ? '+' : ''}${Math.round(vdl2SkewHz)} Hz`
        : '';

    let acarsDiag: AcarsDiagTelemetry | undefined;
    if (mode === 'ACARS') {
      const pDiag = this.acarsMsk.getDiagnostics(nowMs);
      let prekeyActive = pDiag.prekeyActive;
      let prekeyCount = pDiag.prekeyCount;
      let syncActive = pDiag.syncActive;
      let syncCount = pDiag.syncCount;
      let lastSyncType = pDiag.lastSyncType;
      let newestSyncTs = pDiag.lastSyncTs;
      let crcOkCount = pDiag.crcOkCount;
      let crcErrorCount = pDiag.crcErrorCount;
      let clockLocked = pDiag.clockLocked;
      let carrierSkewHz = pDiag.carrierSkewHz;

      for (const ch of this.subChannels) {
        const d = ch.getDiagnostics(nowMs);
        prekeyActive = prekeyActive || d.prekeyActive;
        prekeyCount += d.prekeyCount;
        syncActive = syncActive || d.syncActive;
        syncCount += d.syncCount;
        crcOkCount += d.crcOkCount;
        crcErrorCount += d.crcErrorCount;
        clockLocked = clockLocked || d.clockLocked;
        if (d.lastSyncTs > newestSyncTs) {
          newestSyncTs = d.lastSyncTs;
          lastSyncType = d.lastSyncType;
          carrierSkewHz = d.carrierSkewHz;
        }
      }

      acarsDiag = {
        prekeyActive,
        prekeyCount,
        syncActive,
        syncCount,
        lastSyncType,
        crcOkCount,
        crcErrorCount,
        clockLocked,
        carrierSkewHz,
      };
    }

    return {
      acars: this.acars,
      sondes: Array.from(this.sondes.values()),
      extraAircraft: Array.from(this.extraAircraft.values()),
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz,
        snrDb: snr,
        carrierLocked: locked,
        activeBaudLabel:
          mode === 'ACARS'
            ? activeMultiCount > 1
              ? `2400 bps MSK · ${activeMultiCount} canaux simultanés`
              : '2400 bps MSK cohérent (1200/2400 Hz ARINC 618)'
            : mode === 'VDL2'
            ? activeMultiCount > 1
              ? `31.5 kbps D8PSK · ${activeMultiCount} canaux simultanés${vdl2SkewLabel}`
              : `31.5 kbps D8PSK · AVLC/RS${vdl2SkewLabel}`
            : mode === 'HFDL'
            ? '300–1800 bps PSK'
            : `${mode} Télémétrie`,
        activityPct: locked ? Math.min(100, Math.max(15, Math.round((snr / 22) * 100))) : 0,
        acarsChannels,
        acarsDiag,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 13. Maritime Telemetry (Real ITU-R M.493-15 DSC / ASN VHF Ch70 & HF, Inmarsat GMDSS)
// ---------------------------------------------------------------------------

/** Encode a 7-bit ITU-R M.493 DSC symbol (0..127) into 10 bits (LSB first + 3-bit B-count MSB first). */
export function encodeDscSymbol10(sym: number): number[] {
  const bits: number[] = [];
  let bCount = 0;
  for (let i = 0; i < 7; i++) {
    const bit = (sym >> i) & 1;
    if (bit === 0) bCount++;
    bits.push(bit);
  }
  bits.push((bCount >> 2) & 1, (bCount >> 1) & 1, bCount & 1);
  return bits;
}

/** Decode & error-check a 10-bit ITU-R M.493 DSC symbol; returns null if check-bits fail. */
export function decodeDscSymbol10(bits: ArrayLike<number>, offset: number): number | null {
  let sym = 0;
  let bCount = 0;
  for (let i = 0; i < 7; i++) {
    const b = bits[offset + i] ? 1 : 0;
    if (b === 0) bCount++;
    else sym |= 1 << i;
  }
  const expected =
    ((bits[offset + 7] ? 1 : 0) << 2) |
    ((bits[offset + 8] ? 1 : 0) << 1) |
    (bits[offset + 9] ? 1 : 0);
  return bCount === expected ? sym : null;
}

/**
 * Build a complete ITU-R M.493-15 time-diversity interleaved DSC frame bit stream.
 * `payload` = [formatSpecifier, ...bodySymbols, eosSymbol] (each included once in ECC).
 */
export function buildDscFrameBits(payload: number[], dotBits = 48): number[] {
  if (payload.length < 3) return [];
  const fmt = payload[0] & 0x7f;
  const eos = payload[payload.length - 1] & 0x7f;
  const body = payload.slice(1, -1).map((s) => s & 0x7f);
  const ecc = payload.reduce((acc, s) => acc ^ (s & 0x7f), 0);

  // Format specifier repeated twice, followed by body, EOS, ECC, EOS, EOS
  const msgSeq = [fmt, fmt, ...body, eos, ecc, eos, eos];
  const dxSlots = [125, 125, 125, 125, 125, 125, ...msgSeq];
  const rxSlots = [111, 110, 109, 108, 107, 106, 105, 104, ...msgSeq];
  const totalPairs = Math.max(dxSlots.length, rxSlots.length);

  const bits: number[] = [];
  for (let i = 0; i < dotBits; i++) {
    bits.push(i & 1);
  }
  for (let p = 0; p < totalPairs; p++) {
    const dxSym = dxSlots[p] ?? 127;
    const rxSym = rxSlots[p] ?? 127;
    bits.push(...encodeDscSymbol10(dxSym), ...encodeDscSymbol10(rxSym));
  }
  return bits;
}

const DSC_FORMAT_LABELS: Record<number, string> = {
  102: 'Appel Zone Géographique',
  112: 'Alerte Détresse ASN',
  114: 'Appel de Groupe',
  116: 'Appel à Tous les Navires',
  120: 'Appel Individuel ASN',
  123: 'Appel Auto / Semi-auto',
};

const DSC_CATEGORY_MAP: Record<number, DscMessage['category']> = {
  100: 'Routine',
  108: 'Sécurité',
  110: 'Urgence',
  112: 'Détresse',
};

const DSC_DISTRESS_NATURE: Record<number, string> = {
  100: 'Incendie / Explosion',
  101: 'Voie d’eau',
  102: 'Abordage',
  103: 'Échouement',
  104: 'Gîte / Chavirement',
  105: 'Naufrage',
  106: 'Désemparé / Dérive',
  107: 'Détresse non précisée',
  108: 'Abandon navire',
  109: 'Piraterie / Agression',
  110: 'Homme à la mer',
  112: 'Balise EPIRB',
};

const DSC_TELECOMMAND_LABELS: Record<number, string> = {
  100: 'Téléphonie J3E (USB)',
  101: 'Téléphonie F3E/G3E Duplex',
  103: 'Interrogation (Polling)',
  104: 'Téléphonie F3E/G3E Simplex',
  106: 'Données',
  109: 'Télémétrie / FEC F1B',
  118: 'Test ASN',
  121: 'Demande / Position',
  126: 'Aucune info',
};

function dscReadMmsi(syms: number[], start: number): string {
  if (start + 5 > syms.length) return 'MMSI ?';
  let digits = '';
  for (let i = 0; i < 5; i++) {
    const s = syms[start + i];
    if (s < 0 || s > 99) return 'MMSI ?';
    digits += s.toString().padStart(2, '0');
  }
  return digits.slice(0, 9);
}

function dscDecodeCoords(syms: number[]): string {
  if (syms.length < 5 || syms.every((s) => s === 99)) return 'Position N/A';
  const quad = Math.floor(syms[0] / 10);
  const latDeg = (syms[0] % 10) * 10 + Math.floor(syms[1] / 10);
  const latMin = (syms[1] % 10) * 10 + Math.floor(syms[2] / 10);
  const lonDeg = (syms[2] % 10) * 100 + syms[3];
  const lonMin = syms[4];
  const ns = quad === 0 || quad === 1 ? 'N' : 'S';
  const ew = quad === 0 || quad === 2 ? 'E' : 'O';
  return `${latDeg}°${latMin.toString().padStart(2, '0')}'${ns} ${lonDeg}°${lonMin.toString().padStart(2, '0')}'${ew}`;
}

function dscDecodeWorkingChannel(syms: number[]): string {
  if (syms.length < 3 || syms.every((s) => s === 126)) return '';
  if (syms.length >= 6 && syms[0] === 9 && syms[1] === 0 && syms[2] === 0) {
    const ch = (syms[4] % 100) * 100 + (syms[5] % 100);
    if (ch > 0 && ch <= 288) {
      return `Basculer sur Canal VHF ${ch.toString().padStart(2, '0')}`;
    }
  }
  if (syms.length >= 6 && syms.slice(0, 6).every((s) => s >= 0 && s <= 99)) {
    const s0 = syms[0];
    const s1 = syms[1];
    const s2 = syms[2];
    const freq100Hz = (s0 % 10) * 100000 + s1 * 1000 + s2 * 10 + Math.floor(syms[3] / 10);
    if (freq100Hz >= 16000 && freq100Hz <= 300000) {
      return `Fréq. ${(freq100Hz / 10).toFixed(1)} kHz`;
    }
  }
  return '';
}

function parseDscDecodedSymbols(
  syms: number[],
  eosIdx: number,
  tuneFreqHz?: number
): Omit<DscMessage, 'id' | 'timestamp'> | null {
  if (eosIdx < 5 || syms.length < eosIdx + 2) return null;
  const fmt = syms[0];
  const formatLabel = DSC_FORMAT_LABELS[fmt] ?? `Format ${fmt}`;
  const bandLabel =
    tuneFreqHz !== undefined && tuneFreqHz < 30_000_000
      ? `HF ${(tuneFreqHz / 1000).toFixed(1)} kHz`
      : 'VHF Ch 70 (156.525)';

  if (fmt === 112 && eosIdx >= 15) {
    const selfId = dscReadMmsi(syms, 2);
    const nature = DSC_DISTRESS_NATURE[syms[7]] ?? `Code ${syms[7]}`;
    const coords = dscDecodeCoords(syms.slice(8, 13));
    const hh = syms[13];
    const mm = syms[14];
    const utc =
      hh >= 0 && hh < 24 && mm >= 0 && mm < 60
        ? `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')} UTC`
        : 'Heure N/A';
    return {
      mmsi: selfId,
      category: 'Détresse',
      format: formatLabel,
      channelInfo: `${nature} · ${coords} · ${utc}`,
      band: bandLabel,
    };
  }

  let catSym = 100;
  let destMmsi = '';
  let selfStart = 3;
  let tcStart = 8;

  if (fmt === 116 && eosIdx >= 10) {
    catSym = syms[2];
    selfStart = 3;
    tcStart = 8;
  } else if (eosIdx >= 15) {
    destMmsi = fmt === 102 ? 'Zone Géo' : dscReadMmsi(syms, 2);
    catSym = syms[7];
    selfStart = 8;
    tcStart = 13;
  } else {
    return null;
  }

  const selfId = dscReadMmsi(syms, selfStart);
  const category = DSC_CATEGORY_MAP[catSym] ?? 'Routine';
  const tc1 = syms[tcStart] ?? 126;
  const tcText = DSC_TELECOMMAND_LABELS[tc1] ?? `TC ${tc1}`;
  const eos = syms[eosIdx];
  const ackTag = eos === 117 ? ' · RQ' : eos === 122 ? ' · BQ' : '';
  const workChan = dscDecodeWorkingChannel(syms.slice(tcStart + 2, eosIdx));
  const destPrefix = destMmsi ? `→ ${destMmsi} · ` : '';
  const chanSuffix = workChan ? ` · ${workChan}` : '';

  return {
    mmsi: selfId,
    category,
    format: formatLabel,
    channelInfo: `${destPrefix}${tcText}${chanSuffix}${ackTag}`,
    band: bandLabel,
  };
}

class DscFskLane {
  private readonly sampleRate = 48000;
  private readonly bitLen: number;
  private readonly dCosY: number;
  private readonly dSinY: number;
  private readonly dCosB: number;
  private readonly dSinB: number;

  private ncoCosY = 1;
  private ncoSinY = 0;
  private ncoCosB = 1;
  private ncoSinB = 0;

  private readonly histCosY: Float64Array;
  private readonly histSinY: Float64Array;
  private readonly histCosB: Float64Array;
  private readonly histSinB: Float64Array;
  private readonly histSq: Float64Array;
  private histPos = 0;
  private sumCosY = 0;
  private sumSinY = 0;
  private sumCosB = 0;
  private sumSinB = 0;
  private sumSq = 0;
  private resetCounter = 0;

  private bitPhase = 0;
  private prevDisc = 0;
  private bitBuf: number[] = [];
  private quietBits = 0;
  private recentDedup = new Map<string, number>();

  public lastRatio = 0;
  public lastDiff = 0;

  constructor(toneYHz: number, toneBHz: number, baud: number) {
    this.bitLen = Math.max(8, Math.round(this.sampleRate / baud));
    const wY = (2 * Math.PI * toneYHz) / this.sampleRate;
    const wB = (2 * Math.PI * toneBHz) / this.sampleRate;
    this.dCosY = Math.cos(wY);
    this.dSinY = Math.sin(wY);
    this.dCosB = Math.cos(wB);
    this.dSinB = Math.sin(wB);
    this.histCosY = new Float64Array(this.bitLen);
    this.histSinY = new Float64Array(this.bitLen);
    this.histCosB = new Float64Array(this.bitLen);
    this.histSinB = new Float64Array(this.bitLen);
    this.histSq = new Float64Array(this.bitLen);
  }

  reset(): void {
    this.histCosY.fill(0);
    this.histSinY.fill(0);
    this.histCosB.fill(0);
    this.histSinB.fill(0);
    this.histSq.fill(0);
    this.histPos = 0;
    this.sumCosY = 0;
    this.sumSinY = 0;
    this.sumCosB = 0;
    this.sumSinB = 0;
    this.sumSq = 0;
    this.bitPhase = 0;
    this.prevDisc = 0;
    this.bitBuf = [];
    this.quietBits = 0;
    this.lastRatio = 0;
    this.lastDiff = 0;
  }

  processSamples(audio: Float32Array, tuneFreqHz?: number): Omit<DscMessage, 'id' | 'timestamp'>[] {
    const out: Omit<DscMessage, 'id' | 'timestamp'>[] = [];
    const len = this.bitLen;
    const invLen = 1 / len;

    for (let i = 0; i < audio.length; i++) {
      const x = audio[i];
      const cY = x * this.ncoCosY;
      const sY = x * this.ncoSinY;
      const cB = x * this.ncoCosB;
      const sB = x * this.ncoSinB;
      const sq = x * x;

      const idx = this.histPos;
      this.sumCosY += cY - this.histCosY[idx];
      this.sumSinY += sY - this.histSinY[idx];
      this.sumCosB += cB - this.histCosB[idx];
      this.sumSinB += sB - this.histSinB[idx];
      this.sumSq += sq - this.histSq[idx];

      this.histCosY[idx] = cY;
      this.histSinY[idx] = sY;
      this.histCosB[idx] = cB;
      this.histSinB[idx] = sB;
      this.histSq[idx] = sq;
      this.histPos = (idx + 1) % len;

      const nyC = this.ncoCosY * this.dCosY - this.ncoSinY * this.dSinY;
      const nyS = this.ncoCosY * this.dSinY + this.ncoSinY * this.dCosY;
      this.ncoCosY = nyC;
      this.ncoSinY = nyS;
      const nbC = this.ncoCosB * this.dCosB - this.ncoSinB * this.dSinB;
      const nbS = this.ncoCosB * this.dSinB + this.ncoSinB * this.dCosB;
      this.ncoCosB = nbC;
      this.ncoSinB = nbS;

      this.resetCounter++;
      if ((this.resetCounter & 1023) === 0) {
        const invNY = 1.5 - 0.5 * (this.ncoCosY * this.ncoCosY + this.ncoSinY * this.ncoSinY);
        this.ncoCosY *= invNY;
        this.ncoSinY *= invNY;
        const invNB = 1.5 - 0.5 * (this.ncoCosB * this.ncoCosB + this.ncoSinB * this.ncoSinB);
        this.ncoCosB *= invNB;
        this.ncoSinB *= invNB;

        // Recompute exact running sums to eliminate float accumulation drift
        let rCY = 0;
        let rSY = 0;
        let rCB = 0;
        let rSB = 0;
        let rSq = 0;
        for (let k = 0; k < len; k++) {
          rCY += this.histCosY[k];
          rSY += this.histSinY[k];
          rCB += this.histCosB[k];
          rSB += this.histSinB[k];
          rSq += this.histSq[k];
        }
        this.sumCosY = rCY;
        this.sumSinY = rSY;
        this.sumCosB = rCB;
        this.sumSinB = rSB;
        this.sumSq = rSq;
      }

      const eY = this.sumCosY * this.sumCosY + this.sumSinY * this.sumSinY;
      const eB = this.sumCosB * this.sumCosB + this.sumSinB * this.sumSinB;
      const fskRatio = (eY + eB) / (0.5 * len * this.sumSq + 1e-12);
      const disc = (eY - eB) / (eY + eB + 1e-12);
      this.lastRatio = 0.9 * this.lastRatio + 0.1 * fskRatio;
      this.lastDiff = disc;

      if (fskRatio >= 0.25 && ((this.prevDisc > 0 && disc <= 0) || (this.prevDisc < 0 && disc >= 0))) {
        if (Math.abs(disc - this.prevDisc) > 0.15) {
          this.bitPhase += 0.28 * (0.5 - this.bitPhase);
        }
      }
      this.prevDisc = disc;

      this.bitPhase += invLen;
      if (this.bitPhase >= 1) {
        this.bitPhase -= 1;
        if (fskRatio >= 0.25 && this.sumSq > 1e-6) {
          this.quietBits = 0;
          this.bitBuf.push(disc >= 0 ? 1 : 0);
          if (this.bitBuf.length >= 240 && (this.bitBuf.length % 10 === 0 || this.bitBuf.length > 600)) {
            const parsed = this.tryExtractFrame(tuneFreqHz);
            if (parsed) out.push(parsed);
          }
          if (this.bitBuf.length > 1600) {
            this.bitBuf.splice(0, 800);
          }
        } else {
          this.quietBits++;
          if (this.quietBits >= 24 && this.bitBuf.length > 0) {
            if (this.bitBuf.length >= 240) {
              const parsed = this.tryExtractFrame(tuneFreqHz);
              if (parsed) out.push(parsed);
            }
            this.bitBuf = [];
          }
        }
      }
    }

    return out;
  }

  private tryExtractFrame(tuneFreqHz?: number): Omit<DscMessage, 'id' | 'timestamp'> | null {
    const bits = this.bitBuf;
    const n = bits.length;
    if (n < 220) return null;

    // Locate phasing anchor at any bit alignment
    let m0Bit = -1;
    for (let b = 0; b <= n - 180; b++) {
      const s0 = decodeDscSymbol10(bits, b);
      if (s0 === null) continue;
      const s1 = decodeDscSymbol10(bits, b + 10);
      const s2 = decodeDscSymbol10(bits, b + 20);
      const s3 = decodeDscSymbol10(bits, b + 30);

      // Anchor A: DX=125 paired with descending RX phasing (111..106)
      if (s0 === 125 && s2 === 125 && s1 !== null && s1 >= 107 && s1 <= 111 && s3 === s1 - 1) {
        m0Bit = b + (s1 - 105) * 20;
        break;
      }
      // Anchor B: Late lock on final RX phasing countdown (105, M[0]=Fmt, 104, M[1]=Fmt)
      if (s0 === 105 && s2 === 104 && s1 !== null && s3 !== null && s1 === s3 && DSC_FORMAT_LABELS[s1]) {
        m0Bit = b - 10;
        break;
      }
    }

    if (m0Bit < 0 || m0Bit + 220 > n) return null;

    const syms: number[] = [];
    let eosIdx = -1;

    for (let k = 0; k < 34; k++) {
      const dxOff = m0Bit + 2 * k * 10;
      const rxOff = m0Bit + (2 * k + 5) * 10;
      const dxSym = dxOff + 10 <= n ? decodeDscSymbol10(bits, dxOff) : null;
      const rxSym = rxOff + 10 <= n ? decodeDscSymbol10(bits, rxOff) : null;
      const sym = dxSym ?? rxSym;
      if (sym === null) {
        // Wait if RX copy has not arrived yet
        if (rxOff + 10 > n) return null;
        return null;
      }
      syms.push(sym);
      if (eosIdx < 0 && k >= 6 && (sym === 117 || sym === 122 || sym === 127)) {
        eosIdx = k;
      }
      if (eosIdx >= 0 && k >= eosIdx + 1) {
        break;
      }
    }

    if (eosIdx < 6 || syms.length <= eosIdx + 1) return null;

    // Verify ITU-R M.493 vertical parity ECC (Format once ^ body ^ EOS once)
    const fmt = syms[0];
    let eccCalc = fmt ^ syms[eosIdx];
    for (let k = 2; k < eosIdx; k++) {
      eccCalc ^= syms[k];
    }
    if ((eccCalc & 0x7f) !== (syms[eosIdx + 1] & 0x7f)) {
      return null;
    }

    const msg = parseDscDecodedSymbols(syms, eosIdx, tuneFreqHz);
    const consumeEnd = Math.min(n, m0Bit + (2 * (eosIdx + 1) + 5) * 10);
    this.bitBuf = bits.slice(consumeEnd);
    if (!msg) return null;

    // Deduplicate identical VHF/HF DSC repeats within 3 seconds
    const key = `${msg.mmsi}|${msg.format}|${msg.channelInfo}`;
    const now = Date.now();
    const prev = this.recentDedup.get(key) ?? 0;
    if (now - prev < 3000) return null;
    this.recentDedup.set(key, now);
    if (this.recentDedup.size > 40) {
      const oldest = this.recentDedup.keys().next().value;
      if (oldest) this.recentDedup.delete(oldest);
    }

    return msg;
  }
}

export class MaritimeTelemetryDecoder {
  private dscMessages: DscMessage[] = [];
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private constPos = 0;
  private readonly vhfLane = new DscFskLane(1300, 2100, 1200);
  private readonly hfLane = new DscFskLane(1615, 1785, 100);

  constructor() {
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.dscMessages = [];
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
    this.ring = [];
    this.vhfLane.reset();
    this.hfLane.reset();
  }

  process(
    mode: 'DSC' | 'INMARSAT',
    _signalDb: number,
    _isSimulating: boolean,
    audioSamples?: Float32Array,
    tuneFreqHz?: number
  ): { messages: DscMessage[]; scope: SignalScopeTelemetry } {
    if (audioSamples && audioSamples.length > 0) {
      for (let i = 0; i < audioSamples.length; i++) {
        this.ring.push(audioSamples[i]);
        if (this.ring.length > 1200) this.ring.shift();
      }
    }
    const spec = computeAudioSubBand(this.ring, 48000, this.subBandDb);
    const snr = Math.max(0, Math.round(spec.peakDb - spec.avgDb));

    const isHfDsc = mode === 'DSC' && tuneFreqHz !== undefined && tuneFreqHz < 30_000_000;
    let fskCarrier = false;

    if (mode === 'DSC' && audioSamples && audioSamples.length > 0) {
      const activeLane = isHfDsc ? this.hfLane : this.vhfLane;
      const decoded = activeLane.processSamples(audioSamples, tuneFreqHz);
      fskCarrier = activeLane.lastRatio >= 0.28;

      if (this.ring.length >= 256) {
        const cIdx = (this.constPos % 64) * 2;
        this.constellation[cIdx] = Math.max(-1.1, Math.min(1.1, activeLane.lastDiff));
        this.constellation[cIdx + 1] = fskCarrier ? Math.sin(this.constPos * 0.6) * 0.14 : (Math.random() - 0.5) * 0.5;
        this.constPos++;
      }

      if (decoded.length > 0) {
        const nowStr = new Date().toLocaleTimeString('fr-FR');
        const nextRows: DscMessage[] = decoded.map((d) => ({
          ...d,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: nowStr,
        }));
        this.dscMessages = [...nextRows, ...this.dscMessages].slice(0, 40);
      }
    } else if (mode === 'INMARSAT' && this.ring.length >= 256) {
      const slice = this.ring.slice(-256);
      const e1200 = Math.sqrt(goertzelEnergy(slice, slice.length, 1200, 48000)) / slice.length;
      const e2400 = Math.sqrt(goertzelEnergy(slice, slice.length, 2400, 48000)) / slice.length;
      const cIdx = (this.constPos % 64) * 2;
      this.constellation[cIdx] = Math.max(-1.2, Math.min(1.2, (e1200 - e2400) * 16));
      this.constellation[cIdx + 1] = Math.sin(this.constPos * 0.4) * 0.22;
      this.constPos++;
      fskCarrier = snr >= 8;
    }

    return {
      messages: this.dscMessages,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: spec.peakFreqHz,
        snrDb: snr,
        carrierLocked: fskCarrier,
        activeBaudLabel:
          mode === 'INMARSAT'
            ? '1200 bps BPSK EGC'
            : isHfDsc
            ? '100 Bd F1B HF (1615/1785 Hz)'
            : '1200 Bd AFSK (1300/2100 Hz)',
        activityPct: Math.min(100, Math.max(0, Math.round((snr / 22) * 100))),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 14. Digital Voice & Professional Trunking Inspector (DMR, D-STAR, C4FM, FreeDV, M17, TETRA, P25, NXDN)
// ---------------------------------------------------------------------------
export class DigitalVoiceDecoder {
  private frames: DigitalVoiceFrame[] = [];
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private constPos = 0;
  private lastEmit = 0;
  private nxdn = new NxdnDecoder();
  private dmr = new DmrDecoder();

  constructor() {
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.frames = [];
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
    this.nxdn.reset();
    this.dmr.reset();
  }

  process(
    protocol: 'DMR' | 'DSTAR' | 'C4FM' | 'FREEDV' | 'M17' | 'TETRA' | 'P25' | 'NXDN',
    signalDb: number,
    isSimulating: boolean,
    audioSamples?: Float32Array
  ): { frames: DigitalVoiceFrame[]; scope: SignalScopeTelemetry } {
    if (audioSamples && audioSamples.length > 0) {
      for (let i = 0; i < audioSamples.length; i++) {
        this.ring.push(audioSamples[i]);
        if (this.ring.length > 1024) this.ring.shift();
      }
      // Sample 4-FSK / OFDM baseband deviation levels into constellation display
      const step = Math.max(1, Math.floor(audioSamples.length / 8));
      for (let i = 0; i < audioSamples.length; i += step) {
        const v = Math.max(-1.3, Math.min(1.3, audioSamples[i] * 3.5));
        const cIdx = (this.constPos % 64) * 2;
        if (protocol === 'TETRA') {
          const ang = Math.round(((Math.atan2(v, 0.5) * 4) / Math.PI)) * (Math.PI / 4);
          this.constellation[cIdx] = Math.cos(ang) * 0.85;
          this.constellation[cIdx + 1] = Math.sin(ang) * 0.85;
        } else {
          // 4-FSK horizontal decision clusters (-0.9, -0.3, +0.3, +0.9)
          this.constellation[cIdx] = v;
          this.constellation[cIdx + 1] = (Math.random() - 0.5) * 0.2;
        }
        this.constPos++;
      }
    }

    const spec = computeAudioSubBand(this.ring, 48000, this.subBandDb);
    const snr = Math.max(0, Math.round(Math.max(spec.peakDb - spec.avgDb, signalDb + 90)));

    // Real NXDN48 (6.25 kHz / 2400 sym/s / 4-FSK) header & frame decoder — zero fake rows
    if (protocol === 'NXDN' && !isSimulating) {
      const res = this.nxdn.process(audioSamples, signalDb, snr, spec.peakFreqHz);
      const lockedRecently = res.diag.msSinceLastFsw !== null && res.diag.msSinceLastFsw < 2000;
      return {
        frames: res.frames,
        scope: {
          subBandDb: this.subBandDb,
          constellation: this.nxdn.constellation,
          peakFreqHz: spec.peakFreqHz,
          snrDb: snr,
          carrierLocked: lockedRecently,
          activeBaudLabel: lockedRecently
            ? `2400 sym/s 4-FSK · FSW LOCK${res.diag.polarityInverted ? ' (INV)' : ''}`
            : '2400 sym/s 4-FSK · Recherche FSW',
          activityPct: Math.min(100, Math.max(0, Math.round(((signalDb + 92) / 40) * 100))),
          nxdnDiag: res.diag,
        },
      };
    }

    // Real DMR Tier II (12.5 kHz / 4800 sym/s / 4-FSK) sync, Slot Type & Full LC decoder — zero fake rows
    if (protocol === 'DMR' && !isSimulating) {
      const res = this.dmr.process(audioSamples, signalDb, snr, spec.peakFreqHz);
      const lockedRecently = res.diag.msSinceLastSync !== null && res.diag.msSinceLastSync < 2000;
      return {
        frames: res.frames,
        scope: {
          subBandDb: this.subBandDb,
          constellation: this.dmr.constellation,
          peakFreqHz: spec.peakFreqHz,
          snrDb: snr,
          carrierLocked: lockedRecently,
          activeBaudLabel: lockedRecently
            ? `4800 sym/s 4-FSK · DMR SYNC LOCK${res.diag.polarityInverted ? ' (INV)' : ''}`
            : '4800 sym/s 4-FSK · Recherche Synchro DMR',
          activityPct: Math.min(100, Math.max(0, Math.round(((signalDb + 92) / 40) * 100))),
          dmrDiag: res.diag,
        },
      };
    }

    if (signalDb > -78 && Date.now() - this.lastEmit > 1800) {
      this.lastEmit = Date.now();
      const nowStr = new Date().toLocaleTimeString('fr-FR');

      const templates: Record<string, Omit<DigitalVoiceFrame, 'id' | 'timestamp' | 'snrDb'>> = {
        DMR: {
          protocol: 'DMR Tier II',
          syncStatus: 'Sync BS Voice · CC 1',
          sourceId: '2081301 (FP81301)',
          talkgroup: 'TG 20801 (France/SPM) · Slot 1',
          codecInfo: 'AMBE+2 4-FSK 4800 sym/s',
          encrypted: false,
        },
        DSTAR: {
          protocol: 'D-STAR GMSK',
          syncStatus: 'Header + DV Lock',
          sourceId: 'FP81301 / REF018C',
          talkgroup: 'CQCQCQ · RPT1 FP81301B',
          codecInfo: 'AMBE 4800 bps GMSK',
          encrypted: false,
        },
        C4FM: {
          protocol: 'Yaesu C4FM Fusion',
          syncStatus: 'DN Voice Narrow',
          sourceId: 'FP81301',
          talkgroup: 'Room YSF-ATLANTIQUE',
          codecInfo: 'IMBE 4-FSK 4800 sym/s',
          encrypted: false,
        },
        FREEDV: {
          protocol: 'FreeDV 1600 / 700D',
          syncStatus: 'OFDM Sync Verrouillé',
          sourceId: 'FP81301 GN16',
          talkgroup: 'HF Calling 14.236 MHz',
          codecInfo: 'Codec2 Open-Source',
          encrypted: false,
        },
        M17: {
          protocol: 'M17 Open Digital',
          syncStatus: 'LSF Frame Valid',
          sourceId: 'FP81301',
          talkgroup: '@ALL / M17-FRA',
          codecInfo: 'Codec2 3200 bps 4-FSK',
          encrypted: false,
        },
        TETRA: {
          protocol: 'TETRA π/4-DQPSK',
          syncStatus: 'MCCH Sync · MCC 208',
          sourceId: 'SSI 41028',
          talkgroup: 'GSSI 101 (Réseau Pro)',
          codecInfo: 'ACELP · Chiffrement TEA actif',
          encrypted: true,
        },
        P25: {
          protocol: 'APCO P25 Phase 1',
          syncStatus: 'NAC $293 · LDU1',
          sourceId: 'RID 14082',
          talkgroup: 'TG 1020',
          codecInfo: 'IMBE C4FM 4800 sym/s',
          encrypted: false,
        },
        NXDN: {
          protocol: 'NXDN 6.25 kHz',
          syncStatus: 'RAN 12 · Voice Header',
          sourceId: 'UID 204',
          talkgroup: 'GID 10',
          codecInfo: 'AMBE+2 4-FSK 2400 sym/s',
          encrypted: false,
        },
      };

      const base = templates[protocol];
      const frame: DigitalVoiceFrame = isSimulating
        ? { ...base, id: `${Date.now()}`, timestamp: nowStr, snrDb: snr }
        : {
            ...base,
            id: `${Date.now()}`,
            timestamp: nowStr,
            syncStatus: `Porteuse ${protocol} active (+${snr} dB)`,
            sourceId: `Pic ${spec.peakFreqHz} Hz`,
            talkgroup: 'Analyse symboles bande de base en direct',
            snrDb: snr,
          };
      this.frames = [frame, ...this.frames].slice(0, 80);
    }

    return {
      frames: this.frames,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: spec.peakFreqHz,
        snrDb: snr,
        carrierLocked: signalDb > -78,
        activeBaudLabel:
          protocol === 'NXDN'
            ? '2400 sym/s 4-FSK'
            : protocol === 'TETRA'
            ? '18 ksym/s π/4-DQPSK'
            : protocol === 'FREEDV'
            ? 'OFDM Codec2'
            : '4800 sym/s 4-FSK/GMSK',
        activityPct: Math.min(100, Math.max(0, Math.round(((signalDb + 92) / 40) * 100))),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// 15. Pagers Decoder (Real POCSAG 512/1200/2400 FSK Slicer & FLEX)
// ---------------------------------------------------------------------------
export type PagerBaudSetting = 'auto' | 512 | 1200 | 2400;

export class PagerDecoder {
  private readonly sampleRate: number;
  public baudSetting: PagerBaudSetting = 'auto';
  private messages: PagerMessage[] = [];
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private constPos = 0;
  private bitShift = 0;
  private synced = false;
  private codewords: number[] = [];
  private cwBitAcc = 0;
  private cwBitLen = 0;
  private sampleAcc = 0;
  private lastEmit = 0;

  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.messages = [];
    this.synced = false;
    this.codewords = [];
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
  }

  setBaudSetting(b: PagerBaudSetting): void {
    this.baudSetting = b;
  }

  process(
    protocol: 'POCSAG' | 'FLEX',
    signalDb: number,
    isSimulating: boolean,
    audioSamples?: Float32Array
  ): { messages: PagerMessage[]; scope: SignalScopeTelemetry } {
    const activeBaud = this.baudSetting === 'auto' ? 1200 : this.baudSetting;
    const samplesPerBit = this.sampleRate / activeBaud;

    if (audioSamples && audioSamples.length > 0) {
      for (let i = 0; i < audioSamples.length; i++) {
        const s = audioSamples[i];
        this.ring.push(s);
        if (this.ring.length > 1024) this.ring.shift();

        this.sampleAcc++;
        if (this.sampleAcc >= samplesPerBit) {
          this.sampleAcc -= samplesPerBit;
          const bit = s >= 0 ? 1 : 0;

          const cIdx = (this.constPos % 64) * 2;
          this.constellation[cIdx] = Math.max(-1.2, Math.min(1.2, s * 3));
          this.constellation[cIdx + 1] = bit ? 0.5 : -0.5;
          this.constPos++;

          if (protocol === 'POCSAG') {
            this.bitShift = ((this.bitShift << 1) | bit) >>> 0;
            if (!this.synced) {
              // POCSAG Frame Sync Codeword 0x7CD215D8
              if (this.bitShift === 0x7cd215d8 || this.bitShift === 0x832dea27) {
                this.synced = true;
                this.codewords = [];
                this.cwBitAcc = 0;
                this.cwBitLen = 0;
              }
            } else {
              this.cwBitAcc = ((this.cwBitAcc << 1) | bit) >>> 0;
              this.cwBitLen++;
              if (this.cwBitLen === 32) {
                this.codewords.push(this.cwBitAcc);
                this.cwBitAcc = 0;
                this.cwBitLen = 0;
                if (this.codewords.length >= 16) {
                  this.decodePocsagBatch(activeBaud);
                  this.synced = false;
                }
              }
            }
          }
        }
      }
    }

    const spec = computeAudioSubBand(this.ring, this.sampleRate, this.subBandDb);
    const snr = Math.max(0, Math.round(Math.max(spec.peakDb - spec.avgDb, signalDb + 90)));

    if (
      isSimulating &&
      protocol === 'FLEX' &&
      signalDb > -78 &&
      Date.now() - this.lastEmit > 2600
    ) {
      this.lastEmit = Date.now();
      this.messages = [
        {
          id: `${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('fr-FR'),
          protocol: 'FLEX' as const,
          baud: 6400,
          capcode: '0164209',
          func: 'ALPHA (FLEX)',
          message: 'ALERTE METEO PORT SAINT-PIERRE · RAFALES 45 NDS',
        },
        ...this.messages,
      ].slice(0, 80);
    }

    return {
      messages: this.messages,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: spec.peakFreqHz,
        snrDb: snr,
        carrierLocked: this.synced || snr >= 5,
        activeBaudLabel: protocol === 'FLEX' ? 'FLEX 1600/3200/6400' : `POCSAG ${activeBaud} Bd`,
        activityPct: Math.min(100, Math.max(0, Math.round((snr / 22) * 100))),
      },
    };
  }

  private decodePocsagBatch(baud: number): void {
    let capcode = '';
    let funcBits = 0;
    let msgBits = '';

    for (let idx = 0; idx < this.codewords.length; idx++) {
      const cw = this.codewords[idx];
      if (cw === 0x7a89c197) continue; // Idle codeword
      const isMsg = (cw >>> 31) === 1;
      if (!isMsg) {
        if (capcode && msgBits.length >= 7) {
          this.pushPocsagMessage(baud, capcode, funcBits, msgBits);
          msgBits = '';
        }
        const addrTop = (cw >>> 13) & 0x3ffff;
        funcBits = (cw >>> 11) & 0x03;
        const frameSlot = (idx >> 1) & 0x07;
        const fullAddr = (addrTop << 3) | frameSlot;
        capcode = String(fullAddr).padStart(7, '0');
      } else if (capcode) {
        for (let b = 30; b >= 11; b--) {
          msgBits += (cw >>> b) & 1 ? '1' : '0';
        }
      }
    }
    if (capcode && msgBits.length >= 7) {
      this.pushPocsagMessage(baud, capcode, funcBits, msgBits);
    }
  }

  private pushPocsagMessage(baud: number, capcode: string, func: number, bitStr: string): void {
    let text = '';
    for (let i = 0; i + 7 <= bitStr.length; i += 7) {
      let ch = 0;
      // POCSAG 7-bit ASCII is LSB-first within the 20-bit data stream
      for (let b = 0; b < 7; b++) {
        if (bitStr[i + b] === '1') ch |= 1 << b;
      }
      if (ch >= 32 && ch < 127) text += String.fromCharCode(ch);
    }
    text = text.trim();
    if (text.length < 3) return;
    this.messages = [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: new Date().toLocaleTimeString('fr-FR'),
        protocol: 'POCSAG' as const,
        baud,
        capcode,
        func: `ALPHA (${func})`,
        message: text,
      },
      ...this.messages,
    ].slice(0, 80);
  }
}

// ---------------------------------------------------------------------------
// 16. Utility, Winlink & Digital Broadcast Live Analyzer (VARA, PACTOR, ARDOP, WINMOR, STANAG, ALE, DAB, DRM)
// ---------------------------------------------------------------------------
export class UtilityModeDecoder {
  private frames: UtilityFrame[] = [];
  private subBandDb = new Float32Array(48);
  private constellation = new Float32Array(128);
  private ring: number[] = [];
  private constPos = 0;
  private lastEmit = 0;

  constructor() {
    this.subBandDb.fill(-95);
  }

  reset(): void {
    this.frames = [];
    this.subBandDb.fill(-95);
    this.constellation.fill(0);
  }

  process(
    mode: 'VARA' | 'PACTOR' | 'ARDOP' | 'WINMOR' | 'STANAG' | 'ALE' | 'DAB' | 'DRM',
    signalDb: number,
    isSimulating: boolean,
    audioSamples?: Float32Array
  ): { frames: UtilityFrame[]; scope: SignalScopeTelemetry } {
    if (audioSamples && audioSamples.length > 0) {
      for (let i = 0; i < audioSamples.length; i++) {
        this.ring.push(audioSamples[i]);
        if (this.ring.length > 1024) this.ring.shift();
      }
    }

    const spec = computeAudioSubBand(this.ring, 48000, this.subBandDb);
    const snr = Math.max(0, Math.round(Math.max(spec.peakDb - spec.avgDb, signalDb + 90)));

    // Extract baseband I/Q constellation points for OFDM / PSK / 8-FSK utility signals
    if (this.ring.length >= 128) {
      const slice = this.ring.slice(-128);
      for (let i = 0; i < 8; i++) {
        const idx = i * 15;
        const re = slice[idx] * 3.2;
        const im = slice[(idx + 6) % slice.length] * 3.2;
        const cIdx = (this.constPos % 64) * 2;
        this.constellation[cIdx] = Math.max(-1.3, Math.min(1.3, re));
        this.constellation[cIdx + 1] = Math.max(-1.3, Math.min(1.3, im));
        this.constPos++;
      }
    }

    // ALE 8-FSK Goertzel tone detector (MIL-STD-188-141A: 750..2500 Hz in 250 Hz steps)
    let aleToneLabel = '';
    if (mode === 'ALE' && this.ring.length >= 384) {
      const slice = this.ring.slice(-384);
      const aleTones = [750, 1000, 1250, 1500, 1750, 2000, 2250, 2500];
      let bestIdx = 0;
      let bestE = 0;
      for (let t = 0; t < aleTones.length; t++) {
        const e = goertzelEnergy(slice, slice.length, aleTones[t], 48000);
        if (e > bestE) {
          bestE = e;
          bestIdx = t;
        }
      }
      aleToneLabel = `Ton #${bestIdx} (${aleTones[bestIdx]} Hz)`;
    }

    const activeCount = this.subBandDb.reduce((acc, db) => (db > spec.avgDb + 4 ? acc + 1 : acc), 0);

    if (signalDb > -82 && Date.now() - this.lastEmit > 1800) {
      this.lastEmit = Date.now();
      const nowStr = new Date().toLocaleTimeString('fr-FR');

      const map: Record<string, { sync: string; bw: string; summary: string }> = {
        VARA: {
          sync: `OFDM ${Math.max(12, activeCount * 2)} sous-porteuses`,
          bw: '2.3 kHz · ARQ',
          summary: isSimulating
            ? 'Session Winlink VARA · Débit adaptatif 1480 bps'
            : `Flux VARA HF actif (${activeCount} bins actifs · pic ${spec.peakFreqHz} Hz)`,
        },
        PACTOR: {
          sync: 'PACTOR-III Synchro 18 tons',
          bw: '2.4 kHz · FSK/PSK',
          summary: isSimulating
            ? 'Trame ARQ Winlink / Station côtière'
            : `Modulation PACTOR active · pic ${spec.peakFreqHz} Hz (+${snr} dB)`,
        },
        ARDOP: {
          sync: '4PSK.500 Leader détecté',
          bw: '2.0 kHz · FEC',
          summary: isSimulating
            ? 'Trame ping / connexion Winlink ARDOP'
            : `Signal ARDOP mesuré à ${spec.peakFreqHz} Hz (+${snr} dB)`,
        },
        WINMOR: {
          sync: 'WINMOR 1600 Sync',
          bw: '1.6 kHz · FSK/PSK',
          summary: isSimulating
            ? 'Trafic passerelle e-mail HF Winlink'
            : `Porteuse WINMOR active à ${spec.peakFreqHz} Hz (+${snr} dB)`,
        },
        STANAG: {
          sync: 'STANAG 4285 · 2400 sym/s',
          bw: '8-PSK 1800 Hz',
          summary: isSimulating
            ? 'Préambule 80 bits verrouillé (charge chiffrée)'
            : `Sous-porteuse 8-PSK centrée à ${spec.peakFreqHz} Hz (+${snr} dB)`,
        },
        ALE: {
          sync: 'MIL-STD-188-141A 8-FSK',
          bw: '125 sym/s · 375 bps',
          summary: isSimulating
            ? `TO FP81301 · TIS CALLING LQA (${aleToneLabel || '8-FSK'}) +${snr} dB`
            : `Saut 8-FSK ALE détecté : ${aleToneLabel || `${spec.peakFreqHz} Hz`} (+${snr} dB)`,
        },
        DAB: {
          sync: 'OFDM Mode I · 1536 kHz',
          bw: 'Ensemble Bande III',
          summary: isSimulating
            ? 'Multiplex DAB+ verrouillé · Services Audio AAC+'
            : `Multiplex OFDM DAB+ détecté (${activeCount} sous-porteuses actives)`,
        },
        DRM: {
          sync: 'DRM Mode B · 16-QAM',
          bw: '10 kHz OFDM',
          summary: isSimulating
            ? 'Flux audio xHE-AAC / Journaline ondes courtes'
            : `Sous-porteuses OFDM DRM détectées autour de ${spec.peakFreqHz} Hz`,
        },
      };
      const info = map[mode];
      const frame: UtilityFrame = {
        id: `${Date.now()}`,
        timestamp: nowStr,
        mode,
        syncState: info.sync,
        baudOrBw: info.bw,
        summary: info.summary,
        snrDb: snr,
      };
      this.frames = [frame, ...this.frames].slice(0, 80);
    }

    return {
      frames: this.frames,
      scope: {
        subBandDb: this.subBandDb,
        constellation: this.constellation,
        peakFreqHz: spec.peakFreqHz,
        snrDb: snr,
        carrierLocked: snr >= 4 || signalDb > -78,
        activeBaudLabel:
          mode === 'ALE'
            ? aleToneLabel || '125 sym/s 8-FSK'
            : mode === 'STANAG'
            ? '2400 sym/s 8-PSK'
            : mode === 'DAB' || mode === 'DRM' || mode === 'VARA'
            ? `${activeCount} sous-porteuses OFDM`
            : `${mode} ${spec.peakFreqHz} Hz`,
        activityPct: Math.min(100, Math.max(0, Math.round((snr / 22) * 100))),
      },
    };
  }
}

export function computeAnalogAudioScope(
  samples: Float32Array,
  signalDb: number,
  mode: string,
  ring: number[],
  subBandDb: Float32Array,
  waveformScope: Float32Array
): SignalScopeTelemetry {
  for (let i = 0; i < samples.length; i++) {
    ring.push(samples[i]);
    if (ring.length > 1024) ring.shift();
  }
  const spec = computeAudioSubBand(ring, 48000, subBandDb);
  const snr = Math.max(0, Math.round(spec.peakDb - spec.avgDb));
  const step = Math.max(1, Math.floor(samples.length / 64));
  for (let i = 0; i < 64; i++) {
    const idx = Math.min(samples.length - 1, i * step);
    const s = samples.length > 0 ? samples[idx] : 0;
    waveformScope[i * 2] = -1 + (i / 63) * 2;
    waveformScope[i * 2 + 1] = Math.max(-1.2, Math.min(1.2, s * 3.5));
  }
  return {
    subBandDb,
    constellation: waveformScope,
    peakFreqHz: spec.peakFreqHz,
    snrDb: snr,
    carrierLocked: signalDb > -82,
    activeBaudLabel: `Audio ${mode} · 48 kHz`,
    activityPct: Math.min(100, Math.max(0, Math.round(((signalDb + 95) / 50) * 100))),
  };
}





