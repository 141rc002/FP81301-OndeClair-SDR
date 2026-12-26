// Real live weather & marine data service for Saint-Pierre-et-Miquelon (FP81301 / LFVP)
// Uses free, key-less Open-Meteo APIs (CORS-enabled) comparing 4 major NWP models:
//   - gem_seamless:         ECCC Canada GEM / HRDPS (2.5 km high-res over Newfoundland & SPM!)
//   - meteofrance_seamless: Météo-France ARPEGE / AROME
//   - ecmwf_ifs025:         ECMWF IFS 0.25° (European gold standard)
//   - gfs_seamless:         NOAA GFS (same base model used by Windfinder)
// Plus Open-Meteo Marine API for wave height, swell, period, direction & SST.

import { STATION_QTH } from '../types/sdr';

export type WeatherModelId =
  | 'gem_seamless'
  | 'meteofrance_seamless'
  | 'ecmwf_ifs025'
  | 'gfs_seamless';

export interface WeatherModelMeta {
  id: WeatherModelId;
  shortLabel: string;
  label: string;
  resolution: string;
  note: string;
}

export const WEATHER_MODELS: WeatherModelMeta[] = [
  {
    id: 'gem_seamless',
    shortLabel: 'ECCC GEM',
    label: 'Canada ECCC · GEM / HRDPS',
    resolution: '2.5 km',
    note: 'Maille la plus fine couvrant Terre-Neuve & Saint-Pierre-et-Miquelon.',
  },
  {
    id: 'meteofrance_seamless',
    shortLabel: 'Météo-France',
    label: 'Météo-France · ARPEGE',
    resolution: '~10 km',
    note: 'Modèle de référence national (pour les vigilances officielles, voir meteofrance.pm).',
  },
  {
    id: 'ecmwf_ifs025',
    shortLabel: 'ECMWF',
    label: 'ECMWF · IFS 0.25°',
    resolution: '~25 km',
    note: 'Référence européenne mondiale pour les dépressions de l’Atlantique Nord.',
  },
  {
    id: 'gfs_seamless',
    shortLabel: 'GFS / Windfinder',
    label: 'NOAA GFS (base Windfinder)',
    resolution: '~13 km',
    note: 'Modèle global utilisé par Windfinder — lisse un peu les rafales locales.',
  },
];

export interface CurrentWeatherData {
  timeIso: string;
  tempC: number;
  feelsLikeC: number;
  humidityPct: number;
  dewPointC: number;
  precipMm: number;
  cloudPct: number;
  pressureMslHpa: number;
  pressureTrend: 'up' | 'down' | 'flat';
  windKt: number;
  windKmh: number;
  windGustKt: number;
  windGustKmh: number;
  windDirDeg: number;
  weatherCode: number;
}

export interface HourlyWeatherPoint {
  timeIso: string;
  hourLabel: string;
  tempC: number;
  windKt: number;
  windGustKt: number;
  windDirDeg: number;
  precipMm: number;
  cloudPct: number;
  pressureMslHpa: number;
  weatherCode: number;
  waveHeightM?: number;
}

export interface ModelForecastResult {
  model: WeatherModelId;
  current: CurrentWeatherData;
  hourly24: HourlyWeatherPoint[];
}

export interface MarineData {
  timeIso: string;
  waveHeightM: number;
  waveDirDeg: number;
  wavePeriodS: number;
  swellHeightM: number;
  windWaveHeightM: number;
  seaSurfaceTempC: number;
  hourlyWaveMap: Record<string, number>;
}

export interface SpmWeatherBundle {
  fetchedAtMs: number;
  timezone: string;
  models: Partial<Record<WeatherModelId, ModelForecastResult>>;
  marine: MarineData | null;
  errors: string[];
}

