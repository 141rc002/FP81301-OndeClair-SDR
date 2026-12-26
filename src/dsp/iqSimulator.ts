import { encodeFT4, encodeFT8 } from '@e04/ft8ts';
import { acarsOddParityByte, buildDscFrameBits, computeAcarsCrc16, computeModeSCrc24 } from './decoders';
import { encodeWsprAudio } from './wsprCodec';
import { DemodMode } from '../types/sdr';

/**
 * Generates physically accurate I/Q streams for testing & training,
 * including real Mode-S DF17 ADS-B frames, Bell 202 APRS packets,
 * Morse CW beacons, WFM multi-station carriers, and 433 MHz OOK bursts.
 */
export class IqSimulator {
  private phase = 0;
  private modPhase = 0;
  private cwSampleIdx = 0;
  private rttyBitTimer = 0;
  private rttyBitIdx = 0;
  private rttyPhase = 0;
  private adsbCooldown = 0;
  private aprsCooldown = 0;
  private aisCooldown = 0;
  private aisBurstIdx = 0;
  private ookCooldown = 0;
  private wefaxPhase = 0;
  private wefaxLineFloat = 0;

  private readonly morseSeq = buildMorseEnvelope('CQ CQ DE FP81301 GN16VS K   ', 18, 256000);
  private readonly rttyBits = buildRttyBaudotBits('CQ CQ DE FP81301 GN16VS ST PIERRE RTTY K   ');
  private readonly navtexBits = buildRttyBaudotBits('ZCZC FA01 SAINT PIERRE ET MIQUELON METEO MARINE VENT NW 25 NDS MER AGITEE NNNN   ');
  private readonly pskVaricodeBits = buildPskVaricodeBits('CQ CQ DE FP81301 GN16VS PSE K   ');
  private readonly pocsagBits = buildSamplePocsagBits('0124890', 'METEO SPM VENT NW 35 NDS');
  private readonly satBits = buildSampleSatCaduBits();
  private readonly hellPixels = buildHellBitmap('FP81301 GN16VS ');
  private readonly adsbFrames = buildSampleAdsbFrames();
  private readonly aprsBits = buildSampleAprsFrameBits();
  private readonly aisBursts = buildSampleAisBursts();
  private readonly wefaxChart = buildWefaxChartRaster(452, 240);
  private sstvPhase = 0;
  private sstvLinePos = 0;
  private aptLinePos = 0;
  private aptPhase = 0;
  private hellIdx = 0;
  private hellSampleAcc = 0;
  private pskTimer = 0;
  private pskIdx = 0;
  private pskSign = 1;
  private satBitFloat = 0;
  private pocsagBitFloat = 0;
  private iridiumCooldown = 0;
  private readonly acarsBursts = buildSampleAcarsBursts();
  private acarsBurstIdx = 0;
  private acarsBitFloat = 0;
  private acarsGapSamples = 8000;
  private acarsTonePhase = 0;
  private readonly dscBursts = buildSampleDscBursts();
  private dscBurstIdx = 0;
  private dscBitFloat = 0;
  private dscGapSamples = 6000;
  private dscTonePhase = 0;
  private digitalSlotKey = '';
  private digitalSlotAudio12k: Float32Array | null = null;
  private digitalSlotPos12k = 0;

  private ensureDigitalSlotAudio(mode: DemodMode, nowMs: number): Float32Array | null {
    if (mode !== 'FT8' && mode !== 'FT4' && mode !== 'WSPR') return null;
    const periodMs = mode === 'FT4' ? 7_500 : mode === 'WSPR' ? 120_000 : 15_000;
    const slotId = Math.floor(nowMs / periodMs);
    const key = `${mode}:${slotId}`;
    if (key === this.digitalSlotKey && this.digitalSlotAudio12k) {
      return this.digitalSlotAudio12k;
    }

    this.digitalSlotKey = key;
    const elapsedSec = (nowMs - slotId * periodMs) / 1000;
    this.digitalSlotPos12k = Math.max(0, elapsedSec * 12_000);
    const len12k = Math.round((periodMs / 1000) * 12_000);
    const buf = new Float32Array(len12k);

    const mixAt = (audio: Float32Array, offsetSec: number, gain: number) => {
      const start = Math.round(offsetSec * 12_000);
      for (let i = 0; i < audio.length; i++) {
        const idx = start + i;
        if (idx >= 0 && idx < buf.length) buf[idx] += audio[i] * gain;
      }
    };

    try {
      if (mode === 'FT8') {
        const sets = [
          [
            { msg: 'CQ FP8DX GN16', freq: 1020, dt: 0.5, gain: 0.36 },
            { msg: 'VO1HP W1AW FN31', freq: 1580, dt: 0.6, gain: 0.28 },
            { msg: 'F4ABC K1JT -09', freq: 2140, dt: 0.75, gain: 0.24 },
          ],
          [
            { msg: 'VE1XYZ FP8DX R-11', freq: 1020, dt: 0.5, gain: 0.34 },
            { msg: 'CQ DX EA8BM IL18', freq: 1760, dt: 0.55, gain: 0.26 },
            { msg: 'F6KOP VO1HP RR73', freq: 2310, dt: 0.7, gain: 0.22 },
          ],
        ];
        const chosen = sets[Math.abs(slotId) % sets.length];
        for (const tx of chosen) {
          mixAt(encodeFT8(tx.msg, { sampleRate: 12_000, baseFrequency: tx.freq }), tx.dt, tx.gain);
        }
      } else if (mode === 'FT4') {
        const sets = [
          [
            { msg: 'CQ TEST VE9AA FN75', freq: 1180, dt: 0.4, gain: 0.36 },
            { msg: 'K2M FP8DX R-04', freq: 1840, dt: 0.5, gain: 0.28 },
          ],
          [
            { msg: 'N1MM VA2WA 73', freq: 1320, dt: 0.45, gain: 0.32 },
            { msg: 'CQ FP8DX GN16', freq: 2050, dt: 0.55, gain: 0.3 },
          ],
        ];
        const chosen = sets[Math.abs(slotId) % sets.length];
        for (const tx of chosen) {
          mixAt(encodeFT4(tx.msg, { sampleRate: 12_000, baseFrequency: tx.freq }), tx.dt, tx.gain);
        }
      } else {
        const w1 = encodeWsprAudio('FP8DX', 'GN16', 37, {
          sampleRate: 12_000,
          baseFrequencyHz: 1472,
          startOffsetSec: 1.0,
          totalDurationSec: 114,
          amplitude: 0.34,
        });
        const w2 = encodeWsprAudio('VO1HP', 'GN37', 33, {
          sampleRate: 12_000,
          baseFrequencyHz: 1546,
          startOffsetSec: 1.5,
          totalDurationSec: 114,
          amplitude: 0.24,
        });
        mixAt(w1, 0, 1);
        mixAt(w2, 0, 1);
      }
    } catch {
      // Fallback silent buffer if encoder throws on unexpected call
    }

    this.digitalSlotAudio12k = buf;
    return buf;
  }

