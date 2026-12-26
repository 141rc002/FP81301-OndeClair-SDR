import { decodeFT4, decodeFT8, FT8History, HashCallBook } from '@e04/ft8ts';
import type { DigitalMessage } from '../types/sdr';
import { resolveWeakSignalDxInfo } from './dxccLookup';
import { decodeWsprAudio } from './wsprCodec';

export type WeakSignalWorkerMode = 'FT8' | 'FT4' | 'WSPR';

export interface WeakSignalWorkerRequest {
  id: number;
  mode: WeakSignalWorkerMode;
  samples12k: Float32Array;
  slotStartMs: number;
  utc: string;
}

export interface WeakSignalWorkerResponse {
  id: number;
  mode: WeakSignalWorkerMode;
  decodes: DigitalMessage[];
}

const hashCallBook = new HashCallBook();
const ft8History = new FT8History();
const dxGridCache = new Map<string, string>();

function enrichMessage(
  base: DigitalMessage,
  mode: WeakSignalWorkerMode
): DigitalMessage {
  const dx = resolveWeakSignalDxInfo(mode, base.message, dxGridCache);
  if (!dx) return base;
  return {
    ...base,
    country: dx.country,
    distanceKm: dx.distanceKm,
    distanceExact: dx.distanceExact,
    dxGrid: dx.grid,
  };
}

export function runWeakSignalDecodeSync(req: WeakSignalWorkerRequest): WeakSignalWorkerResponse {
  const { id, mode, samples12k, slotStartMs, utc } = req;
  const decodes: DigitalMessage[] = [];

  if (mode === 'FT8') {
    const raw = decodeFT8(samples12k, {
      sampleRate: 12_000,
      freqLow: 200,
      freqHigh: 3000,
      depth: 2,
      hashCallBook,
      history: ft8History,
      slotStart: slotStartMs,
    });
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      decodes.push(
        enrichMessage(
          {
            id: `${slotStartMs}-FT8-${Math.round(r.freq)}-${i}`,
            utc,
            mode: 'FT8',
            snrDb: Math.round(r.snr),
            dtSec: Number(r.dt.toFixed(1)),
            audioFreqHz: Math.round(r.freq),
            message: r.msg,
          },
          'FT8'
        )
      );
    }
  } else if (mode === 'FT4') {
    const raw = decodeFT4(samples12k, {
      sampleRate: 12_000,
      freqLow: 200,
      freqHigh: 3000,
      depth: 2,
      hashCallBook,
    });
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      decodes.push(
        enrichMessage(
          {
            id: `${slotStartMs}-FT4-${Math.round(r.freq)}-${i}`,
            utc,
            mode: 'FT4',
            snrDb: Math.round(r.snr),
            dtSec: Number(r.dt.toFixed(1)),
            audioFreqHz: Math.round(r.freq),
            message: r.msg,
          },
          'FT4'
        )
      );
    }
  } else if (mode === 'WSPR') {
    const raw = decodeWsprAudio(samples12k, 12_000);
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      decodes.push(
        enrichMessage(
          {
            id: `${slotStartMs}-WSPR-${r.freqHz}-${i}`,
            utc,
            mode: 'WSPR',
            snrDb: r.snrDb,
            dtSec: r.dtSec,
            audioFreqHz: r.freqHz,
            message: r.message,
          },
          'WSPR'
        )
      );
    }
  }

  decodes.sort((a, b) => a.audioFreqHz - b.audioFreqHz);
  return { id, mode, decodes };
}

if (typeof window === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = (ev: MessageEvent<WeakSignalWorkerRequest>) => {
    const res = runWeakSignalDecodeSync(ev.data);
    self.postMessage(res);
  };
}
