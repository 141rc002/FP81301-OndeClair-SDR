import { DIRECT_SAMPLING_CUTOFF_HZ } from '../data/presets';

// Known RTL2832U USB IDs (Realtek, NooElec, Generic UV/HF clones)
const RTL_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x0bda }, // Realtek RTL2832U / RTL2838
  { vendorId: 0x0ccd }, // TerraTec
  { vendorId: 0x1f4d }, // G-Tek / Lifeview
  { vendorId: 0x1d19 }, // Dexatek
  { vendorId: 0x1b80 }, // Afatech / Sveon
  { vendorId: 0x185b }, // Compro
  { vendorId: 0x15f4 }, // HanfTek
];

// Exact librtlsdr USB control blocks
const USBB = 0x01;
const SYSB = 0x02;
const IICB = 0x06;

// USB, System & I2C addresses (librtlsdr.c)
const USB_SYSCTL = 0x2000;
const USB_EPA_CTL = 0x2148;
const USB_EPA_MAXPKT = 0x2158;
const DEMOD_CTL = 0x3000;
const GPO = 0x3001;
const GPOE = 0x3003;
const GPD = 0x3004;
const DEMOD_CTL_1 = 0x300b;
const EEPROM_ADDR = 0xa0;

// Default 16-tap symmetric FIR coefficients (librtlsdr fir_default)
const FIR_DEFAULT = [
  -54, -36, -41, -40, -32, -14, 14, 53,
  101, 156, 215, 273, 327, 372, 404, 421,
];

// Rafael Micro R820T / R820T2 / R828D constants (tuner_r82xx.h / tuner_r82xx.c)
const R820T_I2C_ADDR = 0x34;
const R828D_I2C_ADDR = 0x74;
const R82XX_CHECK_VAL = 0x69;
const R82XX_DEFAULT_IF_HZ = 3_570_000;
const R82XX_VER_NUM = 49; // 0x31

const R82XX_INIT_REGS = [
  0x83, 0x32, 0x75, // 05..07
  0xc0, 0x40, 0xd6, 0x6c, // 08..0b
  0xf5, 0x63, 0x75, 0x68, // 0c..0f
  0x6c, 0x83, 0x80, 0x00, // 10..13
  0x0f, 0x00, 0xc0, 0x30, // 14..17
  0x48, 0xcc, 0x60, 0x00, // 18..1b
  0x54, 0xae, 0x4a, 0xc0, // 1c..1f
];