  generateBlock(
    numIq: number,
    sampleRateHz: number,
    centerFreqHz: number,
    mode: DemodMode,
    nowMsOverride?: number
  ): Float32Array {
    const out = new Float32Array(numIq * 2);
    const nowMs = nowMsOverride ?? Date.now();
    const nativeDigitalBuf = this.ensureDigitalSlotAudio(mode, nowMs);
    const digitalStep12k = 12_000 / sampleRateHz;

    // Determine visible band signals relative to centerFreqHz
    const halfBw = sampleRateHz * 0.5;
    const isNearFm = mode === 'WFM' || (centerFreqHz >= 87_000_000 && centerFreqHz <= 108_500_000);
    const isNearAdsb = mode === 'ADSB' || Math.abs(centerFreqHz - 1_090_000_000) < halfBw;
    const isNearAprs =
      mode === 'APRS' ||
      Math.abs(centerFreqHz - 144_390_000) < halfBw ||
      Math.abs(centerFreqHz - 144_800_000) < halfBw;
    const isNear433 =
      mode === 'OOK433' ||
      mode === 'TPMS' ||
      mode === 'AMR' ||
      Math.abs(centerFreqHz - 433_920_000) < halfBw;
    const isNearAis = mode === 'AIS' || Math.abs(centerFreqHz - 161_975_000) < halfBw;
    const isNearWefax = mode === 'WEFAX';
    const isNearSstv = mode === 'SSTV';
    const isNearApt = mode === 'APT';
    const isNearHell = mode === 'HELL';
    const isNearRtty = mode === 'RTTY' || mode === 'JTTY' || mode === 'NAVTEX';
    const isNearRos = mode === 'ROS';
    const isNearSat = mode === 'LRPT' || mode === 'HRPT' || mode === 'IRIDIUM';
    const isNearPocsag = mode === 'POCSAG' || mode === 'FLEX';
    const isNearDsc = mode === 'DSC' || mode === 'INMARSAT';
    const isNearAcars = mode === 'ACARS' || mode === 'VDL2' || mode === 'HFDL';
    const isNearUtility =
      mode === 'VARA' ||
      mode === 'PACTOR' ||
      mode === 'ARDOP' ||
      mode === 'WINMOR' ||
      mode === 'STANAG' ||
      mode === 'ALE' ||
      mode === 'DAB' ||
      mode === 'DRM';
    const isNearDigital =
      mode === 'FT8' ||
      mode === 'FT4' ||
      mode === 'FT2' ||
      mode === 'JS8' ||
      mode === 'WSPR' ||
      mode === 'JT65' ||
      mode === 'JT9' ||
      mode === 'FST4' ||
      mode === 'Q65';
    const isNearKbdHf =
      mode === 'PSK31' ||
      mode === 'PSK63' ||
      mode === 'PSK125' ||
      mode === 'OLIVIA' ||
      mode === 'CONTESTIA' ||
      mode === 'DOMINOEX' ||
      mode === 'THOR' ||
      mode === 'MT63';
    const isNearCw = mode === 'CW';
    const isNearHf =
      !isNearWefax &&
      !isNearSstv &&
      !isNearHell &&
      !isNearRtty &&
      !isNearRos &&
      !isNearDigital &&
      !isNearKbdHf &&
      !isNearUtility &&
      !isNearAcars &&
      !isNearDsc &&
      !isNearCw &&
      centerFreqHz < 24_000_000;
    const isNearAviation =
      !isNearAdsb &&
      !isNearAprs &&
      !isNearAcars &&
      !isNearSat &&
      centerFreqHz >= 118_000_000 &&
      centerFreqHz <= 137_000_000;

    // Pre-schedule ADS-B DF17 PPM burst if in 1090 MHz band
    let adsbActive: Uint8Array | null = null;
    let adsbStartSample = 0;
    if (isNearAdsb) {
      this.adsbCooldown -= numIq;
      if (this.adsbCooldown <= 0) {
        this.adsbCooldown = Math.round(sampleRateHz * (0.28 + Math.random() * 0.35));
        adsbActive = this.adsbFrames[Math.floor(Math.random() * this.adsbFrames.length)];
        adsbStartSample = Math.floor(numIq * 0.2);
      }
    }

    // Pre-schedule OOK / TPMS / AMR burst
    let ookBurst = false;
    if (isNear433) {
      this.ookCooldown -= numIq;
      if (this.ookCooldown <= 0) {
        this.ookCooldown = Math.round(sampleRateHz * 1.4);
        ookBurst = true;
      }
    }

    // Pre-schedule APRS burst
    let aprsBurst = false;
    if (isNearAprs) {
      this.aprsCooldown -= numIq;
      if (this.aprsCooldown <= 0) {
        this.aprsCooldown = Math.round(sampleRateHz * 2.2);
        aprsBurst = true;
      }
    }

    // Pre-schedule real 9600 bps GMSK AIS burst (fits cleanly within 40 ms block)
    let aisActive: { nrzi: number[]; freqHz: number } | null = null;
    if (isNearAis) {
      this.aisCooldown -= numIq;
      if (this.aisCooldown <= 0) {
        this.aisCooldown = Math.round(sampleRateHz * 1.1);
        aisActive = this.aisBursts[this.aisBurstIdx % this.aisBursts.length];
        this.aisBurstIdx++;
      }
    }

    const dt = 1 / sampleRateHz;

    for (let i = 0; i < numIq; i++) {
      // Thermal RF noise floor (~ -88 dBFS)
      let re = (Math.random() - 0.5) * 0.018;
      let im = (Math.random() - 0.5) * 0.018;

      if (isNearFm) {
        // FM stations around 99.9 MHz, 99.3 MHz, 100.5 MHz
        const stations = [
          { f: 99_900_000, amp: 0.42, chord: [261.6, 329.6, 392.0] },
          { f: 99_300_000, amp: 0.28, chord: [220.0, 277.2, 329.6] },
          { f: 100_550_000, amp: 0.31, chord: [293.7, 370.0, 440.0] },
        ];
        for (const st of stations) {
          const offset = st.f - centerFreqHz;
          if (Math.abs(offset) < halfBw * 0.9) {
            const t = this.modPhase;
            const audio =
              0.4 * Math.sin(2 * Math.PI * st.chord[0] * t) +
              0.3 * Math.sin(2 * Math.PI * st.chord[1] * t) +
              0.2 * Math.sin(2 * Math.PI * st.chord[2] * t);
            const fmPhase = 2 * Math.PI * offset * (this.phase + i * dt) + 2.4 * audio;
            re += st.amp * Math.cos(fmPhase);
            im += st.amp * Math.sin(fmPhase);
          }
        }
      } else if (isNearAviation) {
        // Aviation AM carrier with modulated voice-like tone bursts
        const offset = 120_850_000 - centerFreqHz;
        if (Math.abs(offset) < halfBw * 0.9) {
          const t = this.modPhase;
          const gate = Math.sin(2 * Math.PI * 0.25 * t) > -0.2 ? 1 : 0.05;
          const voice =
            gate *
            (0.45 * Math.sin(2 * Math.PI * 440 * t) +
              0.3 * Math.sin(2 * Math.PI * 880 * t) +
              0.15 * Math.sin(2 * Math.PI * 1320 * t));
          const env = 0.28 * (1 + 0.65 * voice);
          const phi = 2 * Math.PI * offset * (this.phase + i * dt);
          re += env * Math.cos(phi);
          im += env * Math.sin(phi);
        }
      } else if (isNearWefax) {
        // Real USB WEFAX: 0.45s 300 Hz start tone -> 0.45s phasing -> 1500-2300 Hz weather chart
        const linesPerSec = 2.0;
        const posInChart = this.wefaxLineFloat;
        let toneHz = 1900;
        if (posInChart < 0.9) {
          // 300 Hz start tone (alternating 1500/2300 Hz at 300 Hz)
          toneHz = Math.sin(2 * Math.PI * 300 * this.modPhase) >= 0 ? 2300 : 1500;
        } else if (posInChart < 1.8) {
          // Phasing lines (95% white 2300 Hz, 5% black 1500 Hz sync pulse)
          const colFrac = posInChart - Math.floor(posInChart);
          toneHz = colFrac < 0.05 ? 1500 : 2300;
        } else {
          const row = Math.floor(posInChart - 1.8) % this.wefaxChart.height;
          const colFrac = posInChart - Math.floor(posInChart);
          const col = Math.min(
            this.wefaxChart.width - 1,
            Math.floor(colFrac * this.wefaxChart.width)
          );
          const lum = this.wefaxChart.pixels[row * this.wefaxChart.width + col];
          toneHz = 1500 + (lum / 255) * 800;
        }
        this.wefaxPhase += 2 * Math.PI * toneHz * dt;
        if (this.wefaxPhase > Math.PI * 2) this.wefaxPhase -= Math.PI * 2;
        this.wefaxLineFloat += linesPerSec * dt;
        if (this.wefaxLineFloat >= this.wefaxChart.height + 1.8) {
          this.wefaxLineFloat = 0;
        }
        re += 0.38 * Math.cos(this.wefaxPhase);
        im += 0.38 * Math.sin(this.wefaxPhase);
      } else if (isNearSstv) {
        // Real SSTV: 0.35s 1900 Hz VIS leader + 1200 Hz VIS start -> 240 color lines with 1200 Hz sync
        const lineTimeSec = 0.15;
        this.sstvLinePos += dt / lineTimeSec;
        const framePos = this.sstvLinePos % 244;
        let toneHz = 1900;
        if (framePos < 2.4) {
          toneHz = 1900; // VIS Leader tone
        } else if (framePos < 3.0) {
          toneHz = 1200; // VIS Start / Sync pulse
        } else {
          const lineFrac = framePos - Math.floor(framePos);
          const row = Math.floor(framePos - 3) % 240;
          if (lineFrac < 0.04) {
            toneHz = 1200; // Sync pulse
          } else {
            const band = Math.floor(((lineFrac - 0.04) / 0.96) * 8);
            const wave = 0.5 + 0.5 * Math.sin(row * 0.12 + band * 0.8);
            toneHz = row < 28 ? (band % 2 === 0 ? 2250 : 1650) : 1550 + wave * 700;
          }
        }
        this.sstvPhase += 2 * Math.PI * toneHz * dt;
        if (this.sstvPhase > Math.PI * 2) this.sstvPhase -= Math.PI * 2;
        re += 0.36 * Math.cos(this.sstvPhase);
        im += 0.36 * Math.sin(this.sstvPhase);
      } else if (isNearApt) {
        // Real NOAA APT 137 MHz FM with 2400 Hz AM subcarrier (2 lines/sec)
        const linesPerSec = 2.0;
        const row = Math.floor(this.aptLinePos) % this.wefaxChart.height;
        const colFrac = this.aptLinePos - Math.floor(this.aptLinePos);
        const col = Math.min(this.wefaxChart.width - 1, Math.floor(colFrac * this.wefaxChart.width));
        const pix = this.wefaxChart.pixels[row * this.wefaxChart.width + col];
        const amp = 0.15 + 0.85 * (1 - pix / 255);
        this.aptLinePos += linesPerSec * dt;
        this.aptPhase += 2 * Math.PI * 2400 * dt;
        if (this.aptPhase > Math.PI * 2) this.aptPhase -= Math.PI * 2;
        const fmMod = 1.6 * amp * Math.sin(this.aptPhase);
        re += 0.36 * Math.cos(fmMod);
        im += 0.36 * Math.sin(fmMod);
      } else if (isNearHell) {
        // Feld-Hell 980 Hz keyed pixels at 122.5 px/sec
        const samplesPerPx = sampleRateHz / 122.5;
        this.hellSampleAcc++;
        if (this.hellSampleAcc >= samplesPerPx) {
          this.hellSampleAcc -= samplesPerPx;
          this.hellIdx = (this.hellIdx + 1) % this.hellPixels.length;
        }
        if (this.hellPixels[this.hellIdx]) {
          const phi = 2 * Math.PI * 980 * (this.phase + i * dt);
          re += 0.42 * Math.cos(phi);
          im += 0.42 * Math.sin(phi);
        }
      } else if (isNearRtty) {
        // Real ITA2 Baudot FSK 170 Hz shift (1275 Hz Mark / 1445 Hz Space)
        const bits = mode === 'NAVTEX' ? this.navtexBits : this.rttyBits;
        const baud = mode === 'NAVTEX' ? 100 : mode === 'JTTY' ? 50 : 45.45;
        const samplesPerBit = sampleRateHz / baud;
        this.rttyBitTimer++;
        if (this.rttyBitTimer >= samplesPerBit) {
          this.rttyBitTimer -= samplesPerBit;
          this.rttyBitIdx = (this.rttyBitIdx + 1) % bits.length;
        }
        const toneHz = bits[this.rttyBitIdx] ? 1275 : 1445;
        this.rttyPhase += 2 * Math.PI * toneHz * dt;
        if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
        re += 0.36 * Math.cos(this.rttyPhase);
        im += 0.36 * Math.sin(this.rttyPhase);
      } else if (isNearRos) {
        // ROS 144-tone MFSK FHSS hopping between 550 and 2150 Hz USB at ~8 baud
        const symIdx = Math.floor(this.modPhase * 8);
        const fTone = 550 + (((symIdx * 37 + 19) % 32) * 50);
        this.rttyPhase += 2 * Math.PI * fTone * dt;
        if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
        re += 0.36 * Math.cos(this.rttyPhase);
        im += 0.36 * Math.sin(this.rttyPhase);
      } else if (isNearSat) {
        // Meteor-M LRPT QPSK (72 ksps), HRPT BPSK, or Iridium TDMA QPSK bursts
        const symRate = mode === 'LRPT' ? 72_000 : mode === 'IRIDIUM' ? 25_000 : 120_000;
        this.satBitFloat += symRate * dt;
        const symIdx = Math.floor(this.satBitFloat);
        const step = mode === 'HRPT' ? 1 : 2;
        const bIdx = (symIdx * step) % this.satBits.length;
        const bNext = (bIdx + 1) % this.satBits.length;
        const sI = this.satBits[bIdx] ? 0.707 : -0.707;
        const sQ = mode === 'HRPT' ? 0 : this.satBits[bNext] ? 0.707 : -0.707;
        let gate = 1;
        if (mode === 'IRIDIUM') {
          const cycle = this.modPhase % 1.2;
          gate = cycle < 0.25 ? 1 : 0.04;
        }
        const carrierPhi = 2 * Math.PI * 400 * (this.phase + i * dt);
        const c = Math.cos(carrierPhi);
        const s = Math.sin(carrierPhi);
        re += gate * 0.42 * (sI * c - sQ * s);
        im += gate * 0.42 * (sI * s + sQ * c);
      } else if (isNearPocsag) {
        // Real 1200 bps FM baseband POCSAG / FLEX pager burst
        const baud = mode === 'FLEX' ? 1600 : 1200;
        this.pocsagBitFloat += baud * dt;
        const idx = Math.floor(this.pocsagBitFloat) % (this.pocsagBits.length + 180);
        const sym = idx < this.pocsagBits.length ? (this.pocsagBits[idx] ? 1 : -1) : 0;
        this.rttyPhase += 2 * Math.PI * (sym * 4500) * dt;
        if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
        if (this.rttyPhase < -Math.PI * 2) this.rttyPhase += Math.PI * 2;
        re += 0.44 * Math.cos(this.rttyPhase);
        im += 0.44 * Math.sin(this.rttyPhase);
      } else if (isNearAcars) {
        if (mode === 'ACARS') {
          // Real AM-modulated 2400 bps MSK ARINC 618 burst with realistic silent gaps
          if (this.acarsGapSamples > 0) {
            this.acarsGapSamples--;
          } else {
            const burst = this.acarsBursts[this.acarsBurstIdx % this.acarsBursts.length];
            const bIdx = Math.floor(this.acarsBitFloat);
            if (bIdx < burst.length) {
              const toneHz = burst[bIdx] ? 2400 : 1200;
              this.acarsTonePhase += 2 * Math.PI * toneHz * dt;
              if (this.acarsTonePhase > Math.PI * 2) this.acarsTonePhase -= Math.PI * 2;
              const env = 0.44 * (1 + 0.72 * Math.sin(this.acarsTonePhase));
              re += env;
              this.acarsBitFloat += 2400 * dt;
            } else {
              this.acarsBitFloat = 0;
              this.acarsBurstIdx++;
              this.acarsGapSamples = Math.round(sampleRateHz * 1.6);
            }
          }
        } else {
          // VDL2 / HFDL 1200 / 2400 Hz burst
          const bit = Math.floor(this.modPhase * 2400) & 1 ? ((Math.floor(this.modPhase * 17) & 3) === 0 ? 1 : 0) : 1;
          const toneHz = bit ? 1200 : 2400;
          const mod = 0.55 * Math.sin(2 * Math.PI * toneHz * this.modPhase);
          re += 0.35 * (1 + mod);
          im += 0.08 * mod;
        }
      } else if (isNearDsc) {
        if (mode === 'DSC') {
          const isHfDsc = centerFreqHz < 30_000_000;
          if (this.dscGapSamples > 0) {
            this.dscGapSamples--;
          } else {
            const burst = this.dscBursts[this.dscBurstIdx % this.dscBursts.length];
            const bIdx = Math.floor(this.dscBitFloat);
            if (bIdx < burst.length) {
              const bit = burst[bIdx];
              if (isHfDsc) {
                const shiftHz = bit ? -85 : 85;
                this.rttyPhase += 2 * Math.PI * shiftHz * dt;
                if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
                if (this.rttyPhase < -Math.PI * 2) this.rttyPhase += Math.PI * 2;
                re += 0.44 * Math.cos(this.rttyPhase);
                im += 0.44 * Math.sin(this.rttyPhase);
                this.dscBitFloat += 100 * dt;
              } else {
                const toneHz = bit ? 1300 : 2100;
                this.dscTonePhase += 2 * Math.PI * toneHz * dt;
                if (this.dscTonePhase > Math.PI * 2) this.dscTonePhase -= Math.PI * 2;
                const instFreq = 2600 * Math.sin(this.dscTonePhase);
                this.rttyPhase += 2 * Math.PI * instFreq * dt;
                if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
                if (this.rttyPhase < -Math.PI * 2) this.rttyPhase += Math.PI * 2;
                re += 0.44 * Math.cos(this.rttyPhase);
                im += 0.44 * Math.sin(this.rttyPhase);
                this.dscBitFloat += 1200 * dt;
              }
            } else {
              this.dscBitFloat = 0;
              this.dscBurstIdx++;
              this.dscGapSamples = Math.round(sampleRateHz * 1.8);
            }
          }
        } else {
          // Inmarsat EGC / AERO 1200 bps BPSK burst
          const bit = ((Math.floor(this.modPhase * 1200) * 13) % 5) < 2;
          const phi = (bit ? 0 : Math.PI) + 2 * Math.PI * 400 * (this.phase + i * dt);
          re += 0.36 * Math.cos(phi);
          im += 0.36 * Math.sin(phi);
        }
      } else if (isNearUtility) {
        // Multi-carrier OFDM (VARA/DRM/DAB) or ALE 8-FSK (750..2500 Hz)
        if (mode === 'ALE') {
          const aleTones = [750, 1000, 1250, 1500, 1750, 2000, 2250, 2500];
          const toneHz = aleTones[Math.floor(this.modPhase * 125) % aleTones.length];
          const phi = 2 * Math.PI * toneHz * (this.phase + i * dt);
          re += 0.35 * Math.cos(phi);
          im += 0.35 * Math.sin(phi);
        } else {
          for (let c = 0; c < 6; c++) {
            const fTone = 700 + c * 310 + ((Math.floor(this.modPhase * 8) + c) % 3) * 40;
            const phi = 2 * Math.PI * fTone * (this.phase + i * dt);
            re += 0.12 * Math.cos(phi);
            im += 0.12 * Math.sin(phi);
          }
        }
      } else if (isNearDigital) {
        if (nativeDigitalBuf) {
          const p = this.digitalSlotPos12k;
          const idx0 = Math.floor(p);
          const frac = p - idx0;
          const s0 = idx0 >= 0 && idx0 < nativeDigitalBuf.length ? nativeDigitalBuf[idx0] : 0;
          const s1 = idx0 + 1 >= 0 && idx0 + 1 < nativeDigitalBuf.length ? nativeDigitalBuf[idx0 + 1] : 0;
          const audioSample = s0 + (s1 - s0) * frac;
          this.digitalSlotPos12k += digitalStep12k;
          re += 0.65 * audioSample;
        } else {
          const tones = [750, 1200, 1750, 2250];
          const hopIdx = Math.floor(this.modPhase * (mode === 'FT2' ? 18 : 6.25));
          for (let k = 0; k < tones.length; k++) {
            const fTone = tones[k] + ((hopIdx * (k + 3)) % 8) * 6.25;
            const phi = 2 * Math.PI * fTone * (this.phase + i * dt);
            re += 0.16 * Math.cos(phi);
            im += 0.16 * Math.sin(phi);
          }
        }
      } else if (isNearKbdHf) {
        // Real Varicode BPSK for PSK31/63/125 and MFSK tones for Olivia/Contestia/DominoEX/Thor/MT63
        const isPsk = mode === 'PSK31' || mode === 'PSK63' || mode === 'PSK125';
        if (isPsk) {
          const baud = mode === 'PSK125' ? 125 : mode === 'PSK63' ? 62.5 : 31.25;
          this.pskTimer += baud * dt;
          if (this.pskTimer >= 1) {
            this.pskTimer -= 1;
            const bit = this.pskVaricodeBits[this.pskIdx % this.pskVaricodeBits.length];
            this.pskIdx++;
            if (bit === 0) this.pskSign = -this.pskSign;
          }
          const phi = 2 * Math.PI * 1500 * (this.phase + i * dt);
          re += this.pskSign * 0.36 * Math.cos(phi);
          im += this.pskSign * 0.36 * Math.sin(phi);
        } else {
          const fTone = 1000 + ((Math.floor(this.modPhase * 12) % 8) * 125);
          const phi = 2 * Math.PI * fTone * (this.phase + i * dt);
          re += 0.34 * Math.cos(phi);
          im += 0.34 * Math.sin(phi);
        }
      } else if (isNearCw) {
        // Real Morse CW beacon centered at tuned frequency
        const env = this.morseSeq[this.cwSampleIdx % this.morseSeq.length];
        this.cwSampleIdx++;
        const phi = 2 * Math.PI * 50 * (this.phase + i * dt);
        re += env * 0.36 * Math.cos(phi);
        im += env * 0.36 * Math.sin(phi);
      } else if (isNearHf) {
        // HF SSB & SW carriers
        const offset = 1200;
        const t = this.modPhase;
        const mod = 0.5 + 0.4 * Math.sin(2 * Math.PI * 520 * t) * Math.sin(2 * Math.PI * 2.5 * t);
        const phi = 2 * Math.PI * (mode === 'LSB' ? -offset : offset) * (this.phase + i * dt);
        re += 0.28 * mod * Math.cos(phi);
        im += 0.28 * mod * Math.sin(phi);
      } else if (isNearAdsb && adsbActive) {
        // Real Mode-S DF17 PPM frame at 1090 MHz
        const samplesPerUs = sampleRateHz / 1_000_000;
        const relSample = i - adsbStartSample;
        if (relSample >= 0) {
          const us = relSample / samplesPerUs;
          let pulse = 0;
          if (us < 8.0) {
            if (
              (us >= 0 && us < 0.5) ||
              (us >= 1.0 && us < 1.5) ||
              (us >= 3.5 && us < 4.0) ||
              (us >= 4.5 && us < 5.0)
            ) {
              pulse = 0.65;
            }
          } else if (us < 120.0) {
            const bitIdx = Math.floor(us - 8.0);
            if (bitIdx < 112) {
              const bit = (adsbActive[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              const inFirstHalf = us - 8.0 - bitIdx < 0.5;
              if ((bit === 1 && inFirstHalf) || (bit === 0 && !inFirstHalf)) {
                pulse = 0.65;
              }
            }
          }
          if (pulse > 0) {
            const offset = 1_090_000_000 - centerFreqHz;
            const phi = 2 * Math.PI * offset * (this.phase + i * dt);
            re += pulse * Math.cos(phi);
            im += pulse * Math.sin(phi);
          }
        }
      } else if (isNear433 && ookBurst) {
        // OOK / TPMS / AMR pulse train
        const bitPos = Math.floor((i / sampleRateHz) * 2000);
        if (bitPos < 44 && (bitPos % 2 === 0 || (bitPos * 7) % 3 === 0)) {
          const phi = 2 * Math.PI * 10_000 * (this.phase + i * dt);
          re += 0.55 * Math.cos(phi);
          im += 0.55 * Math.sin(phi);
        }
      } else if (isNearAprs && aprsBurst) {
        // Bell 202 AFSK 1200 baud packet modulated at tuned center frequency
        const bitIdx = Math.floor((i / sampleRateHz) * 1200);
        if (bitIdx < this.aprsBits.length) {
          const toneHz = this.aprsBits[bitIdx] ? 1200 : 2200;
          const afsk = Math.sin(2 * Math.PI * toneHz * this.modPhase);
          const phi = 2.8 * afsk;
          re += 0.42 * Math.cos(phi);
          im += 0.42 * Math.sin(phi);
        }
      } else if (isNearAis) {
        if (aisActive) {
          const bitFloat = ((i - 120) / sampleRateHz) * 9600;
          const bitIdx = Math.floor(bitFloat);
          if (bitFloat >= 0 && bitIdx < aisActive.nrzi.length) {
            const sym = aisActive.nrzi[bitIdx] ? 1 : -1;
            const offset = aisActive.freqHz - centerFreqHz;
            const instFreq = offset + sym * 2400;
            this.rttyPhase += 2 * Math.PI * instFreq * dt;
            if (this.rttyPhase > Math.PI * 2) this.rttyPhase -= Math.PI * 2;
            if (this.rttyPhase < -Math.PI * 2) this.rttyPhase += Math.PI * 2;
            re += 0.46 * Math.cos(this.rttyPhase);
            im += 0.46 * Math.sin(this.rttyPhase);
          }
        }
      } else {
        // Generic carrier + FM beacon so every preset has a clean observable signal
        const phi = 2 * Math.PI * 15_000 * (this.phase + i * dt) + 1.2 * Math.sin(2 * Math.PI * 550 * this.modPhase);
        re += 0.25 * Math.cos(phi);
        im += 0.25 * Math.sin(phi);
      }

      out[i * 2] = Math.max(-1, Math.min(1, re));
      out[i * 2 + 1] = Math.max(-1, Math.min(1, im));
      this.modPhase += dt;
    }

    this.phase += numIq * dt;
    if (this.phase > 1000) this.phase -= 1000;
    if (this.modPhase > 1000) this.modPhase -= 1000;
    return out;
  }
}

/**
 * Parses `.cu8` (unsigned 8-bit RTL-SDR raw I/Q) or stereo 16-bit `.wav` I/Q files
 */
export async function loadIqFile(file: File): Promise<{ samples: Float32Array; sampleRateHz: number }> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // Check RIFF/WAVE header
  if (
    bytes.length > 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    const view = new DataView(buf);
    const sampleRateHz = view.getUint32(24, true);
    const bitsPerSample = view.getUint16(34, true);
    if (bitsPerSample === 16) {
      const count = ((bytes.length - 44) / 4) | 0;
      const samples = new Float32Array(count * 2);
      for (let i = 0; i < count * 2; i++) {
        samples[i] = view.getInt16(44 + i * 2, true) / 32768;
      }
      return { samples, sampleRateHz };
    }
    if (bitsPerSample === 8) {
      const samples = new Float32Array(bytes.length - 44);
      for (let i = 0; i < samples.length; i++) {
        samples[i] = (bytes[44 + i] - 127.5) / 127.5;
      }
      return { samples, sampleRateHz };
    }
  }

  // Raw .cu8 / .raw unsigned 8-bit I/Q
  const samples = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    samples[i] = (bytes[i] - 127.5) / 127.5;
  }
  return { samples, sampleRateHz: 2_048_000 };
}

