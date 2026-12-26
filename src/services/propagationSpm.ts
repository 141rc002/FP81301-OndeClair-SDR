export type PropagationLevelIndex = 0 | 1 | 2 | 3 | 4;

export interface PropagationLevelMeta {
  index: PropagationLevelIndex;
  label: 'Très faible' | 'Faible' | 'Moyen' | 'Bon' | 'Très bon';
  textClass: string;
  bgClass: string;
  borderClass: string;
  barClass: string;
}

export const PROPAGATION_LEVELS: readonly PropagationLevelMeta[] = [
  {
    index: 0,
    label: 'Très faible',
    textClass: 'text-rose-300',
    bgClass: 'bg-rose-500/15',
    borderClass: 'border-rose-500/40',
    barClass: 'bg-rose-400',
  },
  {
    index: 1,
    label: 'Faible',
    textClass: 'text-orange-300',
    bgClass: 'bg-orange-500/15',
    borderClass: 'border-orange-500/40',
    barClass: 'bg-orange-400',
  },
  {
    index: 2,
    label: 'Moyen',
    textClass: 'text-amber-300',
    bgClass: 'bg-amber-500/15',
    borderClass: 'border-amber-500/40',
    barClass: 'bg-amber-400',
  },
  {
    index: 3,
    label: 'Bon',
    textClass: 'text-lime-300',
    bgClass: 'bg-lime-500/15',
    borderClass: 'border-lime-500/40',
    barClass: 'bg-lime-400',
  },
  {
    index: 4,
    label: 'Très bon',
    textClass: 'text-emerald-300',
    bgClass: 'bg-emerald-500/15',
    borderClass: 'border-emerald-500/40',
    barClass: 'bg-emerald-400',
  },
] as const;

export interface PropagationApiData {
  fetchedAtMs: number;
  sfi: number;
  sfi90DayMean: number | null;
  sfiTimeTag: string | null;
  kp: number;
  aRunning: number | null;
  kpTimeTag: string | null;
  kpHistory: Array<{ timeTag: string; kp: number }>;
  rScale: number;
  sScale: number;
  gScale: number;
  rMinorProb: number | null;
  rMajorProb: number | null;
  sProb: number | null;
  gTomorrowMax: number;
}

export interface BandPropagationForecast {
  id: '80-40m' | '30-20m' | '17-15m' | '12-10m';
  label: string;
  range: string;
  day: PropagationLevelMeta;
  night: PropagationLevelMeta;
  highlight?: string;
}

export interface PropagationAssessment {
  overall: PropagationLevelMeta;
  bands: BandPropagationForecast[];
  summary: string;
  geomagLabel: string;
  solarLabel: string;
  auroraNote: string | null;
  blackoutNote: string | null;
}

function clampLevel(val: number): PropagationLevelIndex {
  const r = Math.round(val);
  if (r <= 0) return 0;
  if (r >= 4) return 4;
  return r as PropagationLevelIndex;
}

export function levelMeta(val: number): PropagationLevelMeta {
  return PROPAGATION_LEVELS[clampLevel(val)];
}

/**
 * Estimates daily HF propagation conditions for Saint-Pierre-et-Miquelon (46.8°N)
 * from live NOAA SWPC solar flux (SFI F10.7), planetary Kp index, R/S/G scales,
 * and calendar month (seasonal ionospheric F2/E behavior).
 */