export function describeWmoCode(code: number): { label: string; icon: string } {
  if (code === 0) return { label: 'Ciel dégagé', icon: '☀️' };
  if (code === 1) return { label: 'Peu nuageux', icon: '🌤️' };
  if (code === 2) return { label: 'Partiellement nuageux', icon: '⛅' };
  if (code === 3) return { label: 'Couvert', icon: '☁️' };
  if (code === 45 || code === 48) return { label: 'Brouillard', icon: '🌫️' };
  if (code >= 51 && code <= 55) return { label: 'Bruine', icon: '🌦️' };
  if (code === 56 || code === 57) return { label: 'Bruine verglaçante', icon: '🌧️' };
  if (code >= 61 && code <= 65) return { label: code === 65 ? 'Pluie forte' : 'Pluie', icon: '🌧️' };
  if (code === 66 || code === 67) return { label: 'Pluie verglaçante', icon: '🧊' };
  if (code >= 71 && code <= 75) return { label: code === 75 ? 'Neige forte' : 'Neige', icon: '🌨️' };
  if (code === 77) return { label: 'Neige en grains', icon: '🌨️' };
  if (code >= 80 && code <= 82) return { label: 'Averses de pluie', icon: '🌦️' };
  if (code === 85 || code === 86) return { label: 'Averses de neige', icon: '🌨️' };
  if (code >= 95) return { label: 'Orage', icon: '⛈️' };
  return { label: `Code WMO ${code}`, icon: '🌡️' };
}

const COMPASS_FR = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];

export function degToCompassFr(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  return COMPASS_FR[Math.round(norm / 22.5) % 16];
}

function calcDewPointC(tempC: number, rhPct: number): number {
  const rh = Math.max(1, Math.min(100, rhPct));
  const a = 17.27;
  const b = 237.7;
  const alpha = (a * tempC) / (b + tempC) + Math.log(rh / 100);
  return Math.round(((b * alpha) / (a - alpha)) * 10) / 10;
}

function ktToKmh(kt: number): number {
  return Math.round(kt * 1.852);
}

async function fetchModel(modelId: WeatherModelId): Promise<ModelForecastResult> {
  const lat = STATION_QTH.lat;
  const lon = STATION_QTH.lon;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&hourly=temperature_2m,precipitation,cloud_cover,pressure_msl,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&models=${modelId}&wind_speed_unit=kn&forecast_days=2&timezone=America%2FMiquelon`;

  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${modelId})`);
  const json = await res.json();
  const c = json.current ?? {};
  const h = json.hourly ?? {};
  const times: string[] = Array.isArray(h.time) ? h.time : [];

  const curTime = String(c.time ?? '');
  const curHourPrefix = curTime.slice(0, 13);
  let startIdx = times.findIndex((t) => t.slice(0, 13) >= curHourPrefix);
  if (startIdx < 0) startIdx = 0;

  const hourly24: HourlyWeatherPoint[] = [];
  for (let i = startIdx; i < Math.min(times.length, startIdx + 24); i++) {
    const tIso = times[i];
    hourly24.push({
      timeIso: tIso,
      hourLabel: tIso.slice(11, 16),
      tempC: Number(h.temperature_2m?.[i] ?? 0),
      windKt: Number(h.wind_speed_10m?.[i] ?? 0),
      windGustKt: Number(h.wind_gusts_10m?.[i] ?? 0),
      windDirDeg: Number(h.wind_direction_10m?.[i] ?? 0),
      precipMm: Number(h.precipitation?.[i] ?? 0),
      cloudPct: Number(h.cloud_cover?.[i] ?? 0),
      pressureMslHpa: Number(h.pressure_msl?.[i] ?? 1013),
      weatherCode: Number(h.weather_code?.[i] ?? 0),
    });
  }

  const pNow = Number(c.pressure_msl ?? 1013);
  const p3h = hourly24[3]?.pressureMslHpa ?? pNow;
  const pDiff = p3h - pNow;
  const pressureTrend: 'up' | 'down' | 'flat' =
    pDiff >= 1.0 ? 'up' : pDiff <= -1.0 ? 'down' : 'flat';

  const tempC = Number(c.temperature_2m ?? 0);
  const humidityPct = Number(c.relative_humidity_2m ?? 0);
  const windKt = Number(c.wind_speed_10m ?? 0);
  const windGustKt = Number(c.wind_gusts_10m ?? windKt);

  return {
    model: modelId,
    current: {
      timeIso: curTime,
      tempC: Math.round(tempC * 10) / 10,
      feelsLikeC: Math.round(Number(c.apparent_temperature ?? tempC) * 10) / 10,
      humidityPct: Math.round(humidityPct),
      dewPointC: calcDewPointC(tempC, humidityPct),
      precipMm: Math.round(Number(c.precipitation ?? 0) * 100) / 100,
      cloudPct: Math.round(Number(c.cloud_cover ?? 0)),
      pressureMslHpa: Math.round(pNow * 10) / 10,
      pressureTrend,
      windKt: Math.round(windKt * 10) / 10,
      windKmh: ktToKmh(windKt),
      windGustKt: Math.round(windGustKt * 10) / 10,
      windGustKmh: ktToKmh(windGustKt),
      windDirDeg: Math.round(Number(c.wind_direction_10m ?? 0)),
      weatherCode: Number(c.weather_code ?? 0),
    },
    hourly24,
  };
}