function buildMorseEnvelope(text: string, wpm: number, sampleRate: number): Float32Array {
  const table: Record<string, string> = {
    A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.',
    G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..',
    M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.',
    S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
    Y: '-.--', Z: '--..', '0': '-----', '4': '....-',
  };
  const ditSamples = Math.round((1.2 / wpm) * sampleRate);
  const segments: number[] = [];
  const push = (val: number, count: number) => {
    for (let i = 0; i < count; i++) segments.push(val);
  };

  for (const ch of text.toUpperCase()) {
    if (ch === ' ') {
      push(0, ditSamples * 4);
      continue;
    }
    const code = table[ch];
    if (!code) continue;
    for (let i = 0; i < code.length; i++) {
      push(1, code[i] === '-' ? ditSamples * 3 : ditSamples);
      push(0, ditSamples);
    }
    push(0, ditSamples * 2);
  }
  return new Float32Array(segments);
}

function encodeCpr(lat: number, lon: number, odd: boolean): { latCpr: number; lonCpr: number } {
  const nz = 15;
  const dLat = 360 / (4 * nz - (odd ? 1 : 0));
  const latNorm = (((lat % dLat) + dLat) % dLat) / dLat;
  const latCpr = Math.floor(latNorm * 131072 + 0.5) & 0x1ffff;

  const absLat = Math.abs(lat);
  const a = 1 - Math.cos(Math.PI / (2 * nz));
  const b = Math.cos((Math.PI / 180) * absLat);
  const nl = Math.max(1, Math.floor((2 * Math.PI) / Math.acos(1 - a / (b * b))) - (odd ? 1 : 0));
  const dLon = 360 / nl;
  const lonNorm = (((lon % dLon) + dLon) % dLon) / dLon;
  const lonCpr = Math.floor(lonNorm * 131072 + 0.5) & 0x1ffff;
  return { latCpr, lonCpr };
}

