import {
  degreesToRadians,
  dopplerFactor,
  eciToEcf,
  ecfToLookAngles,
  geodeticToEcf,
  gstime,
  propagate,
  radiansToDegrees,
  twoline2satrec,
} from 'satellite.js';
import { DemodMode, STATION_QTH } from '../types/sdr';

export interface TrackedSatelliteDef {
  noradId: number;
  name: string;
  downlinkFreqHz: number;
  mode: DemodMode;
  bandwidthHz: number;
  signalLabel: string;
  inactive?: boolean;
  retiredNote?: string;
  tle1: string;
  tle2: string;
}

export interface SkyTrackPoint {
  timeMs: number;
  azDeg: number;
  elDeg: number;
}

export interface SatellitePass {
  id: string;
  noradId: number;
  name: string;
  mode: DemodMode;
  downlinkFreqHz: number;
  bandwidthHz: number;
  signalLabel: string;
  aosMs: number;
  tcaMs: number;
  losMs: number;
  aosAzDeg: number;
  tcaAzDeg: number;
  losAzDeg: number;
  maxElDeg: number;
  direction: string;
  inactive?: boolean;
  retiredNote?: string;
  points: SkyTrackPoint[];
}

export interface LiveSatelliteLook {
  noradId: number;
  azDeg: number;
  elDeg: number;
  rangeKm: number;
  dopplerHz: number;
}

// Fresh Dec 17, 2026 (epoch 26351) NORAD TLEs from CelesTrak as immediate baseline
export const DEFAULT_TRACKED_SATELLITES: TrackedSatelliteDef[] = [
  {
    noradId: 57166,
    name: 'METEOR-M2 3',
    downlinkFreqHz: 137_900_000,
    mode: 'LRPT',
    bandwidthHz: 140_000,
    signalLabel: 'LRPT 72k QPSK · 137.900 MHz',
    tle1: '1 57166U 23091A   26351.34173769 -.00000028  00000+0  65320-5 0  9998',
    tle2: '2 57166  98.5852  42.3342 0003992  14.3084 345.8207 14.24058674180587',
  },
  {
    noradId: 59051,
    name: 'METEOR-M2 4',
    downlinkFreqHz: 137_900_000,
    mode: 'LRPT',
    bandwidthHz: 140_000,
    signalLabel: 'LRPT 72k QPSK · 137.900 MHz',
    tle1: '1 59051U 24039A   26351.28252500 -.00000002  00000+0  18730-4 0  9994',
    tle2: '2 59051  98.7293 308.5138 0007262   9.1178 351.0131 14.22446416145290',
  },
  {
    noradId: 38771,
    name: 'METOP-B',
    downlinkFreqHz: 1_701_300_000,
    mode: 'HRPT',
    bandwidthHz: 1_500_000,
    signalLabel: 'HRPT BPSK · 1701.3 MHz',
    tle1: '1 38771U 12049A   26351.27404998  .00000037  00000+0  36565-4 0  9990',
    tle2: '2 38771  98.6266  38.8873 0002651 153.7963 206.3349 14.21492662739272',
  },
  {
    noradId: 43689,
    name: 'METOP-C',
    downlinkFreqHz: 1_701_300_000,
    mode: 'HRPT',
    bandwidthHz: 1_500_000,
    signalLabel: 'HRPT BPSK · 1701.3 MHz',
    tle1: '1 43689U 18087A   26351.28862039  .00000037  00000+0  36868-4 0  9993',
    tle2: '2 43689  98.7200  48.1674 0001660  81.9421 278.1945 14.21481587420841',
  },
  {
    noradId: 25544,
    name: 'ISS (ZARYA)',
    downlinkFreqHz: 145_800_000,
    mode: 'SSTV',
    bandwidthHz: 12_500,
    signalLabel: 'SSTV PD120 / FM · 145.800 MHz',
    tle1: '1 25544U 98067A   26351.19178611  .00004312  00000+0  83758-4 0  9995',
    tle2: '2 25544  51.6312 114.3483 0006960 137.4510 222.7020 15.49904956600122',
  },
];

const TLE_CACHE_KEY = 'ondeclair_sat_tle_cache_v1';
const TLE_CACHE_MAX_AGE_MS = 6 * 3600 * 1000;

const OBSERVER_GD = {
  longitude: degreesToRadians(STATION_QTH.lon),
  latitude: degreesToRadians(STATION_QTH.lat),
  height: 0.03,
};
const OBSERVER_ECF = geodeticToEcf(OBSERVER_GD);