export function assessPropagation(
  data: PropagationApiData,
  date = new Date()
): PropagationAssessment {
  const { sfi, kp, rScale, gScale, sScale } = data;
  const month = date.getUTCMonth() + 1; // 1..12
  const isWinter = month === 11 || month === 12 || month === 1 || month === 2;
  const isSummer = month >= 5 && month <= 8;

  // Geomagnetic penalty (high-mid latitude 46.8°N is sensitive when Kp >= 4)
  const kpPenalty =
    kp >= 6 ? 2.6 : kp >= 5 ? 2.0 : kp >= 4 ? 1.2 : kp >= 3 ? 0.5 : 0;
  // Low Kp slightly favors quiet night low bands
  const quietBonus = kp <= 2 ? 0.35 : 0;

  // Radio blackout penalty during daylight (R1..R5 hits D-layer absorption hard)
  const rPenaltyDay = rScale >= 3 ? 2.8 : rScale === 2 ? 1.9 : rScale === 1 ? 1.0 : 0;
  // Polar cap absorption / high-latitude S-storm penalty
  const sPenalty = sScale >= 2 ? 1.0 : sScale === 1 ? 0.4 : 0;

  // 80-40m (3.5-7 MHz)
  const b80_40Day = 2.1 + (isWinter ? 0.4 : isSummer ? -0.35 : 0) - kpPenalty * 0.7 - rPenaltyDay * 0.9 - sPenalty * 0.5;
  const b80_40Night = 3.2 + (isWinter ? 0.5 : isSummer ? -0.45 : 0) + quietBonus - kpPenalty * 0.85 - sPenalty * 0.4;

  // 30-20m (10-14 MHz) — main all-round HF DX bands
  const sfi20 = sfi >= 150 ? 3.8 : sfi >= 120 ? 3.3 : sfi >= 95 ? 2.8 : sfi >= 80 ? 2.25 : 1.7;
  const b30_20Day = sfi20 + (isWinter ? 0.1 : 0.2) - kpPenalty * 0.85 - rPenaltyDay * 0.7 - sPenalty * 0.5;
  const b30_20Night =
    (sfi >= 140 ? 2.8 : sfi >= 105 ? 2.2 : sfi >= 85 ? 1.5 : 1.0) +
    (isSummer ? 0.55 : isWinter ? -0.55 : 0) +
    quietBonus * 0.5 -
    kpPenalty * 0.9;

  // 17-15m (18-21 MHz)
  const sfi15 = sfi >= 175 ? 3.9 : sfi >= 140 ? 3.2 : sfi >= 115 ? 2.5 : sfi >= 95 ? 1.85 : sfi >= 80 ? 1.25 : 0.6;
  const b17_15Day = sfi15 + (isWinter ? 0.15 : isSummer ? -0.15 : 0.25) - kpPenalty * 0.95 - rPenaltyDay * 0.5 - sPenalty * 0.4;
  const b17_15Night =
    (sfi >= 165 ? 2.0 : sfi >= 125 ? 1.2 : 0.35) +
    (isSummer ? 0.45 : isWinter ? -0.4 : 0) -
    kpPenalty;

  // 12-10m (24-29 MHz) — matches user's outdoor 10/11m dipole!
  const sfi10 = sfi >= 190 ? 3.9 : sfi >= 155 ? 3.2 : sfi >= 130 ? 2.4 : sfi >= 110 ? 1.7 : sfi >= 95 ? 1.1 : sfi >= 80 ? 0.55 : 0.15;
  const b12_10Day = sfi10 + (isWinter ? 0.2 : isSummer ? -0.25 : 0.35) - kpPenalty * 1.1 - rPenaltyDay * 0.35 - sPenalty * 0.4;
  const b12_10Night =
    (sfi >= 180 ? 1.0 : 0.1) +
    (isSummer ? 0.25 : 0) -
    kpPenalty;

  const bands: BandPropagationForecast[] = [
    {
      id: '80-40m',
      label: '80–40 m',
      range: '3.5–7 MHz',
      day: levelMeta(b80_40Day),
      night: levelMeta(b80_40Night),
    },
    {
      id: '30-20m',
      label: '30–20 m',
      range: '10–14 MHz',
      day: levelMeta(b30_20Day),
      night: levelMeta(b30_20Night),
    },
    {
      id: '17-15m',
      label: '17–15 m',
      range: '18–21 MHz',
      day: levelMeta(b17_15Day),
      night: levelMeta(b17_15Night),
    },
    {
      id: '12-10m',
      label: '12–10 m',
      range: '24–29 MHz',
      day: levelMeta(b12_10Day),
      night: levelMeta(b12_10Night),
      highlight: 'Dipôle 10/11m',
    },
  ];

  // Overall daytime HF score weighted toward general HF activity (20m/17-15m/40m/10m)
  const overallScore =
    (Math.max(b80_40Day, b80_40Night) * 0.2 +
      b30_20Day * 0.35 +
      b17_15Day * 0.25 +
      b12_10Day * 0.2);
  const overall = levelMeta(overallScore);

  const solarLabel =
    sfi >= 150
      ? 'Activité solaire élevée'
      : sfi >= 115
        ? 'Activité solaire soutenue'
        : sfi >= 95
          ? 'Activité solaire modérée'
          : 'Flux solaire bas';

  const geomagLabel =
    kp >= 5
      ? `Orage géomagnétique (G${Math.max(1, gScale)})`
      : kp >= 4
        ? 'Champ instable'
        : kp >= 3
          ? 'Champ légèrement agité'
          : 'Champ très calme';

  let summary: string;
  if (rScale >= 2) {
    summary = `Risque d’affaiblissement radio HF diurne (R${rScale}) : privilégiez les bandes hautes après accalmie ou la fin de journée.`;
  } else if (kp >= 5) {
    summary = `Orage géomagnétique en cours (Kp ${kp.toFixed(1)}) : propagation HF très perturbée à Saint-Pierre, surtout vers le nord et l’Europe.`;
  } else if (sfi < 95 && kp <= 2.5) {
    summary = `Champ géomagnétique calme (Kp ${kp.toFixed(1)}) favorable aux bandes basses (80–20 m), mais flux solaire bas (SFI ${sfi}) qui limite le 15–10 m.`;
  } else if (sfi >= 130 && kp <= 3) {
    summary = `Conditions propices au DX longue distance sur 20–10 m en journée (SFI ${sfi}, Kp ${kp.toFixed(1)}).`;
  } else {
    summary = `Conditions intermédiaires : 30–20 m restent les plus fiables de jour, 80–40 m la nuit (SFI ${sfi}, Kp ${kp.toFixed(1)}).`;
  }

  const auroraNote =
    kp >= 5 || gScale >= 1
      ? `Aurore possible (Kp ${kp.toFixed(1)} · G${Math.max(1, gScale)}) — propagation VHF/6m aurorale à surveiller.`
      : data.gTomorrowMax >= 1
        ? `Alerte G${data.gTomorrowMax} prévue prochainement.`
        : null;

  const blackoutNote =
    rScale >= 1
      ? `Absorption ionosphérique R${rScale} active.`
      : data.rMinorProb !== null && data.rMinorProb >= 25
        ? `Prob. sursaut R1–R2 : ${data.rMinorProb}%.`
        : null;

  return {
    overall,
    bands,
    summary,
    geomagLabel,
    solarLabel,
    auroraNote,
    blackoutNote,
  };
}

export async function fetchPropagation(): Promise<PropagationApiData> {
  const res = await fetch('/api/propagation', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as PropagationApiData;
}