function buildSampleAdsbFrames(): Uint8Array[] {
  const charset = '#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######';
  const makeFrame = (icaoHex: string, callsign: string, altFt: number, lat: number, lon: number) => {
    const icao = parseInt(icaoHex, 16);
    // Callsign DF17 TC=4
    const f1 = new Uint8Array(14);
    f1[0] = (17 << 3) | 5;
    f1[1] = (icao >> 16) & 0xff;
    f1[2] = (icao >> 8) & 0xff;
    f1[3] = icao & 0xff;
    f1[4] = 4 << 3;
    const cs = callsign.padEnd(8, ' ').slice(0, 8);
    const codes = Array.from(cs).map((c) => Math.max(0, charset.indexOf(c)));
    f1[5] = ((codes[0] & 0x3f) << 2) | ((codes[1] >> 4) & 0x03);
    f1[6] = ((codes[1] & 0x0f) << 4) | ((codes[2] >> 2) & 0x0f);
    f1[7] = ((codes[2] & 0x03) << 6) | (codes[3] & 0x3f);
    f1[8] = ((codes[4] & 0x3f) << 2) | ((codes[5] >> 4) & 0x03);
    f1[9] = ((codes[5] & 0x0f) << 4) | ((codes[6] >> 2) & 0x0f);
    f1[10] = ((codes[6] & 0x03) << 6) | (codes[7] & 0x3f);
    const crc1 = computeModeSCrc24(f1);
    f1[11] = (crc1 >> 16) & 0xff;
    f1[12] = (crc1 >> 8) & 0xff;
    f1[13] = crc1 & 0xff;

    const makePosFrame = (odd: boolean) => {
      const f = new Uint8Array(14);
      f[0] = (17 << 3) | 5;
      f[1] = f1[1];
      f[2] = f1[2];
      f[3] = f1[3];
      f[4] = 11 << 3;
      const n = Math.max(0, Math.round((altFt + 1000) / 25));
      const alt12 = ((n & 0x7f0) << 1) | 0x10 | (n & 0x0f);
      const { latCpr, lonCpr } = encodeCpr(lat, lon, odd);
      f[5] = (alt12 >> 4) & 0xff;
      f[6] = ((alt12 & 0x0f) << 4) | (odd ? 0x04 : 0x00) | ((latCpr >> 15) & 0x03);
      f[7] = (latCpr >> 7) & 0xff;
      f[8] = ((latCpr & 0x7f) << 1) | ((lonCpr >> 16) & 0x01);
      f[9] = (lonCpr >> 8) & 0xff;
      f[10] = lonCpr & 0xff;
      const crc = computeModeSCrc24(f);
      f[11] = (crc >> 16) & 0xff;
      f[12] = (crc >> 8) & 0xff;
      f[13] = crc & 0xff;
      return f;
    };

    return [f1, makePosFrame(false), makePosFrame(true)];
  };

  return [
    ...makeFrame('394A01', 'AFR022', 36000, 46.92, -55.85),
    ...makeFrame('4008B2', 'BAW178', 35000, 46.64, -56.45),
    ...makeFrame('C01742', 'ACA872', 34000, 47.18, -56.28),
    ...makeFrame('A4B210', 'DAL040', 38000, 46.48, -55.52),
  ];
}