// Exact freq_ranges[] table from osmocom/rtl-sdr tuner_r82xx.c
const R82XX_FREQ_RANGES: Array<{
  freqMhz: number;
  openD: number;
  rfMuxPloy: number;
  tfC: number;
  xtalCap20p: number;
  xtalCap10p: number;
  xtalCap0p: number;
}> = [
  { freqMhz: 0, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xdf, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 50, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xbe, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 55, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x8b, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 60, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x7b, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 65, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x69, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 70, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x58, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 75, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x44, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 80, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x44, xtalCap20p: 0x02, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 90, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x34, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 100, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x34, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 110, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x24, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 120, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x24, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 140, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x14, xtalCap20p: 0x01, xtalCap10p: 0x01, xtalCap0p: 0x00 },
  { freqMhz: 180, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x13, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 220, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x13, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 250, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x11, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 280, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 310, openD: 0x00, rfMuxPloy: 0x41, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 450, openD: 0x00, rfMuxPloy: 0x41, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 588, openD: 0x00, rfMuxPloy: 0x40, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
  { freqMhz: 650, openD: 0x00, rfMuxPloy: 0x40, tfC: 0x00, xtalCap20p: 0x00, xtalCap10p: 0x00, xtalCap0p: 0x00 },
];

// R82xx gain steps in tenths of dB (tuner_r82xx.c)
const R82XX_LNA_GAIN_STEPS = [
  0, 9, 13, 40, 38, 13, 31, 22, 26, 31, 26, 14, 19, 5, 35, 13,
];
const R82XX_MIX_GAIN_STEPS = [
  0, 5, 10, 10, 19, 9, 10, 25, 17, 10, 8, 16, 13, 6, 3, -8,
];

function bitRev8(b: number): number {
  let x = b & 0xff;
  x = ((x & 0xf0) >> 4) | ((x & 0x0f) << 4);
  x = ((x & 0xcc) >> 2) | ((x & 0x33) << 2);
  x = ((x & 0xaa) >> 1) | ((x & 0x55) << 1);
  return x;
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const U8_TO_F32 = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  U8_TO_F32[i] = (i - 127.5) / 127.5;
}

export type IqDataCallback = (samples: Float32Array) => void;
export type R828dXtalMode = 'auto' | '16mhz' | '28.8mhz';
export type R828dRfInputMode = 'auto' | 'cable1' | 'air' | 'cable2';

export class RtlWebUsbDriver {
  private device: USBDevice | null = null;
  private running = false;
  private readLoopPromise: Promise<void> | null = null;
  private sampleRateHz = 2_048_000;
  private hwSampleRateHz = 2_048_000;
  private softwareDecimate = 1;
  private lastFreqHz = 99_900_000;
  private intFreqHz = R82XX_DEFAULT_IF_HZ;
  private directSampling = false;
  private tunerI2cAddr: number = R820T_I2C_ADDR;
  private detectedChipId = 0;
  private isBlogV4 = false;
  private isBlogV4L = false;
  private pllLocked = false;
  private filCalCode = 0;
  private r82xxRegs = new Uint8Array(R82XX_INIT_REGS);
  private lastAutoGain = true;
  private lastGainDb = 28;
  private r828dXtalMode: R828dXtalMode = 'auto';
  private r828dRfInput: R828dRfInputMode = 'auto';
  private biasTee = false;
  private i2cDepth = 0;
  private opQueue: Promise<unknown> = Promise.resolve();
  private onIq: IqDataCallback | null = null;
  private onError: ((msg: string) => void) | null = null;

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(fn, fn);
    this.opQueue = next.catch(() => undefined);
    return next;
  }

  private resolveTunerXtalHz(): number {
    if (this.tunerI2cAddr !== R828D_I2C_ADDR) return 28_800_000;
    if (this.r828dXtalMode === '28.8mhz') return 28_800_000;
    if (this.r828dXtalMode === '16mhz') return 16_000_000;
    return this.isBlogV4 ? 28_800_000 : 16_000_000;
  }

  private resolveR828dInputLabel(freqHz: number): string {
    if (this.r828dRfInput === 'cable1') return 'Cable1';
    if (this.r828dRfInput === 'cable2') return 'Cable2';
    if (this.r828dRfInput === 'air') return 'Air-In';
    if (this.isBlogV4) {
      if (freqHz <= 28_800_000) return 'Cable2 (HF)';
      return freqHz >= 250_000_000 ? 'Air-In' : 'Cable1';
    }
    return freqHz > 345_000_000 ? 'Air-In' : 'Cable1';
  }

  getR828dOptions(): {
    xtalMode: R828dXtalMode;
    rfInput: R828dRfInputMode;
    biasTee: boolean;
    isR828d: boolean;
  } {
    return {
      xtalMode: this.r828dXtalMode,
      rfInput: this.r828dRfInput,
      biasTee: this.biasTee,
      isR828d: this.tunerI2cAddr === R828D_I2C_ADDR,
    };
  }

  async setR828dOptions(opts: {
    xtalMode?: R828dXtalMode;
    rfInput?: R828dRfInputMode;
    biasTee?: boolean;
  }): Promise<{ directSampling: boolean; detail: string }> {
    const xtalChanged = opts.xtalMode !== undefined && opts.xtalMode !== this.r828dXtalMode;
    if (opts.xtalMode) this.r828dXtalMode = opts.xtalMode;
    if (opts.rfInput) this.r828dRfInput = opts.rfInput;
    if (opts.biasTee !== undefined) {
      this.biasTee = opts.biasTee;
      await this.enqueue(() => this.applyBiasTee(opts.biasTee as boolean));
    }
    if (xtalChanged && this.device && !this.directSampling) {
      await this.enqueue(async () => {
        await this.withI2cRepeater(async () => {
          await this.r82xxInit();
          const newIf = await this.setR82xxBandwidth(this.hwSampleRateHz);
          this.intFreqHz = newIf;
        });
        await this.setIfFreq(this.intFreqHz);
        await this.applyGain(this.lastAutoGain, this.lastGainDb);
      });
    }
    return this.enqueue(() => this.applyFrequency(this.lastFreqHz));
  }

  getSampleRate(): number {
    return this.sampleRateHz;
  }

  getDiagnosticDetail(): string {
    const isR828d = this.tunerI2cAddr === R828D_I2C_ADDR;
    const chipName = isR828d ? 'R828D' : 'R820T2';
    const idHex = this.detectedChipId ? `0x${this.detectedChipId.toString(16)}` : 'fallback';
    if (this.directSampling) {
      return `WebUSB · Direct Sampling Q (HF) · ${chipName}`;
    }
    if (isR828d) {
      const xtalLabel = this.resolveTunerXtalHz() === 28_800_000 ? '28.8 MHz' : '16 MHz';
      const inLabel = this.resolveR828dInputLabel(this.lastFreqHz);
      return `WebUSB · ${chipName} (${idHex}) · ${xtalLabel} · ${inLabel} · ${
        this.pllLocked ? 'PLL Verrouillé' : 'PLL Non Verrouillé'
      }`;
    }
    return `WebUSB · ${chipName} (${idHex}) · ${
      this.pllLocked ? 'PLL Verrouillé' : 'PLL Non Verrouillé'
    }`;
  }

  async connect(
    sampleRateHz: number,
    initialFreqHz: number,
    onIq: IqDataCallback,
    onError: (msg: string) => void,
    initialAutoGain = true,
    initialGainDb = 28
  ): Promise<{ productName: string; directSampling: boolean; detail: string }> {
    const usb = typeof navigator !== 'undefined' ? navigator.usb : undefined;
    if (!usb) {
      throw new Error(
        'WebUSB non disponible dans ce navigateur. Ouvrez l’application dans Google Chrome ou Microsoft Edge (en onglet autonome).'
      );
    }

    await this.disconnect();

    this.sampleRateHz = sampleRateHz;
    this.lastFreqHz = initialFreqHz;
    this.intFreqHz = R82XX_DEFAULT_IF_HZ;
    this.lastAutoGain = initialAutoGain;
    this.lastGainDb = initialGainDb;
    this.onIq = onIq;
    this.onError = onError;
    this.directSampling = false;
    this.tunerI2cAddr = R820T_I2C_ADDR;
    this.detectedChipId = 0;
    this.isBlogV4 = false;
    this.isBlogV4L = false;
    this.pllLocked = false;
    this.filCalCode = 0;
    this.i2cDepth = 0;
    this.r82xxRegs = new Uint8Array(R82XX_INIT_REGS);
    this.opQueue = Promise.resolve();

    let device: USBDevice;
    try {
      device = await usb.requestDevice({ filters: RTL_FILTERS });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        throw new Error(
          'Aucune clé sélectionnée. Si votre clé RTL-SDR n’apparaît pas dans la liste sous Windows 10, vérifiez avec Zadig que son pilote est bien WinUSB.'
        );
      }
      throw new Error(
        'Accès WebUSB bloqué dans cet onglet. Utilisez Google Chrome/Edge dans une fenêtre autonome ou le Pont rtl_tcp.'
      );
    }

    try {
      await device.open();
      if (device.configuration === null) {
        await device.selectConfiguration(1);
      }
      await device.claimInterface(0);
    } catch (err) {
      const raw = err instanceof Error ? err.message : '';
      throw new Error(
        `Impossible d’ouvrir la clé USB sous Windows 10 (${raw || 'accès refusé'}). Fermez SDRangel/SDR#/OnAir s’ils sont ouverts, et vérifiez dans Zadig que "Bulk-In, Interface (Interface 0)" utilise le pilote WinUSB.`
      );
    }
    this.device = device;

    const manufact = (device.manufacturerName || '').trim();
    const product = (device.productName || '').trim();
    this.isBlogV4 = manufact === 'RTLSDRBlog' && product === 'Blog V4';
    this.isBlogV4L = manufact === 'RTLSDRBlog' && product === 'Blog V4L';

    try {
      const usbDev = device as USBDevice & {
        clearHalt?: (direction: 'in' | 'out', endpointNumber: number) => Promise<void>;
      };
      await usbDev.clearHalt?.('in', 1).catch(() => undefined);
      await this.openAndInitHardware();
      await this.applySampleRate(sampleRateHz);
      await this.applyGain(this.lastAutoGain, this.lastGainDb);
      await this.applyFrequency(initialFreqHz);
      await this.resetBuffer();
    } catch (err) {
      await this.disconnect();
      const raw = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Erreur d’initialisation USB du RTL-SDR (${raw}). Débranchez puis rebranchez la clé USB et réessayez.`
      );
    }

    this.running = true;
    this.startReadLoop();

    return {
      productName: device.productName || 'RTL2832U Dual-Port UV/HF',
      directSampling: this.directSampling,
      detail: this.getDiagnosticDetail(),
    };
  }

  private startReadLoop(): void {
    if (!this.device || !this.running) return;
    const loop = this.readLoop().finally(() => {
      if (this.readLoopPromise === loop) {
        this.readLoopPromise = null;
      }
    });
    this.readLoopPromise = loop;
  }

  private async stopReadLoop(): Promise<void> {
    this.running = false;
    const pending = this.readLoopPromise;
    if (pending) {
      await Promise.race([pending.catch(() => undefined), delayMs(350)]);
    }
    const usbDev = this.device as (USBDevice & {
      clearHalt?: (direction: 'in' | 'out', endpointNumber: number) => Promise<void>;
    }) | null;
    if (usbDev?.clearHalt) {
      await usbDev.clearHalt('in', 1).catch(() => undefined);
    }
  }

  async disconnect(): Promise<void> {
    await this.stopReadLoop();
    this.i2cDepth = 0;
    if (this.device) {
      try {
        await this.device.releaseInterface(0);
      } catch {
        // Ignore release errors
      }
      try {
        await this.device.close();
      } catch {
        // Ignore close errors
      }
      this.device = null;
    }
  }

  private async ctrlOut(
    value: number,
    index: number,
    data: Uint8Array,
    label = 'ctrlOut'
  ): Promise<void> {
    if (!this.device) return;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.device.controlTransferOut(
          { requestType: 'vendor', recipient: 'device', request: 0x00, value, index },
          data as BufferSource
        );
        if (res.status === 'ok') return;
        lastErr = new Error(`USB controlTransferOut status: ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      if (attempt === 0) await delayMs(8);
    }
    const raw = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`${raw} (${label})`);
  }

  private async ctrlIn(
    value: number,
    index: number,
    length: number,
    label = 'ctrlIn'
  ): Promise<Uint8Array> {
    if (!this.device) return new Uint8Array(0);
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.device.controlTransferIn(
          { requestType: 'vendor', recipient: 'device', request: 0x00, value, index },
          length
        );
        if (res.status === 'ok' && res.data) {
          return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
        }
        lastErr = new Error(`USB controlTransferIn status: ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      if (attempt === 0) await delayMs(8);
    }
    const raw = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`${raw} (${label})`);
  }

  private async readReg(block: number, addr: number, len = 1): Promise<number> {
    const data = await this.ctrlIn(addr, block << 8, len, `read reg 0x${addr.toString(16)}`);
    if (data.length === 0) return 0;
    return len === 2 && data.length >= 2 ? (data[1] << 8) | data[0] : data[0];
  }

  private async writeReg(block: number, addr: number, val: number, len = 1): Promise<void> {
    const data = new Uint8Array(len);
    if (len === 1) {
      data[0] = val & 0xff;
    } else {
      data[0] = (val >> 8) & 0xff;
      data[1] = val & 0xff;
    }
    await this.ctrlOut(addr, (block << 8) | 0x10, data, `reg 0x${addr.toString(16)}`);
  }

  private async readDemodReg(page: number, addr: number, len = 1): Promise<number> {
    const data = await this.ctrlIn(
      (addr << 8) | 0x20,
      page,
      len,
      `read demod p${page}:0x${addr.toString(16)}`
    );
    if (data.length === 0) return 0;
    return len === 2 && data.length >= 2 ? (data[1] << 8) | data[0] : data[0];
  }

  private async writeDemodReg(page: number, addr: number, val: number, len = 1): Promise<void> {
    const data = new Uint8Array(len);
    if (len === 1) {
      data[0] = val & 0xff;
    } else {
      data[0] = (val >> 8) & 0xff;
      data[1] = val & 0xff;
    }
    await this.ctrlOut(
      (addr << 8) | 0x20,
      0x10 | page,
      data,
      `demod p${page}:0x${addr.toString(16)}`
    );
    // Required RTL2832U latch/flush read per librtlsdr.c
    try {
      await this.readDemodReg(0x0a, 0x01, 1);
    } catch {
      // Ignore flush error during teardown
    }
  }

  private async setGpioOutput(gpio: number): Promise<void> {
    const bit = 1 << gpio;
    const gpd = await this.readReg(SYSB, GPD, 1);
    await this.writeReg(SYSB, GPD, gpd & ~bit, 1);
    const gpoe = await this.readReg(SYSB, GPOE, 1);
    await this.writeReg(SYSB, GPOE, gpoe | bit, 1);
  }

  private async setGpioBit(gpio: number, val: boolean): Promise<void> {
    const bit = 1 << gpio;
    const gpo = await this.readReg(SYSB, GPO, 1);
    await this.writeReg(SYSB, GPO, val ? gpo | bit : gpo & ~bit, 1);
  }

  private async applyBiasTee(on: boolean): Promise<void> {
    if (!this.device) return;
    await this.setGpioOutput(0);
    await this.setGpioBit(0, on);
  }

  private async setI2cRepeater(on: boolean): Promise<void> {
    await this.writeDemodReg(1, 0x01, on ? 0x18 : 0x10, 1);
  }

  private async withI2cRepeater<T>(fn: () => Promise<T>): Promise<T> {
    if (this.i2cDepth === 0) {
      await this.setI2cRepeater(true);
    }
    this.i2cDepth++;
    try {
      return await fn();
    } finally {
      this.i2cDepth--;
      if (this.i2cDepth === 0) {
        try {
          await this.setI2cRepeater(false);
        } catch {
          // Ignore repeater disable errors if disconnected
        }
      }
    }
  }

  private async i2cWrite(i2cAddr: number, bytes: Uint8Array, label: string): Promise<void> {
    await this.ctrlOut(i2cAddr, (IICB << 8) | 0x10, bytes, label);
  }

  private async i2cRead(i2cAddr: number, length: number, label: string): Promise<Uint8Array> {
    return this.ctrlIn(i2cAddr, IICB << 8, length, label);
  }

  // Exact rtlsdr_i2c_read_reg(addr, 0x00) for probing
  private async probeR82xxAddr(i2cAddr: number): Promise<number> {
    try {
      await this.i2cWrite(i2cAddr, new Uint8Array([0x00]), `probe wr 0x${i2cAddr.toString(16)}`);
      const data = await this.i2cRead(i2cAddr, 1, `probe rd 0x${i2cAddr.toString(16)}`);
      if (data.length === 0) return 0;
      if (data[0] === R82XX_CHECK_VAL) return R82XX_CHECK_VAL;
      const rev = bitRev8(data[0]);
      if (rev === R82XX_CHECK_VAL) return R82XX_CHECK_VAL;
      return data[0];
    } catch {
      return 0;
    }
  }

  // Exact r82xx_read(): write register address first, then read and bit-reverse bytes
  private async readR82xxRegs(reg: number, length: number): Promise<Uint8Array> {
    return this.withI2cRepeater(async () => {
      await this.i2cWrite(
        this.tunerI2cAddr,
        new Uint8Array([reg & 0xff]),
        `r82xx wr addr 0x${reg.toString(16)}`
      );
      const raw = await this.i2cRead(this.tunerI2cAddr, length, 'r82xx read');
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        out[i] = bitRev8(raw[i]);
      }
      return out;
    });
  }

  // Exact r82xx_write(): chunks <= 7 bytes (max_i2c_msg_len - 1) to stay safely inside RTL2832U I2C FIFO
  private async writeR82xxBlock(reg: number, values: Uint8Array, force = false): Promise<void> {
    const startIdx = reg - 5;
    if (!force && startIdx >= 0 && startIdx + values.length <= this.r82xxRegs.length) {
      let unchanged = true;
      for (let i = 0; i < values.length; i++) {
        if (this.r82xxRegs[startIdx + i] !== (values[i] & 0xff)) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return;
    }

    for (let i = 0; i < values.length; i++) {
      const idx = startIdx + i;
      if (idx >= 0 && idx < this.r82xxRegs.length) {
        this.r82xxRegs[idx] = values[i] & 0xff;
      }
    }

    await this.withI2cRepeater(async () => {
      const maxChunk = 7; // max_i2c_msg_len (8) - 1 register byte
      let pos = 0;
      let curReg = reg;
      while (pos < values.length) {
        const size = Math.min(maxChunk, values.length - pos);
        const buf = new Uint8Array(size + 1);
        buf[0] = curReg & 0xff;
        for (let i = 0; i < size; i++) {
          buf[1 + i] = values[pos + i] & 0xff;
        }
        await this.i2cWrite(this.tunerI2cAddr, buf, `r82xx 0x${curReg.toString(16)} (${size}B)`);
        pos += size;
        curReg += size;
      }
    });
  }

  private async writeR82xxReg(reg: number, val: number): Promise<void> {
    await this.writeR82xxBlock(reg, new Uint8Array([val & 0xff]));
  }

  private async writeR82xxMask(reg: number, val: number, bitMask: number): Promise<void> {
    const idx = reg - 5;
    const prev = idx >= 0 && idx < this.r82xxRegs.length ? this.r82xxRegs[idx] : 0;
    const next = (prev & ~bitMask) | (val & bitMask);
    await this.writeR82xxReg(reg, next);
  }

  private async readEepromPrefix(): Promise<Uint8Array | null> {
    try {
      await this.i2cWrite(EEPROM_ADDR, new Uint8Array([0x00]), 'eeprom offset');
      const buf = new Uint8Array(16);
      for (let i = 0; i < buf.length; i++) {
        const b = await this.i2cRead(EEPROM_ADDR, 1, 'eeprom read');
        buf[i] = b[0] ?? 0xff;
      }
      return buf;
    } catch {
      return null;
    }
  }

  private async writeFirCoeffs(): Promise<void> {
    const fir = new Uint8Array(20);
    for (let i = 0; i < 8; i++) {
      fir[i] = FIR_DEFAULT[i] & 0xff;
    }
    for (let i = 0; i < 8; i += 2) {
      const val0 = FIR_DEFAULT[8 + i];
      const val1 = FIR_DEFAULT[8 + i + 1];
      fir[8 + ((i * 3) >> 1)] = (val0 >> 4) & 0xff;
      fir[8 + ((i * 3) >> 1) + 1] = ((val0 << 4) & 0xf0) | ((val1 >> 8) & 0x0f);
      fir[8 + ((i * 3) >> 1) + 2] = val1 & 0xff;
    }
    for (let i = 0; i < fir.length; i++) {
      await this.writeDemodReg(1, 0x1c + i, fir[i], 1);
    }
  }

  private async setIfFreq(ifFreqHz: number): Promise<void> {
    const rtlXtal = 28_800_000;
    const ifFreq = -Math.trunc((ifFreqHz * 4_194_304) / rtlXtal);
    await this.writeDemodReg(1, 0x19, (ifFreq >> 16) & 0x3f, 1);
    await this.writeDemodReg(1, 0x1a, (ifFreq >> 8) & 0xff, 1);
    await this.writeDemodReg(1, 0x1b, ifFreq & 0xff, 1);
  }

  // Exact rtlsdr_init_baseband() + rtlsdr_open() hardware setup
  private async openAndInitHardware(): Promise<void> {
    // Dummy write as in rtlsdr_open()
    await this.writeReg(USBB, USB_SYSCTL, 0x09, 1);

    // 1. rtlsdr_init_baseband() USB controller block
    await this.writeReg(USBB, USB_SYSCTL, 0x09, 1);
    await this.writeReg(USBB, USB_EPA_MAXPKT, 0x0002, 2);
    await this.writeReg(USBB, USB_EPA_CTL, 0x1002, 2);

    // 2. Power on demodulator & baseband
    await this.writeReg(SYSB, DEMOD_CTL_1, 0x22, 1);
    await this.writeReg(SYSB, DEMOD_CTL, 0xe8, 1);

    // 3. Soft reset demodulator
    await this.writeDemodReg(1, 0x01, 0x14, 1);
    await this.writeDemodReg(1, 0x01, 0x10, 1);

    // 4. Disable spectrum inversion, clear DDC shift & IF registers, load FIR
    await this.writeDemodReg(1, 0x15, 0x00, 1);
    await this.writeDemodReg(1, 0x16, 0x0000, 2);
    for (let i = 0; i < 6; i++) {
      await this.writeDemodReg(1, 0x16 + i, 0x00, 1);
    }
    await this.writeFirCoeffs();

    // 5. SDR mode, FSM init, disable DAGC/AGC, disable PID, default ADC datapath
    await this.writeDemodReg(0, 0x19, 0x05, 1);
    await this.writeDemodReg(1, 0x93, 0xf0, 1);
    await this.writeDemodReg(1, 0x94, 0x0f, 1);
    await this.writeDemodReg(1, 0x11, 0x00, 1);
    await this.writeDemodReg(1, 0x04, 0x00, 1);
    await this.writeDemodReg(0, 0x61, 0x60, 1);
    await this.writeDemodReg(0, 0x06, 0x80, 1);
    await this.writeDemodReg(1, 0xb1, 0x1b, 1);
    await this.writeDemodReg(0, 0x0d, 0x83, 1);

    // 6. Probe R820T (0x34) vs R828D (0x74)
    await this.withI2cRepeater(async () => {
      const id34 = await this.probeR82xxAddr(R820T_I2C_ADDR);
      if (id34 === R82XX_CHECK_VAL) {
        this.tunerI2cAddr = R820T_I2C_ADDR;
        this.detectedChipId = id34;
      } else {
        const id74 = await this.probeR82xxAddr(R828D_I2C_ADDR);
        if (id74 === R82XX_CHECK_VAL) {
          this.tunerI2cAddr = R828D_I2C_ADDR;
          this.detectedChipId = id74;
        } else {
          this.tunerI2cAddr = R820T_I2C_ADDR;
          this.detectedChipId = id34 || id74;
        }
      }
    });

    // 7. Configure RTL2832U Low-IF mode for R820T/R828D (librtlsdr.c lines 1620..1633)
    await this.writeDemodReg(1, 0xb1, 0x1a, 1); // disable Zero-IF mode
    await this.writeDemodReg(0, 0x08, 0x4d, 1); // ONLY enable In-phase ADC input!
    await this.setIfFreq(R82XX_DEFAULT_IF_HZ);
    await this.writeDemodReg(1, 0x15, 0x01, 1); // enable spectrum inversion

    // 8. Check EEPROM force_bt (RTL-SDR Blog V3/V4 convention) + run full r82xx_init()
    let forceBiasTee = false;
    await this.withI2cRepeater(async () => {
      const eeprom = await this.readEepromPrefix();
      if (eeprom && eeprom.length >= 8 && (eeprom[7] & 0x02) === 0) {
        forceBiasTee = true;
      }
      await this.r82xxInit();
    });

    if (forceBiasTee) {
      this.biasTee = true;
      await this.applyBiasTee(true);
    }
  }

  // Exact r82xx_set_pll() from osmocom tuner_r82xx.c
  private async setR82xxPll(freqHz: number): Promise<void> {
    const freqKhz = Math.floor((freqHz + 500) / 1000);
    const pllRef = this.resolveTunerXtalHz();
    const vcoMin = 1_770_000; // kHz
    const vcoMax = vcoMin * 2;
    const refdiv2 = 0x00;

    // set pll autotune = 128 kHz
    await this.writeR82xxMask(0x1a, 0x00, 0x0c);

    // regs 0x10..0x16 from shadow cache
    const regs = this.r82xxRegs.slice(0x10 - 5, 0x17 - 5);
    regs[0] = (regs[0] & ~0x10) | (refdiv2 & 0x10);
    // VCO current = 100
    regs[2] = (regs[2] & ~0xe0) | 0x80;

    let mixDiv = 2;
    let divNum = 0;
    while (mixDiv <= 64) {
      if (freqKhz * mixDiv >= vcoMin && freqKhz * mixDiv < vcoMax) {
        let divBuf = mixDiv;
        while (divBuf > 2) {
          divBuf >>= 1;
          divNum++;
        }
        break;
      }
      mixDiv <<= 1;
    }

    const status5 = await this.readR82xxRegs(0x00, 5);
    const vcoPowerRef =
      this.tunerI2cAddr === R828D_I2C_ADDR || this.isBlogV4L ? 1 : 2;
    const hasValidStatus =
      status5.length >= 5 &&
      (status5[0] !== 0 || status5[1] !== 0 || status5[2] !== 0 || status5[4] !== 0);
    const vcoFineTune = hasValidStatus ? (status5[4] & 0x30) >> 4 : vcoPowerRef;
    if (vcoFineTune > vcoPowerRef) {
      divNum = Math.max(0, divNum - 1);
    } else if (vcoFineTune < vcoPowerRef) {
      divNum = Math.min(7, divNum + 1);
    }

    regs[0] = (regs[0] & ~0xe0) | ((divNum << 5) & 0xe0);

    const vcoFreq = freqHz * mixDiv;
    const twoRef = 2 * pllRef;
    const vcoDiv = Math.floor((pllRef + 65536 * vcoFreq) / twoRef);
    const nint = Math.floor(vcoDiv / 65536);
    const sdm = vcoDiv % 65536;

    const ni = Math.floor((nint - 13) / 4);
    const si = nint - 4 * ni - 13;
    regs[4] = (ni & 0x3f) | ((si & 0x03) << 6);

    const pwSdm = sdm === 0 ? 0x08 : 0x00;
    regs[2] = (regs[2] & ~0x08) | pwSdm;
    regs[5] = sdm & 0xff;
    regs[6] = (sdm >> 8) & 0xff;

    await this.writeR82xxBlock(0x10, regs);

    let locked = false;
    for (let i = 0; i < 2; i++) {
      await delayMs(10);
      const status3 = await this.readR82xxRegs(0x00, 3);
      if (status3.length >= 3 && (status3[2] & 0x40) !== 0) {
        locked = true;
        break;
      }
      if (i === 0) {
        await this.writeR82xxMask(0x12, 0x60, 0xe0);
      }
    }

    this.pllLocked = locked;
    // set pll autotune = 8 kHz
    await this.writeR82xxMask(0x1a, 0x08, 0x08);
  }

  // Exact r82xx_set_tv_standard() + r82xx_sysfreq_sel() + r82xx_init()
  private async r82xxInit(): Promise<void> {
    this.r82xxRegs = new Uint8Array(R82XX_INIT_REGS);
    await this.writeR82xxBlock(0x05, this.r82xxRegs, true);

    // --- r82xx_set_tv_standard(bw=3, TUNER_DIGITAL_TV, SYS_DVBT) ---
    await this.writeR82xxMask(0x0c, 0x00, 0x0f);
    await this.writeR82xxMask(0x13, R82XX_VER_NUM, 0x3f);
    await this.writeR82xxMask(0x1d, 0x00, 0x38);
    this.intFreqHz = R82XX_DEFAULT_IF_HZ;

    // Filter calibration (filt_cal_lo = 56 MHz)
    const hpCor = 0x6b;
    let filCalCode = 0;
    for (let i = 0; i < 2; i++) {
      await this.writeR82xxMask(0x0b, hpCor, 0x60); // filt_cap
      await this.writeR82xxMask(0x0f, 0x04, 0x04); // cali clk ON
      await this.writeR82xxMask(0x10, 0x00, 0x03); // Xtal cap 0pF
      await this.setR82xxPll(56_000_000);
      await this.writeR82xxMask(0x0b, 0x10, 0x10); // Start trigger
      await delayMs(2);
      await this.writeR82xxMask(0x0b, 0x00, 0x10); // Stop trigger
      await this.writeR82xxMask(0x0f, 0x00, 0x04); // cali clk OFF
      const data = await this.readR82xxRegs(0x00, 5);
      filCalCode = data.length >= 5 ? data[4] & 0x0f : 0;
      if (filCalCode !== 0 && filCalCode !== 0x0f) break;
    }
    if (filCalCode === 0x0f) filCalCode = 0;
    this.filCalCode = filCalCode;

    await this.writeR82xxMask(0x0a, 0x10 | this.filCalCode, 0x1f); // filt_q | fil_cal_code
    await this.writeR82xxMask(0x0b, hpCor, 0xef); // BW, Filter_gain, HP corner
    await this.writeR82xxMask(0x07, 0x00, 0x80); // Img_R
    await this.writeR82xxMask(0x06, 0x10, 0x30); // filt_3dB, V6MHz
    await this.writeR82xxMask(0x1e, 0x60, 0x60); // channel filter extension
    await this.writeR82xxMask(0x05, 0x01, 0x80); // loop_through OFF (bit 7 = 0!)
    await this.writeR82xxMask(0x1f, 0x00, 0x80); // lt_att
    await this.writeR82xxMask(0x0f, 0x00, 0x80); // flt_ext_widest
    await this.writeR82xxMask(0x19, 0x60, 0x60); // RF poly filter current

    // --- r82xx_sysfreq_sel(0, TUNER_DIGITAL_TV, SYS_DVBT) ---
    const mixerTop = 0x24;
    const lnaTop = 0xe5;
    const lnaVthL = 0x53;
    const mixerVthL = 0x75;
    const lnaDischarge = 14;
    const cpCur = 0x38;
    const divBufCur = 0x30;
    const filterCur = 0x40;

    await this.writeR82xxMask(0x1d, lnaTop, 0xc7);
    await this.writeR82xxMask(0x1c, mixerTop, 0xf8);
    await this.writeR82xxReg(0x0d, lnaVthL);
    await this.writeR82xxReg(0x0e, mixerVthL);
    await this.writeR82xxMask(0x05, 0x00, 0x60); // default Air-In until tuned
    await this.writeR82xxMask(0x06, 0x00, 0x08); // cable2 OFF
    await this.writeR82xxMask(0x11, cpCur, 0x38);
    await this.writeR82xxMask(0x17, divBufCur, 0x30);
    await this.writeR82xxMask(0x0a, filterCur, 0x60);

    // LNA configuration for digital TV
    await this.writeR82xxMask(0x1d, 0x00, 0x38);
    await this.writeR82xxMask(0x1c, 0x00, 0x04);
    await this.writeR82xxMask(0x06, 0x00, 0x40);
    await this.writeR82xxMask(0x1a, 0x30, 0x30);
    await this.writeR82xxMask(0x1d, 0x18, 0x38);
    await this.writeR82xxMask(0x1c, mixerTop, 0x04);
    await this.writeR82xxMask(0x1e, lnaDischarge, 0x1f);
    await this.writeR82xxMask(0x1a, 0x20, 0x30);
  }

  // Match librtlsdr default 6 MHz IF @ 3.57 MHz for all RTL-SDR sample rates (<= 2.56 MSPS).
  // Narrowing R82xx IF below 2.4 MHz drops intFreq to 1.7 MHz and can attenuate VHF on R820T2/R828D sticks.
  private async setR82xxBandwidth(bwHz: number): Promise<number> {
    let reg0a: number;
    let reg0b: number;
    let intFreq: number;

    if (bwHz > 7_000_000) {
      reg0a = 0x10;
      reg0b = 0x0b;
      intFreq = 4_570_000;
    } else if (bwHz > 6_000_000) {
      reg0a = 0x10;
      reg0b = 0x2a;
      intFreq = 4_570_000;
    } else {
      reg0a = 0x10;
      reg0b = 0x6b;
      intFreq = R82XX_DEFAULT_IF_HZ;
    }

    await this.writeR82xxMask(0x0a, reg0a, 0x10);
    await this.writeR82xxMask(0x0b, reg0b, 0xef);
    return intFreq;
  }

  // Exact r82xx_set_mux(loFreq) from osmocom tuner_r82xx.c
  private async setR82xxMux(loFreqHz: number): Promise<void> {
    const freqMhz = loFreqHz / 1_000_000;
    let idx = 0;
    for (; idx < R82XX_FREQ_RANGES.length - 1; idx++) {
      if (freqMhz < R82XX_FREQ_RANGES[idx + 1].freqMhz) break;
    }
    const range = R82XX_FREQ_RANGES[idx];

    await this.writeR82xxMask(0x17, range.openD, 0x08);
    await this.writeR82xxMask(0x1a, range.rfMuxPloy, 0xc3);
    await this.writeR82xxReg(0x1b, range.tfC);
    await this.writeR82xxMask(0x10, range.xtalCap0p, 0x0b); // XTAL_HIGH_CAP_0P
    await this.writeR82xxMask(0x08, 0x00, 0x3f);
    await this.writeR82xxMask(0x09, 0x00, 0x3f);
  }

  async setSampleRate(rateHz: number): Promise<void> {
    return this.enqueue(async () => {
      const targetDecim = rateHz <= 300_000 ? 4 : 1;
      const targetHwRate = rateHz * targetDecim;
      const prevHwRate = this.hwSampleRateHz;

      this.sampleRateHz = rateHz;
      this.softwareDecimate = targetDecim;

      if (!this.device) return;
      if (targetHwRate === prevHwRate) {
        return;
      }

      const wasRunning = this.running;
      if (wasRunning) {
        await this.stopReadLoop();
      }
      await this.applySampleRate(rateHz);
      await this.applyFrequency(this.lastFreqHz);
      if (wasRunning && this.device) {
        this.running = true;
        this.startReadLoop();
      }
    });
  }

  private async applySampleRate(rateHz: number): Promise<void> {
    const decim = rateHz <= 300_000 ? 4 : 1;
    const hwRate = Math.max(900_001, Math.min(2_560_000, rateHz * decim));
    this.sampleRateHz = rateHz;
    this.hwSampleRateHz = hwRate;
    this.softwareDecimate = decim;

    if (!this.directSampling) {
      await this.withI2cRepeater(async () => {
        this.intFreqHz = await this.setR82xxBandwidth(hwRate);
      });
      await this.setIfFreq(this.intFreqHz);
    }

    const rtlXtal = 28_800_000;
    const rsampRatio = Math.floor((rtlXtal * 4_194_304) / hwRate) & 0x0ffffffc;
    await this.writeDemodReg(1, 0x9f, (rsampRatio >>> 16) & 0xffff, 2);
    await this.writeDemodReg(1, 0xa1, rsampRatio & 0xffff, 2);
    await this.writeDemodReg(1, 0x01, 0x14, 1);
    await this.writeDemodReg(1, 0x01, 0x10, 1);
    await this.resetBuffer();
  }

  private async applyDirectSampling(enableQBranch: boolean): Promise<void> {
    if (this.directSampling === enableQBranch) return;
    this.directSampling = enableQBranch;
    if (enableQBranch) {
      await this.writeDemodReg(1, 0xb1, 0x1a, 1);
      await this.writeDemodReg(1, 0x15, 0x00, 1);
      await this.writeDemodReg(0, 0x08, 0x4d, 1);
      await this.writeDemodReg(0, 0x06, 0x90, 1); // Q-branch ADC (HF port)
    } else {
      await this.writeDemodReg(0, 0x06, 0x80, 1); // Default ADC_I/ADC_Q datapath
      await this.writeDemodReg(0, 0x08, 0x4d, 1); // In-phase ADC only
      await this.writeDemodReg(1, 0xb1, 0x1a, 1); // Disable Zero-IF
      await this.writeDemodReg(1, 0x15, 0x01, 1); // Enable spectrum inversion
      await this.withI2cRepeater(async () => {
        await this.r82xxInit();
        this.intFreqHz = await this.setR82xxBandwidth(this.hwSampleRateHz);
      });
      await this.setIfFreq(this.intFreqHz);
      await this.applyGain(this.lastAutoGain, this.lastGainDb);
    }
  }

  async setFrequency(freqHz: number): Promise<{ directSampling: boolean; detail: string }> {
    return this.enqueue(() => this.applyFrequency(freqHz));
  }

  private async applyFrequency(freqHz: number): Promise<{ directSampling: boolean; detail: string }> {
    this.lastFreqHz = freqHz;
    const useBlogUpconvert = this.isBlogV4 || this.isBlogV4L;
    const needDirect = !useBlogUpconvert && freqHz < DIRECT_SAMPLING_CUTOFF_HZ;

    if (!this.device) {
      return { directSampling: needDirect, detail: this.getDiagnosticDetail() };
    }

    await this.applyDirectSampling(needDirect);

    if (needDirect) {
      await this.setIfFreq(freqHz);
      this.pllLocked = true;
    } else {
      const upconvertFreq =
        useBlogUpconvert && freqHz < 28_800_000 ? freqHz + 28_800_000 : freqHz;
      const loFreq = upconvertFreq + this.intFreqHz;

      await this.withI2cRepeater(async () => {
        await this.setR82xxMux(loFreq);
        await this.setR82xxPll(loFreq);

        if (this.tunerI2cAddr === R828D_I2C_ADDR) {
          if (this.isBlogV4 && this.r828dRfInput === 'auto') {
            const openD =
              freqHz <= 2_200_000 ||
              (freqHz >= 85_000_000 && freqHz <= 112_000_000) ||
              (freqHz >= 172_000_000 && freqHz <= 242_000_000)
                ? 0x00
                : 0x08;
            await this.writeR82xxMask(0x17, openD, 0x08);
            const isHf = freqHz <= 28_800_000;
            const isVhf = freqHz > 28_800_000 && freqHz < 250_000_000;
            if (isHf) {
              await this.writeR82xxMask(0x1a, 0x40, 0xc3);
              await this.writeR82xxReg(0x1b, 0x00);
            }
            await this.writeR82xxMask(0x06, isHf ? 0x08 : 0x00, 0x08);
            await this.setGpioOutput(5);
            await this.setGpioBit(5, !isHf);
            await this.writeR82xxMask(0x05, isVhf ? 0x40 : 0x00, 0x40);
            await this.writeR82xxMask(0x05, !isHf && !isVhf ? 0x00 : 0x20, 0x20);
          } else if (this.r828dRfInput === 'cable2') {
            await this.writeR82xxMask(0x06, 0x08, 0x08);
            await this.writeR82xxMask(0x05, 0x20, 0x60);
          } else {
            const airCable1 =
              this.r828dRfInput === 'cable1'
                ? 0x60
                : this.r828dRfInput === 'air'
                  ? 0x00
                  : freqHz > 345_000_000
                    ? 0x00
                    : 0x60;
            await this.writeR82xxMask(0x06, 0x00, 0x08);
            await this.writeR82xxMask(0x05, airCable1, 0x60);
          }
        }
      });
    }

    return { directSampling: needDirect, detail: this.getDiagnosticDetail() };
  }

  async setGain(autoGain: boolean, gainDb: number): Promise<void> {
    this.lastAutoGain = autoGain;
    this.lastGainDb = gainDb;
    return this.enqueue(() => this.applyGain(autoGain, gainDb));
  }

  // Exact r82xx_set_gain() from osmocom tuner_r82xx.c
  private async applyGain(autoGain: boolean, gainDb: number): Promise<void> {
    if (this.directSampling || !this.device) return;

    await this.withI2cRepeater(async () => {
      if (autoGain) {
        await this.writeR82xxMask(0x05, 0x00, 0x10); // LNA auto ON
        await this.writeR82xxMask(0x07, 0x10, 0x10); // Mixer auto ON
        await this.writeR82xxMask(0x0c, 0x0b, 0x9f); // VGA 26.5 dB
      } else {
        await this.writeR82xxMask(0x05, 0x10, 0x10); // LNA auto OFF
        await this.writeR82xxMask(0x07, 0x00, 0x10); // Mixer auto OFF
        await this.readR82xxRegs(0x00, 4);
        await this.writeR82xxMask(0x0c, 0x08, 0x9f); // VGA 16.3 dB

        const targetTenths = Math.max(0, Math.round(gainDb * 10));
        let total = 0;
        let lnaIdx = 0;
        let mixIdx = 0;

        for (let i = 0; i < 15; i++) {
          if (total >= targetTenths) break;
          total += R82XX_LNA_GAIN_STEPS[++lnaIdx];
          if (total >= targetTenths) break;
          total += R82XX_MIX_GAIN_STEPS[++mixIdx];
        }

        await this.writeR82xxMask(0x05, lnaIdx, 0x0f);
        await this.writeR82xxMask(0x07, mixIdx, 0x0f);
      }
    });
  }

  private async resetBuffer(): Promise<void> {
    await this.writeReg(USBB, USB_EPA_CTL, 0x1002, 2);
    await this.writeReg(USBB, USB_EPA_CTL, 0x0000, 2);
  }

  private async readLoop(): Promise<void> {
    const pipelineDepth = 16;
    const chunkSize = 65536; // 64 KB = 32k I/Q pairs (~32 ms @ 1.024 MSPS; 16 slots = 512 ms WinUSB queue)
    const iqScratch = new Float32Array(chunkSize);
    const dev = this.device;
    if (!dev) return;

    const usbDev = dev as USBDevice & {
      clearHalt?: (direction: 'in' | 'out', endpointNumber: number) => Promise<void>;
    };

    const slots: Array<Promise<USBInTransferResult> | null> = new Array(pipelineDepth).fill(null);
    for (let s = 0; s < pipelineDepth; s++) {
      slots[s] = dev.transferIn(1, chunkSize);
    }

    let head = 0;
    let stallStreak = 0;
    let chunksSinceYield = 0;
    let lastChunkTs = performance.now();

    try {
      while (this.running && this.device === dev) {
        const pending = slots[head];
        if (!pending) break;
        const res = await pending;
        if (!this.running || this.device !== dev) break;

        if (res.status !== 'ok' || !res.data || res.data.byteLength === 0) {
          stallStreak++;
          if (res.status === 'stall') {
            try {
              await usbDev.clearHalt?.('in', 1);
            } catch {
              // Ignore clearHalt errors if disconnecting
            }
          }
          if (stallStreak >= 20) {
            throw new Error('Flux USB RTL-SDR bloqué. Débranchez puis rebranchez la clé USB.');
          }
          // Back off before re-arming so a stalled pipe never spins at 100% CPU
          await delayMs(25);
          if (!this.running || this.device !== dev) break;
          slots[head] = dev.transferIn(1, chunkSize);
          head = (head + 1) % pipelineDepth;
          chunksSinceYield = 0;
          continue;
        }

        stallStreak = 0;

        // Re-arm immediately BEFORE running DSP/UI callbacks so WinUSB stays fed
        slots[head] = dev.transferIn(1, chunkSize);
        head = (head + 1) % pipelineDepth;

        const u8 = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
        const len = u8.length & ~1;
        const decim = this.softwareDecimate;
        if (decim > 1) {
          const pairs = (len >> 1);
          const outPairs = (pairs / decim) | 0;
          if (outPairs > 0) {
            const decOut = iqScratch.subarray(0, outPairs * 2);
            const inv = 1 / decim;
            for (let p = 0; p < outPairs; p++) {
              let sI = 0;
              let sQ = 0;
              const base = p * decim * 2;
              for (let k = 0; k < decim; k++) {
                sI += U8_TO_F32[u8[base + k * 2]];
                sQ += U8_TO_F32[u8[base + k * 2 + 1]];
              }
              decOut[p * 2] = sI * inv;
              decOut[p * 2 + 1] = sQ * inv;
            }
            this.onIq?.(decOut);
          }
        } else {
          const out = len <= iqScratch.length ? iqScratch.subarray(0, len) : new Float32Array(len);
          for (let i = 0; i < len; i++) {
            out[i] = U8_TO_F32[u8[i]];
          }
          this.onIq?.(out);
        }

        // Only force a macrotask yield when buffered USB transfers burst back-to-back;
        // normal real-time transfers already yield inside `await pending` above.
        const now = performance.now();
        if (now - lastChunkTs < 2) {
          chunksSinceYield++;
          if (chunksSinceYield >= 8) {
            chunksSinceYield = 0;
            await delayMs(0);
          }
        } else {
          chunksSinceYield = 0;
        }
        lastChunkTs = performance.now();
      }
    } catch (err) {
      if (this.running) {
        this.onError?.(err instanceof Error ? err.message : 'Erreur de lecture USB RTL-SDR');
        this.running = false;
      }
    } finally {
      for (let s = 0; s < pipelineDepth; s++) {
        slots[s]?.catch(() => undefined);
      }
    }
  }
}