async function fetchMarine(): Promise<MarineData> {
  const lat = STATION_QTH.lat;
  const lon = STATION_QTH.lon;
  const url =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
    `&current=wave_height,wave_direction,wave_period,swell_wave_height,wind_wave_height,sea_surface_temperature` +
    `&hourly=wave_height&forecast_days=2&timezone=America%2FMiquelon`;

  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} (marine)`);
  const json = await res.json();
  const c = json.current ?? {};
  const h = json.hourly ?? {};
  const hourlyWaveMap: Record<string, number> = {};
  if (Array.isArray(h.time)) {
    for (let i = 0; i < h.time.length; i++) {
      const val = Number(h.wave_height?.[i]);
      if (Number.isFinite(val)) {
        hourlyWaveMap[String(h.time[i]).slice(0, 13)] = val;
      }
    }
  }
  return {
    timeIso: String(c.time ?? ''),
    waveHeightM: Math.round(Number(c.wave_height ?? 0) * 100) / 100,
    waveDirDeg: Math.round(Number(c.wave_direction ?? 0)),
    wavePeriodS: Math.round(Number(c.wave_period ?? 0) * 10) / 10,
    swellHeightM: Math.round(Number(c.swell_wave_height ?? 0) * 100) / 100,
    windWaveHeightM: Math.round(Number(c.wind_wave_height ?? 0) * 100) / 100,
    seaSurfaceTempC: Math.round(Number(c.sea_surface_temperature ?? 0) * 10) / 10,
    hourlyWaveMap,
  };
}

export async function fetchSpmWeatherBundle(): Promise<SpmWeatherBundle> {
  const errors: string[] = [];
  const [mResults, marineRes] = await Promise.all([
    Promise.allSettled(WEATHER_MODELS.map((m) => fetchModel(m.id))),
    fetchMarine().catch((err) => {
      errors.push(`Marine : ${err instanceof Error ? err.message : 'indisponible'}`);
      return null;
    }),
  ]);

  const models: Partial<Record<WeatherModelId, ModelForecastResult>> = {};
  mResults.forEach((res, idx) => {
    const id = WEATHER_MODELS[idx].id;
    if (res.status === 'fulfilled') {
      const data = res.value;
      if (marineRes) {
        data.hourly24 = data.hourly24.map((pt) => ({
          ...pt,
          waveHeightM: marineRes.hourlyWaveMap[pt.timeIso.slice(0, 13)],
        }));
      }
      models[id] = data;
    } else {
      errors.push(`${WEATHER_MODELS[idx].shortLabel} indisponible`);
    }
  });

  return {
    fetchedAtMs: Date.now(),
    timezone: 'America/Miquelon',
    models,
    marine: marineRes,
    errors,
  };
}