function buildSampleAprsFrameBits(): number[] {
  // Build valid HDLC NRZI bit stream for FP81301-9 -> APOC01 at GN16vs Saint-Pierre-et-Miquelon
  const encodeCall = (call: string, ssid: number, last: boolean) => {
    const padded = call.padEnd(6, ' ').slice(0, 6);
    const out: number[] = [];
    for (const c of padded) out.push(c.charCodeAt(0) << 1);
    out.push(((ssid & 0x0f) << 1) | 0x60 | (last ? 1 : 0));
    return out;
  };

  const payload = '!4646.50N/05610.68W>FP81301 GN16vs St-Pierre';
  const frameBytes = [
    ...encodeCall('APOC01', 0, false),
    ...encodeCall('FP8130', 9, true),
    0x03,
    0xf0,
    ...Array.from(payload).map((c) => c.charCodeAt(0)),
    0x00,
    0x00,
  ];

  const bits: number[] = [];
  const pushFlag = () => {
    const f = [0, 1, 1, 1, 1, 1, 1, 0];
    bits.push(...f);
  };
  for (let i = 0; i < 6; i++) pushFlag();

  let ones = 0;
  for (const byte of frameBytes) {
    for (let b = 0; b < 8; b++) {
      const bit = (byte >> b) & 1;
      bits.push(bit);
      if (bit === 1) {
        ones++;
        if (ones === 5) {
          bits.push(0); // bit stuffing
          ones = 0;
        }
      } else {
        ones = 0;
      }
    }
  }
  pushFlag();

  // NRZI encode (0 -> toggle, 1 -> keep)
  const nrzi: number[] = [];
  let state = 1;
  for (const bit of bits) {
    if (bit === 0) state = 1 - state;
    nrzi.push(state);
  }
  return nrzi;
}