function azimuthCompass(azDeg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  return dirs[Math.round((((azDeg % 360) + 360) % 360) / 45) % 8];
}

export function loadCachedSatellites(): { sats: TrackedSatelliteDef[]; updatedAt: number | null; source: string } {
  try {
    const raw = localStorage.getItem(TLE_CACHE_KEY);
    if (!raw) return { sats: DEFAULT_TRACKED_SATELLITES, updatedAt: null, source: 'TLE intégrés' };
    const parsed = JSON.parse(raw) as { updatedAt: number; tles: Record<number, { tle1: string; tle2: string }> };
    if (!parsed?.tles) return { sats: DEFAULT_TRACKED_SATELLITES, updatedAt: null, source: 'TLE intégrés' };
    const sats = DEFAULT_TRACKED_SATELLITES.map((s) => {
      const hit = parsed.tles[s.noradId];
      return hit ? { ...s, tle1: hit.tle1, tle2: hit.tle2 } : s;
    });
    return {
      sats,
      updatedAt: parsed.updatedAt ?? null,
      source: 'CelesTrak (cache)',
    };
  } catch {
    return { sats: DEFAULT_TRACKED_SATELLITES, updatedAt: null, source: 'TLE intégrés' };
  }
}

export function isTleCacheFresh(updatedAt: number | null): boolean {
  return updatedAt !== null && Date.now() - updatedAt < TLE_CACHE_MAX_AGE_MS;
}

export async function fetchLiveCelesTrakTles(): Promise<{
  sats: TrackedSatelliteDef[];
  updatedAt: number;
  source: string;
}> {
  const urls = [
    'https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=tle',
    'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle',
  ];

  const tles: Record<number, { tle1: string; tle2: string }> = {};
  const wantedIds = new Set(DEFAULT_TRACKED_SATELLITES.map((s) => s.noradId));

  const results = await Promise.allSettled(
    urls.map(async (u) => {
      const resp = await fetch(u);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return resp.text();
    })
  );

  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    const lines = res.value
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    for (let i = 0; i + 1 < lines.length; i++) {
      const l1 = lines[i];
      const l2 = lines[i + 1];
      if (l1.startsWith('1 ') && l2.startsWith('2 ')) {
        const noradId = parseInt(l1.slice(2, 7).trim(), 10);
        if (wantedIds.has(noradId)) {
          tles[noradId] = { tle1: l1, tle2: l2 };
        }
      }
    }
  }

  if (Object.keys(tles).length === 0) {
    throw new Error('Aucun TLE récupéré depuis CelesTrak');
  }

  const updatedAt = Date.now();
  try {
    localStorage.setItem(TLE_CACHE_KEY, JSON.stringify({ updatedAt, tles }));
  } catch {
    // ignore storage errors
  }

  const sats = DEFAULT_TRACKED_SATELLITES.map((s) => {
    const hit = tles[s.noradId];
    return hit ? { ...s, tle1: hit.tle1, tle2: hit.tle2 } : s;
  });

  return { sats, updatedAt, source: 'CelesTrak Live' };
}

export function computeLiveLookAngle(sat: TrackedSatelliteDef, timeMs: number): LiveSatelliteLook | null {
  const satrec = twoline2satrec(sat.tle1, sat.tle2);
  const date = new Date(timeMs);
  const pv = propagate(satrec, date);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;

  const gmst = gstime(date);
  const posEcf = eciToEcf(pv.position, gmst);
  const look = ecfToLookAngles(OBSERVER_GD, posEcf);

  let dopplerHz = 0;
  if (pv.velocity && typeof pv.velocity !== 'boolean') {
    const velEcf = eciToEcf(pv.velocity, gmst);
    const factor = dopplerFactor(OBSERVER_ECF, posEcf, velEcf);
    dopplerHz = Math.round(sat.downlinkFreqHz * (factor - 1));
  }

  return {
    noradId: sat.noradId,
    azDeg: (radiansToDegrees(look.azimuth) + 360) % 360,
    elDeg: radiansToDegrees(look.elevation),
    rangeKm: Math.round(look.rangeSat),
    dopplerHz,
  };
}