function buildWefaxChartRaster(width: number, height: number): {
  width: number;
  height: number;
  pixels: Uint8Array;
} {
  const pixels = new Uint8Array(width * height);
  pixels.fill(245); // White paper background

  const drawPixel = (x: number, y: number, val = 15) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi >= 0 && xi < width && yi >= 0 && yi < height) {
      pixels[yi * width + xi] = val;
    }
  };

  const drawLine = (x0: number, y0: number, x1: number, y1: number, val = 20) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) {
      drawPixel(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, val);
    }
  };

  // Phasing black bar on left edge (standard WEFAX border)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < 18; x++) drawPixel(x, y, 10);
  }

  // Lat/Lon grid lines
  for (let x = 50; x < width - 20; x += 65) {
    for (let y = 26; y < height - 10; y += 3) drawPixel(x, y, 175);
  }
  for (let y = 30; y < height - 10; y += 45) {
    for (let x = 22; x < width - 10; x += 3) drawPixel(x, y, 175);
  }

  // Header box
  drawLine(24, 22, width - 16, 22, 15);
  drawLine(24, 4, width - 16, 4, 15);
  for (let x = 34; x < 310; x += 8) {
    drawLine(x, 9, x + 5, 9, 25);
    drawLine(x, 14, x + 3, 14, 25);
  }

  // Simplified Western Europe coastline contour (Ireland/UK/France/Iberia)
  const uk: [number, number][] = [
    [185, 55], [202, 58], [210, 82], [220, 102], [190, 108], [176, 94], [185, 55],
  ];
  for (let i = 0; i < uk.length - 1; i++) {
    drawLine(uk[i][0], uk[i][1], uk[i + 1][0], uk[i + 1][1], 55);
  }
  const france: [number, number][] = [
    [188, 124], [235, 114], [278, 122], [295, 152], [282, 194], [232, 202], [198, 174], [188, 124],
  ];
  for (let i = 0; i < france.length - 1; i++) {
    drawLine(france[i][0], france[i][1], france[i + 1][0], france[i + 1][1], 55);
  }

  // Concentric isobars: Low (984 hPa) over Atlantic + High (1024 hPa) over France
  for (let r = 18; r <= 88; r += 16) {
    for (let a = 0; a < 360; a += 2) {
      const rad = (a * Math.PI) / 180;
      const xL = 115 + Math.cos(rad) * r * 1.25;
      const yL = 110 + Math.sin(rad) * r * 0.85;
      drawPixel(xL, yL, 20);
      const xH = 315 + Math.cos(rad) * r * 1.3;
      const yH = 158 + Math.sin(rad) * r * 0.78;
      drawPixel(xH, yH, 30);
    }
  }

  // Cold front arc with triangles
  for (let t = 0; t <= 1; t += 0.008) {
    const x = 115 + t * 145;
    const y = 110 + Math.sin(t * 2.2) * 58 + t * 55;
    drawPixel(x, y, 5);
    drawPixel(x, y + 1, 5);
    if (Math.round(t * 100) % 12 === 0) {
      drawLine(x - 3, y, x + 3, y + 6, 5);
    }
  }

  return { width, height, pixels };
}

function buildRttyBaudotBits(text: string): number[] {
  const LTRS_MAP: Record<string, number> = {
    E: 1, A: 3, ' ': 4, S: 5, I: 6, U: 7, D: 9, R: 10, J: 11,
    N: 12, F: 13, C: 14, K: 15, T: 16, Z: 17, L: 18, W: 19,
    H: 20, Y: 21, P: 22, Q: 23, O: 24, B: 25, G: 26, M: 28,
    X: 29, V: 30,
  };
  const FIGS_MAP: Record<string, number> = {
    '3': 1, '-': 3, ' ': 4, '8': 6, '7': 7, '4': 10, '5': 16,
    '2': 19, '6': 21, '0': 22, '1': 23, '9': 24,
  };

  const bits: number[] = [];
  const pushCode = (code: number) => {
    bits.push(0); // Start bit (Space)
    for (let b = 0; b < 5; b++) bits.push((code >> b) & 1);
    bits.push(1, 1); // 1.5/2 Stop bits (Mark)
  };

  let inFigs = false;
  pushCode(0x1f); // LTRS
  for (const ch of text.toUpperCase()) {
    if (ch in LTRS_MAP) {
      if (inFigs) {
        pushCode(0x1f);
        inFigs = false;
      }
      pushCode(LTRS_MAP[ch]);
    } else if (ch in FIGS_MAP) {
      if (!inFigs) {
        pushCode(0x1b);
        inFigs = true;
      }
      pushCode(FIGS_MAP[ch]);
    }
  }
  return bits;
}

function buildHellBitmap(text: string): Uint8Array {
  // 5x7 uppercase bitmap rows packed column-major into 14-pixel vertical columns
  const FONT: Record<string, number[]> = {
    ' ': [0, 0, 0, 0],
    F: [0x7f, 0x09, 0x09, 0x01],
    P: [0x7f, 0x09, 0x09, 0x06],
    G: [0x3e, 0x41, 0x49, 0x3a],
    N: [0x7f, 0x04, 0x08, 0x7f],
    V: [0x1f, 0x20, 0x40, 0x3f],
    S: [0x46, 0x49, 0x49, 0x31],
    '0': [0x3e, 0x51, 0x49, 0x3e],
    '1': [0x42, 0x7f, 0x40, 0x00],
    '3': [0x22, 0x49, 0x49, 0x36],
    '6': [0x3c, 0x4a, 0x49, 0x30],
    '8': [0x36, 0x49, 0x49, 0x36],
  };
  const out: number[] = [];
  for (const ch of text.toUpperCase()) {
    const cols = FONT[ch] ?? [0x7f, 0x08, 0x7f, 0x00];
    for (const colBits of cols) {
      for (let r = 0; r < 14; r++) {
        const bit = r >= 3 && r < 10 ? (colBits >> (r - 3)) & 1 : 0;
        out.push(bit);
      }
    }
    for (let r = 0; r < 14; r++) out.push(0);
  }
  return new Uint8Array(out);
}

function buildSampleAisBursts(): Array<{ nrzi: number[]; freqHz: number }> {
  const AIS_CHARS = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';

  const encodePacket = (payloadBits: number[]): number[] => {
    const bytes = new Uint8Array(Math.ceil(payloadBits.length / 8));
    for (let i = 0; i < payloadBits.length; i++) {
      if (payloadBits[i]) bytes[i >> 3] |= 1 << (7 - (i & 7));
    }
    let crc = 0xffff;
    const airBits: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
      for (let b = 0; b < 8; b++) {
        const bit = (bytes[i] >> b) & 1;
        airBits.push(bit);
        const xor = (crc & 1) ^ bit;
        crc >>>= 1;
        if (xor) crc ^= 0x8408;
      }
    }
    const fcs = ~crc & 0xffff;
    const fcsBytes = [fcs & 0xff, (fcs >> 8) & 0xff];
    for (let i = 0; i < 2; i++) {
      for (let b = 0; b < 8; b++) airBits.push((fcsBytes[i] >> b) & 1);
    }

    const tx: number[] = [];
    for (let i = 0; i < 24; i++) tx.push(i & 1); // 24-bit training preamble
    const flag = [0, 1, 1, 1, 1, 1, 1, 0];
    tx.push(...flag);
    let ones = 0;
    for (const bit of airBits) {
      tx.push(bit);
      if (bit === 1) {
        ones++;
        if (ones === 5) {
          tx.push(0);
          ones = 0;
        }
      } else {
        ones = 0;
      }
    }
    tx.push(...flag);
    tx.push(0, 0, 0, 0);

    const nrzi: number[] = [];
    let lvl = 1;
    for (const b of tx) {
      if (b === 0) lvl ^= 1;
      nrzi.push(lvl);
    }
    return nrzi;
  };

  const pushBits = (arr: number[], val: number, width: number) => {
    for (let b = width - 1; b >= 0; b--) arr.push((val >> b) & 1);
  };

  const pushText = (arr: number[], str: string, len: number) => {
    const s = str.toUpperCase().padEnd(len, '@').slice(0, len);
    for (let i = 0; i < len; i++) {
      const idx = Math.max(0, AIS_CHARS.indexOf(s[i]));
      pushBits(arr, idx, 6);
    }
  };

  const makeType19 = (
    mmsi: number,
    name: string,
    shipType: number,
    sogKts: number,
    cogDeg: number,
    lat: number,
    lon: number
  ): number[] => {
    const bits: number[] = [];
    pushBits(bits, 19, 6);
    pushBits(bits, 0, 2);
    pushBits(bits, mmsi, 30);
    pushBits(bits, 0, 8);
    pushBits(bits, Math.round(sogKts * 10), 10);
    pushBits(bits, 1, 1);
    pushBits(bits, Math.round(lon * 600_000) & 0x0fffffff, 28);
    pushBits(bits, Math.round(lat * 600_000) & 0x07ffffff, 27);
    pushBits(bits, Math.round(cogDeg * 10), 12);
    pushBits(bits, Math.round(cogDeg), 9);
    pushBits(bits, 12, 6);
    pushBits(bits, 0, 4);
    pushText(bits, name, 20);
    pushBits(bits, shipType, 8);
    pushBits(bits, 20, 9);
    pushBits(bits, 15, 9);
    pushBits(bits, 4, 6);
    pushBits(bits, 4, 6);
    pushBits(bits, 1, 4);
    pushBits(bits, 0, 1);
    pushBits(bits, 0, 1);
    pushBits(bits, 0, 1);
    pushBits(bits, 0, 4);
    return encodePacket(bits);
  };

  return [
    { nrzi: makeType19(227098100, 'NORDET', 60, 17.4, 38, 46.798, -56.112), freqHz: 161_975_000 },
    { nrzi: makeType19(227098200, 'CABESTAN', 60, 16.2, 215, 46.842, -56.195), freqHz: 162_025_000 },
    { nrzi: makeType19(227145000, 'FULMAR', 35, 13.8, 142, 46.732, -56.135), freqHz: 161_975_000 },
    { nrzi: makeType19(316014580, 'ATLANTIC DAWN', 70, 14.5, 78, 46.685, -55.940), freqHz: 162_025_000 },
  ];
}