export function predictUpcomingPasses(
  sats: TrackedSatelliteDef[],
  nowMs: number,
  hoursAhead = 24,
  minMaxElDeg = 8
): SatellitePass[] {
  const endMs = nowMs + hoursAhead * 3600 * 1000;
  // Start 15 min in the past so any active pass in progress is captured cleanly from AOS
  const scanStartMs = nowMs - 15 * 60 * 1000;
  const stepMs = 20_000;
  const passes: SatellitePass[] = [];

  for (const sat of sats) {
    const satrec = twoline2satrec(sat.tle1, sat.tle2);

    const evalEl = (tMs: number): { azDeg: number; elDeg: number } | null => {
      const d = new Date(tMs);
      const pv = propagate(satrec, d);
      if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
      const posEcf = eciToEcf(pv.position, gstime(d));
      const look = ecfToLookAngles(OBSERVER_GD, posEcf);
      return {
        azDeg: (radiansToDegrees(look.azimuth) + 360) % 360,
        elDeg: radiansToDegrees(look.elevation),
      };
    };

    const refineCrossing = (tLow: number, tHigh: number, rising: boolean): number => {
      let lo = tLow;
      let hi = tHigh;
      for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) * 0.5;
        const r = evalEl(mid);
        const above = r ? r.elDeg >= 0 : false;
        if (rising) {
          if (above) hi = mid;
          else lo = mid;
        } else {
          if (above) lo = mid;
          else hi = mid;
        }
      }
      return Math.round((lo + hi) * 0.5);
    };

    let inPass = false;
    let aosMs = 0;
    let prevT = scanStartMs;
    let prevAbove = false;

    for (let t = scanStartMs; t <= endMs; t += stepMs) {
      const cur = evalEl(t);
      const above = cur ? cur.elDeg >= 0 : false;

      if (!inPass && above) {
        inPass = true;
        aosMs = t === scanStartMs ? t : refineCrossing(prevT, t, true);
      } else if (inPass && !above) {
        inPass = false;
        const losMs = refineCrossing(prevT, t, false);
        if (losMs >= nowMs) {
          const built = buildPassDetails(sat, evalEl, aosMs, losMs);
          if (built && built.maxElDeg >= minMaxElDeg) {
            passes.push(built);
          }
        }
      }

      prevT = t;
      prevAbove = above;
    }

    if (inPass && prevAbove && endMs >= nowMs) {
      const built = buildPassDetails(sat, evalEl, aosMs, endMs);
      if (built && built.maxElDeg >= minMaxElDeg) {
        passes.push(built);
      }
    }
  }

  return passes.sort((a, b) => a.aosMs - b.aosMs);
}

function buildPassDetails(
  sat: TrackedSatelliteDef,
  evalEl: (tMs: number) => { azDeg: number; elDeg: number } | null,
  aosMs: number,
  losMs: number
): SatellitePass | null {
  const duration = Math.max(10_000, losMs - aosMs);
  const sampleCount = Math.min(48, Math.max(14, Math.round(duration / 15_000)));
  const points: SkyTrackPoint[] = [];
  let maxElDeg = -90;
  let tcaMs = aosMs;
  let tcaAzDeg = 0;

  for (let i = 0; i <= sampleCount; i++) {
    const tMs = Math.round(aosMs + (duration * i) / sampleCount);
    const res = evalEl(tMs);
    if (!res) continue;
    const elClamped = Math.max(0, res.elDeg);
    points.push({ timeMs: tMs, azDeg: res.azDeg, elDeg: elClamped });
    if (res.elDeg > maxElDeg) {
      maxElDeg = res.elDeg;
      tcaMs = tMs;
      tcaAzDeg = res.azDeg;
    }
  }

  if (points.length < 3 || maxElDeg <= 0) return null;

  const aosAzDeg = points[0].azDeg;
  const losAzDeg = points[points.length - 1].azDeg;
  return {
    id: `${sat.noradId}-${aosMs}`,
    noradId: sat.noradId,
    name: sat.name,
    mode: sat.mode,
    downlinkFreqHz: sat.downlinkFreqHz,
    bandwidthHz: sat.bandwidthHz,
    signalLabel: sat.signalLabel,
    aosMs,
    tcaMs,
    losMs,
    aosAzDeg,
    tcaAzDeg,
    losAzDeg,
    maxElDeg: Number(maxElDeg.toFixed(1)),
    direction: `${azimuthCompass(aosAzDeg)} → ${azimuthCompass(losAzDeg)}`,
    inactive: sat.inactive,
    retiredNote: sat.retiredNote,
    points,
  };
}