function buildPskVaricodeBits(text: string): number[] {
  const MAP: Record<string, string> = {
    ' ': '1', e: '1011', t: '101', a: '1101', o: '111', i: '1001', n: '11001',
    s: '10101', r: '11011', h: '10001', l: '10111', d: '101001', c: '11101',
    u: '1111', m: '110001', f: '111101', p: '101011', g: '110111', y: '110101',
    w: '100111', b: '100101', v: '111011', k: '101111', '0': '10110011',
    '1': '10111011', '3': '10111111', '6': '101101101', '8': '101110011',
    C: '10100101', D: '10101011', E: '11101001', F: '11110001', G: '11010001',
    K: '11100011', N: '11001101', P: '10100111', Q: '11101101', S: '10101101',
    V: '11110011',
  };
  const bits: number[] = [];
  for (let i = 0; i < 16; i++) bits.push(0); // idle carrier reversals
  for (const ch of text) {
    const code = MAP[ch] ?? '1';
    for (const bitCh of code) bits.push(bitCh === '1' ? 1 : 0);
    bits.push(0, 0);
  }
  return bits;
}

function buildSamplePocsagBits(capcodeStr: string, msgText: string): number[] {
  const bits: number[] = [];
  const pushU32 = (val: number) => {
    for (let b = 31; b >= 0; b--) bits.push((val >>> b) & 1);
  };
  // 576-bit 010101 preamble (18 words)
  for (let i = 0; i < 18; i++) pushU32(0xaaaaaaaa);
  // POCSAG Sync codeword 0x7CD215D8
  pushU32(0x7cd215d8);

  // Frame 0 Address codeword (capcode >> 3) + func=3
  const capNum = parseInt(capcodeStr, 10) || 124890;
  const addrTop = (capNum >>> 3) & 0x3ffff;
  const addrCw = ((addrTop << 13) | (3 << 11)) >>> 0;
  pushU32(addrCw);

  // Encode 7-bit LSB-first ASCII into 20-bit message codewords
  const asciiBits: number[] = [];
  for (const ch of msgText) {
    const c = ch.charCodeAt(0) & 0x7f;
    for (let b = 0; b < 7; b++) asciiBits.push((c >> b) & 1);
  }
  while (asciiBits.length % 20 !== 0) asciiBits.push(0);

  let cwCount = 1;
  for (let i = 0; i < asciiBits.length; i += 20) {
    let cw = 1 << 31; // message flag bit = 1
    for (let b = 0; b < 20; b++) {
      if (asciiBits[i + b]) cw |= 1 << (30 - b);
    }
    pushU32(cw >>> 0);
    cwCount++;
  }
  while (cwCount < 16) {
    pushU32(0x7a89c197); // Idle codeword
    cwCount++;
  }
  return bits;
}

function buildSampleSatCaduBits(): number[] {
  const bits: number[] = [];
  const pushU32 = (val: number) => {
    for (let b = 31; b >= 0; b--) bits.push((val >>> b) & 1);
  };
  // Repeat CADU frames with 0x1ACFFC1D CCSDS sync + cloud-like brightness transitions
  for (let frame = 0; frame < 4; frame++) {
    pushU32(0x1acffc1d);
    for (let w = 0; w < 64; w++) {
      const wave = Math.sin((w + frame * 16) * 0.25) > 0 ? 0xf0e0d0c0 : 0x38547290;
      pushU32(wave ^ (w * 0x01010101));
    }
  }
  return bits;
}

export function buildSampleAcarsFrameBits(spec: {
  tail: string;
  label: string;
  blockId: string;
  msn: string;
  flight: string;
  text: string;
}): number[] {
  const rawBytes: number[] = [];
  // 20-byte continuous 2400 Hz pre-key (0xFF)
  for (let i = 0; i < 20; i++) rawBytes.push(0xff);
  // ARINC 618 sync: '+' (0xAB), '*' (0x2A), SYN (0x16), SYN (0x16), SOH (0x01)
  rawBytes.push(0xab, 0x2a, 0x16, 0x16, 0x01);

  const payload: number[] = [];
  payload.push(acarsOddParityByte('2'.charCodeAt(0)));
  const tail7 = spec.tail.padStart(7, '.').slice(-7);
  for (let i = 0; i < 7; i++) payload.push(acarsOddParityByte(tail7.charCodeAt(i)));
  payload.push(acarsOddParityByte(0x15)); // NAK
  const label2 = spec.label.padEnd(2, '0').slice(0, 2);
  payload.push(acarsOddParityByte(label2.charCodeAt(0)));
  payload.push(acarsOddParityByte(label2.charCodeAt(1)));
  payload.push(acarsOddParityByte(spec.blockId.charCodeAt(0)));
  payload.push(acarsOddParityByte(0x02)); // STX
  const body = `${spec.msn.padEnd(4, '0').slice(0, 4)}${spec.flight.padEnd(6, ' ').slice(0, 6)} ${spec.text}`;
  for (let i = 0; i < body.length; i++) payload.push(acarsOddParityByte(body.charCodeAt(i)));
  payload.push(acarsOddParityByte(0x03)); // ETX (0x83)

  const crc = computeAcarsCrc16(payload);
  rawBytes.push(...payload, crc & 0xff, (crc >>> 8) & 0xff, 0xff);

  const bits: number[] = [];
  for (const b of rawBytes) {
    for (let k = 0; k < 8; k++) bits.push((b >> k) & 1);
  }
  return bits;
}

function buildSampleAcarsBursts(): number[][] {
  return [
    buildSampleAcarsFrameBits({
      tail: 'F-GSQD',
      label: 'H1',
      blockId: '1',
      msn: 'M01A',
      flight: 'AF022',
      text: 'POS N46.92 W055.85 FL360 MACH .84 WIND 285/62KT',
    }),
    buildSampleAcarsFrameBits({
      tail: 'C-GHLM',
      label: '5Z',
      blockId: '2',
      msn: 'M02B',
      flight: 'AC872',
      text: 'ATIS CYYT RWY 29 WIND 260/18KT VIS 10SM +4C',
    }),
    buildSampleAcarsFrameBits({
      tail: 'F-ORAF',
      label: 'Q0',
      blockId: '3',
      msn: 'M03A',
      flight: 'SPM401',
      text: 'LFVP APPROACH ETA 1845Z FUEL 2.4T',
    }),
  ];
}

function buildSampleDscBursts(): number[][] {
  return [
    // Individual Routine call: 227098100 -> 003160024, VHF Ch 12
    buildDscFrameBits([
      120,
      0, 31, 60, 2, 40,
      100,
      22, 70, 98, 10, 0,
      104, 126,
      9, 0, 0, 0, 0, 12,
      117,
    ]),
    // All Ships Safety announcement: 003160024 (MCTS Placentia), VHF Ch 21
    buildDscFrameBits([
      116,
      108,
      0, 31, 60, 2, 40,
      101, 126,
      9, 0, 0, 0, 0, 21,
      127,
    ]),
  ];
}
