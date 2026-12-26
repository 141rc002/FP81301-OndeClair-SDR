import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CloudSun,
  Compass,
  Droplets,
  ExternalLink,
  Gauge,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Moon,
  Radio,
  RefreshCw,
  Sun,
  Waves,
  Wind,
  X,
} from 'lucide-react';
import { STATION_QTH } from '../types/sdr';
import {
  degToCompassFr,
  describeWmoCode,
  fetchSpmWeatherBundle,
  SpmWeatherBundle,
  WEATHER_MODELS,
  WeatherModelId,
} from '../services/weatherSpm';
import {
  assessPropagation,
  fetchPropagation,
  PropagationApiData,
  PropagationLevelMeta,
} from '../services/propagationSpm';

function LevelMeter({ level, compact = false }: { level: PropagationLevelMeta; compact?: boolean }) {
  return (
    <div className="flex items-center gap-0.5 shrink-0" aria-label={level.label}>
      {[0, 1, 2, 3, 4].map((idx) => (
        <span
          key={idx}
          className={`h-1.5 rounded-sm transition-colors ${compact ? 'w-2.5' : 'w-3.5'} ${
            idx <= level.index ? level.barClass : 'bg-slate-800'
          }`}
        />
      ))}
    </div>
  );
}

function WindCompassSvg({ dirDeg, speedKt }: { dirDeg: number; speedKt: number }) {
  // Meteorological wind direction = direction wind is blowing FROM.
  return (
    <svg viewBox="0 0 110 110" className="w-24 h-24 shrink-0" aria-label={`Vent du ${dirDeg} degrés`}>
      <circle cx="55" cy="55" r="46" fill="#05070B" stroke="#1e293b" strokeWidth="2" />
      <circle cx="55" cy="55" r="34" fill="none" stroke="#1e293b" strokeDasharray="2 4" />
      <text x="55" y="18" textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="monospace">N</text>
      <text x="55" y="99" textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">S</text>
      <text x="15" y="58" textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">O</text>
      <text x="95" y="58" textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">E</text>
      <g transform={`rotate(${dirDeg} 55 55)`}>
        <polygon points="55,14 49,32 61,32" fill="#22d3ee" />
        <line x1="55" y1="30" x2="55" y2="82" stroke="#22d3ee" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="55" cy="82" r="3.5" fill="#0ea5e9" />
      </g>
      <circle cx="55" cy="55" r="16" fill="#0B0E17" stroke="#334155" strokeWidth="1.5" />
      <text x="55" y="54" textAnchor="middle" fill="#f1f5f9" fontSize="11" fontWeight="bold" fontFamily="monospace">
        {Math.round(speedKt)}
      </text>
      <text x="55" y="64" textAnchor="middle" fill="#94a3b8" fontSize="7" fontFamily="monospace">
        KT
      </text>
    </svg>
  );
}

interface WeatherStationModalProps {
  open: boolean;
  onClose: () => void;
  standalone?: boolean;
}

const REFRESH_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const CAM_REFRESH_INTERVAL_MS = 60 * 1000; // 1 minute

interface SpmWebcamOption {
  id: 'cdg' | 'epi' | 'miq' | 'cap';
  shortLabel: string;
  title: string;
}

const SPM_WEBCAMS: SpmWebcamOption[] = [
  { id: 'cdg', shortLabel: 'Place de Gaulle', title: 'Place du Général de Gaulle · Saint-Pierre' },
  { id: 'epi', shortLabel: "Quai de l'Épi", title: "Quai de l'Épi · Saint-Pierre" },
  { id: 'miq', shortLabel: 'Miquelon', title: 'Place des Ardilliers · Miquelon' },
  { id: 'cap', shortLabel: 'Cap', title: 'Cap de Miquelon' },
];

export function WeatherStationModal({ open, onClose, standalone = false }: WeatherStationModalProps) {
  const [bundle, setBundle] = useState<SpmWeatherBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedModel, setSelectedModel] = useState<WeatherModelId>('gem_seamless');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [selectedCam, setSelectedCam] = useState<SpmWebcamOption['id']>('cdg');
  const [camTick, setCamTick] = useState<number>(() => Date.now());
  const [camLoading, setCamLoading] = useState(true);
  const [camError, setCamError] = useState(false);
  const [camUpdatedAt, setCamUpdatedAt] = useState<number | null>(null);
  const [camExpanded, setCamExpanded] = useState(false);

  const [propData, setPropData] = useState<PropagationApiData | null>(null);
  const [propLoading, setPropLoading] = useState(false);
  const [propError, setPropError] = useState(false);

  const loadPropagation = useCallback(async () => {
    setPropLoading(true);
    try {
      const next = await fetchPropagation();
      setPropData(next);
      setPropError(false);
    } catch {
      setPropError(true);
    } finally {
      setPropLoading(false);
    }
  }, []);

  const loadWeather = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchSpmWeatherBundle();
      setBundle(next);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRefreshAll = useCallback(() => {
    loadWeather();
    loadPropagation();
  }, [loadWeather, loadPropagation]);

  const refreshWebcam = useCallback(() => {
    setCamLoading(true);
    setCamError(false);
    setCamTick(Date.now());
  }, []);

  useEffect(() => {
    if (!open) return;
    loadWeather();
    const id = window.setInterval(loadWeather, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [open, loadWeather]);

  useEffect(() => {
    if (!open) return;
    loadPropagation();
    const id = window.setInterval(loadPropagation, 15 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [open, loadPropagation]);

  useEffect(() => {
    if (!open) return;
    refreshWebcam();
    const id = window.setInterval(refreshWebcam, CAM_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [open, refreshWebcam]);

  // Dragging inside main screen
  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      if (!dragRef.current) return;
      setPos({
        x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
        y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setIsFullscreen(false);
    }
  }, [open]);

  // Keep fullscreen button synced with Escape / F11 / OS fullscreen changes
  useEffect(() => {
    if (!standalone) return;
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [standalone]);

  const handleToggleFullscreen = async () => {
    if (standalone) {
      if (document.fullscreenElement) {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore exit error
        }
        setIsFullscreen(false);
      } else {
        try {
          await document.documentElement.requestFullscreen();
          setIsFullscreen(true);
        } catch {
          setIsFullscreen(false);
        }
      }
      return;
    }

    setIsFullscreen((prev) => !prev);
  };

  const handleOpenSecondScreen = () => {
    const targetW = Math.min(1440, Math.max(1024, window.screen.availWidth - 120));
    const targetH = Math.min(920, Math.max(760, window.screen.availHeight - 100));
    const popup = window.open(
      '/?view=meteo',
      'ondeclair_spm_meteo',
      `popup=yes,width=${targetW},height=${targetH},resizable=yes,scrollbars=yes`
    );
    if (popup) {
      popup.opener = null;
      try {
        popup.focus();
      } catch {
        // Ignore focus restriction
      }
      onClose();
    }
  };

  if (!open) return null;

  const isFullLayout = standalone || isFullscreen;
  const activeModel =
    bundle?.models[selectedModel] ??
    bundle?.models.gem_seamless ??
    bundle?.models.meteofrance_seamless ??
    bundle?.models.ecmwf_ifs025 ??
    bundle?.models.gfs_seamless ??
    null;
  const activeMeta =
    WEATHER_MODELS.find((m) => m.id === (activeModel?.model ?? selectedModel)) ?? WEATHER_MODELS[0];
  const wmo = activeModel ? describeWmoCode(activeModel.current.weatherCode) : null;
  const marine = bundle?.marine ?? null;
  const updatedStr = bundle
    ? new Date(bundle.fetchedAtMs).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Miquelon',
      })
    : '--:--';
  const activeCam = SPM_WEBCAMS.find((c) => c.id === selectedCam) ?? SPM_WEBCAMS[0];
  const camUrl = `/api/webcam/${activeCam.id}?t=${camTick}`;
  const camUpdatedStr = camUpdatedAt
    ? new Date(camUpdatedAt).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'America/Miquelon',
      })
    : '--:--';
  const propAssessment = propData ? assessPropagation(propData) : null;
  const propUpdatedStr = propData
    ? new Date(propData.fetchedAtMs).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Miquelon',
      })
    : '--:--';

  const modalCard = (
    <div
      style={isFullLayout ? undefined : { transform: `translate(${pos.x}px, ${pos.y}px)` }}
      className={`bg-[#0B0E17] border border-slate-700/90 shadow-2xl flex flex-col overflow-hidden ${
        isFullLayout
          ? 'rounded-none border-0 w-screen h-screen max-w-none max-h-none'
          : 'rounded-xl w-full max-w-5xl max-h-[88vh]'
      }`}
    >
      {/* Header (draggable inside main screen + true fullscreen + standalone 2nd-screen tab) */}
      <div
        onPointerDown={(e) => {
          if (isFullLayout) return;
          if ((e.target as HTMLElement).closest('button,a')) return;
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pos.x,
            origY: pos.y,
          };
        }}
        className={`px-4 py-3 bg-[#07090E] border-b border-slate-800 flex items-center justify-between gap-2 shrink-0 ${
          isFullLayout ? '' : 'cursor-move select-none'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {!isFullLayout && <GripHorizontal className="w-4 h-4 text-slate-600 shrink-0" />}
          <CloudSun className="w-4 h-4 text-cyan-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 truncate">
              Station Météo · Saint-Pierre-et-Miquelon (LFVP)
            </h2>
            <p className="text-[11px] font-mono text-slate-400 truncate">
              {STATION_QTH.lat.toFixed(3)}°N, {Math.abs(STATION_QTH.lon).toFixed(3)}°O · Maj {updatedStr} (heure locale · auto 10 min)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading && propLoading}
            title="Actualiser immédiatement les données météo et propagation HF"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 bg-[#0B0E17] text-xs font-medium text-slate-200 hover:border-cyan-500/45 hover:text-cyan-200 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || propLoading ? 'animate-spin' : ''}`} />
            Actualiser
          </button>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            title={isFullscreen ? 'Quitter le plein écran' : 'Agrandir en plein écran'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 bg-[#0B0E17] text-xs font-medium text-slate-200 hover:border-cyan-500/45 hover:text-cyan-200"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            {isFullscreen ? 'Réduire' : 'Plein écran'}
          </button>

          {!standalone ? (
            <button
              type="button"
              onClick={handleOpenSecondScreen}
              title="Ouvrir la météo dans une fenêtre flottante indépendante (plein écran possible sur le 2ᵉ écran) et dégager le récepteur"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-cyan-500/35 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              2ᵉ écran
            </button>
          ) : (
            <a
              href="/"
              title="Ouvrir le récepteur SDR principal"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-cyan-500/35 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
            >
              <Radio className="w-3.5 h-3.5" />
              Récepteur
            </a>
          )}

          {!standalone && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Fermer la station météo"
              className="p-1.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/10"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className={`flex-1 overflow-y-auto ${isFullLayout ? 'p-3 space-y-2.5 flex flex-col min-h-0' : 'p-4 space-y-4'}`}>
        {/* Model selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[#07090E] border border-slate-800">
            {WEATHER_MODELS.map((m) => {
              const active = selectedModel === m.id;
              const ok = !!bundle?.models[m.id];
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedModel(m.id)}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/45'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  } ${!ok && bundle ? 'opacity-50' : ''}`}
                >
                  {m.shortLabel}
                  <span className="ml-1 text-[10px] font-mono text-slate-400">{m.resolution}</span>
                </button>
              );
            })}
          </div>
          <span className="text-[11px] text-slate-400">{activeMeta.note}</span>
        </div>

        {!activeModel ? (
          <div className="p-8 text-center text-sm text-slate-400">
            {loading ? 'Chargement des données météo en direct pour Saint-Pierre…' : 'Impossible de joindre Open-Meteo pour le moment. Cliquez sur Actualiser.'}
          </div>
        ) : (
          <div
            className={
              isFullLayout
                ? 'flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_315px] xl:grid-cols-[minmax(0,1fr)_345px] gap-3 items-stretch'
                : 'space-y-4'
            }
          >
            {/* Main column: 4 cockpit cards, webcam, 24h forecast, 4-model comparison */}
            <div className={isFullLayout ? 'flex flex-col gap-2.5 min-w-0 min-h-0' : 'space-y-4'}>
              {/* Top cockpit cards */}
              <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 ${isFullLayout ? 'gap-2.5 shrink-0' : 'gap-3'}`}>
                {/* Temp & condition */}
                <div className={`${isFullLayout ? 'p-3' : 'p-3.5'} rounded-xl bg-[#07090E] border border-slate-800 flex flex-col justify-between`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-slate-400">
                        Conditions · {activeMeta.shortLabel}
                      </div>
                      <div className="mt-1 text-3xl font-mono font-bold text-slate-100 tabular-nums">
                        {activeModel.current.tempC.toFixed(1)}°C
                      </div>
                    </div>
                    <span className="text-3xl leading-none" aria-hidden="true">
                      {wmo?.icon}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-xs">
                    <div className="text-cyan-300 font-medium">{wmo?.label}</div>
                    <div className="text-slate-400 font-mono text-[11px]">
                      Ressenti {activeModel.current.feelsLikeC.toFixed(1)}°C · Rosée {activeModel.current.dewPointC.toFixed(1)}°C
                    </div>
                  </div>
                </div>

                {/* Wind Compass */}
                <div className={`${isFullLayout ? 'p-3' : 'p-3.5'} rounded-xl bg-[#07090E] border border-slate-800 flex items-center gap-3`}>
                  <WindCompassSvg
                    dirDeg={activeModel.current.windDirDeg}
                    speedKt={activeModel.current.windKt}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Wind className="w-3.5 h-3.5 text-cyan-400" />
                      Vent
                    </div>
                    <div className="font-mono text-base font-bold text-cyan-300 tabular-nums">
                      {activeModel.current.windKmh} km/h
                    </div>
                    <div className="font-mono text-[11px] text-amber-300 tabular-nums">
                      Raf. {activeModel.current.windGustKt} kt ({activeModel.current.windGustKmh} km/h)
                    </div>
                    <div className="font-mono text-[11px] text-slate-400">
                      {degToCompassFr(activeModel.current.windDirDeg)} · {activeModel.current.windDirDeg}°
                    </div>
                  </div>
                </div>

                {/* Pressure & humidity */}
                <div className={`${isFullLayout ? 'p-3 space-y-1.5' : 'p-3.5 space-y-2'} rounded-xl bg-[#07090E] border border-slate-800`}>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <Gauge className="w-3.5 h-3.5 text-emerald-400" />
                    Baromètre (mer)
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-mono font-bold text-emerald-300 tabular-nums">
                      {activeModel.current.pressureMslHpa.toFixed(1)}
                    </span>
                    <span className="text-xs font-mono text-slate-400">hPa</span>
                    <span className="text-xs font-mono text-amber-300">
                      {activeModel.current.pressureTrend === 'up'
                        ? '↗'
                        : activeModel.current.pressureTrend === 'down'
                          ? '↘'
                          : '→'}
                    </span>
                  </div>
                  <div className="pt-1 border-t border-slate-800/80 grid grid-cols-2 gap-1 text-[11px] font-mono text-slate-300">
                    <span className="flex items-center gap-1">
                      <Droplets className="w-3 h-3 text-sky-400" />
                      {activeModel.current.humidityPct}%
                    </span>
                    <span>Nuages {activeModel.current.cloudPct}%</span>
                    <span className="col-span-2 text-sky-300">
                      Précip. {activeModel.current.precipMm} mm
                    </span>
                  </div>
                </div>

                {/* Marine / Waves */}
                <div className={`${isFullLayout ? 'p-3 space-y-1' : 'p-3.5 space-y-1.5'} rounded-xl bg-[#07090E] border border-slate-800`}>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <Waves className="w-3.5 h-3.5 text-sky-400" />
                    Météo Marine
                  </div>
                  {marine ? (
                    <>
                      <div className="flex items-baseline gap-2">
                        <span className="text-2xl font-mono font-bold text-sky-300 tabular-nums">
                          {marine.waveHeightM.toFixed(2)} m
                        </span>
                        <span className="text-xs font-mono text-slate-400">
                          {marine.wavePeriodS.toFixed(1)} s
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-300 space-y-0.5">
                        <div>Houle : {marine.swellHeightM.toFixed(2)} m · Mer vent : {marine.windWaveHeightM.toFixed(2)} m</div>
                        <div className="flex items-center gap-1 text-slate-400">
                          <Compass className="w-3 h-3" />
                          {degToCompassFr(marine.waveDirDeg)} ({marine.waveDirDeg}°)
                        </div>
                        <div className="text-cyan-300">Eau : {marine.seaSurfaceTempC.toFixed(1)}°C</div>
                      </div>
                    </>
                  ) : (
                    <div className="text-xs text-slate-500">Données marines indisponibles</div>
                  )}
                </div>
              </div>

              {/* In compact modal only, show horizontal propagation card above webcam */}
              {!isFullLayout && (
                <div className="rounded-xl bg-[#07090E] border border-slate-800 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Radio className="w-4 h-4 text-cyan-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-100">
                          Propagation HF du jour · Saint-Pierre (GN16vs)
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          Données solaires réelles NOAA SWPC · Maj {propUpdatedStr} (auto 15 min)
                        </div>
                      </div>
                    </div>

                    {propAssessment && (
                      <div className="flex items-center gap-2.5">
                        <LevelMeter level={propAssessment.overall} />
                        <span
                          className={`px-2 py-0.5 rounded border text-xs font-mono font-semibold ${propAssessment.overall.bgClass} ${propAssessment.overall.borderClass} ${propAssessment.overall.textClass}`}
                        >
                          {propAssessment.overall.label}
                        </span>
                      </div>
                    )}
                  </div>

                  {!propData || !propAssessment ? (
                    <div className="py-3 text-xs text-slate-400 flex items-center justify-between gap-2">
                      <span>
                        {propError
                          ? 'Indices solaires NOAA temporairement indisponibles. Cliquez sur Actualiser.'
                          : 'Chargement des indices solaires NOAA SWPC…'}
                      </span>
                      {propLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400" />}
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#0B0E17] border border-slate-800/80 text-xs font-mono">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span>
                            <span className="text-slate-400">SFI :</span>{' '}
                            <strong className="text-amber-300 tabular-nums">{propData.sfi}</strong>
                            {propData.sfi90DayMean !== null && (
                              <span className="text-[10px] text-slate-500">
                                {' '}(moy. 90j : {propData.sfi90DayMean})
                              </span>
                            )}
                          </span>
                          <span>
                            <span className="text-slate-400">Kp :</span>{' '}
                            <strong
                              className={`tabular-nums ${
                                propData.kp >= 5
                                  ? 'text-rose-300'
                                  : propData.kp >= 4
                                    ? 'text-orange-300'
                                    : 'text-emerald-300'
                              }`}
                            >
                              {propData.kp.toFixed(1)}
                            </strong>
                          </span>
                          {propData.aRunning !== null && (
                            <span>
                              <span className="text-slate-400">A :</span>{' '}
                              <strong className="text-slate-200 tabular-nums">{propData.aRunning}</strong>
                            </span>
                          )}
                          <span className="text-slate-300">
                            R{propData.rScale} · S{propData.sScale} · G{propData.gScale}
                          </span>
                        </div>

                        {propData.kpHistory.length > 0 && (
                          <div className="flex items-end gap-0.5 h-5" title="Tendance Kp (dernières 24 h)">
                            <span className="text-[9px] text-slate-500 mr-1 self-center">Kp 24h</span>
                            {propData.kpHistory.map((pt) => {
                              const hPct = Math.max(18, Math.min(100, (pt.kp / 7) * 100));
                              const color =
                                pt.kp >= 5
                                  ? 'bg-rose-400'
                                  : pt.kp >= 4
                                    ? 'bg-orange-400'
                                    : pt.kp >= 3
                                      ? 'bg-amber-400'
                                      : 'bg-emerald-400';
                              return (
                                <span
                                  key={pt.timeTag}
                                  title={`${pt.timeTag.slice(11, 16)} UTC : Kp ${pt.kp.toFixed(1)}`}
                                  style={{ height: `${hPct}%` }}
                                  className={`w-1.5 rounded-sm ${color}`}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                        {propAssessment.bands.map((b) => (
                          <div
                            key={b.id}
                            className="p-2.5 rounded-lg bg-[#0B0E17] border border-slate-800/80 space-y-2"
                          >
                            <div className="flex items-baseline justify-between gap-1">
                              <div>
                                <div className="text-xs font-mono font-semibold text-slate-100">
                                  {b.label}
                                </div>
                                <div className="text-[10px] font-mono text-slate-500">{b.range}</div>
                              </div>
                              {b.highlight && (
                                <span className="text-[9px] font-mono text-cyan-300 whitespace-nowrap">
                                  {b.highlight}
                                </span>
                              )}
                            </div>

                            <div className="space-y-1.5 pt-1 border-t border-slate-800/70">
                              <div className="flex items-center justify-between gap-1.5 text-[11px]">
                                <span className="inline-flex items-center gap-1 text-slate-400 shrink-0">
                                  <Sun className="w-3 h-3 text-amber-300" />
                                  Jour
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <LevelMeter level={b.day} compact />
                                  <span className={`font-mono font-medium text-[10px] w-[66px] text-right whitespace-nowrap ${b.day.textClass}`}>
                                    {b.day.label}
                                  </span>
                                </div>
                              </div>
                              <div className="flex items-center justify-between gap-1.5 text-[11px]">
                                <span className="inline-flex items-center gap-1 text-slate-400 shrink-0">
                                  <Moon className="w-3 h-3 text-sky-300" />
                                  Nuit
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <LevelMeter level={b.night} compact />
                                  <span className={`font-mono font-medium text-[10px] w-[66px] text-right whitespace-nowrap ${b.night.textClass}`}>
                                    {b.night.label}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-300">{propAssessment.summary}</span>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                          {propAssessment.blackoutNote && (
                            <span className="text-amber-300">{propAssessment.blackoutNote}</span>
                          )}
                          {propAssessment.auroraNote && (
                            <span className="text-fuchsia-300">{propAssessment.auroraNote}</span>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Live Webcam Card (Place du Général de Gaulle & SPM cams via Cheznoo.net) */}
              <div
                className={`rounded-xl bg-[#07090E] border border-slate-800 overflow-hidden ${
                  isFullLayout && !camExpanded ? 'flex-1 min-h-[220px] flex flex-col' : ''
                }`}
              >
                <div className="px-3.5 py-1.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <Camera className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span className="text-xs font-semibold text-slate-200 truncate">
                      Caméra en direct · {activeCam.title}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex items-center gap-1 p-0.5 rounded bg-[#0B0E17] border border-slate-800">
                      {SPM_WEBCAMS.map((cam) => (
                        <button
                          key={cam.id}
                          type="button"
                          onClick={() => {
                            setSelectedCam(cam.id);
                            setCamLoading(true);
                            setCamError(false);
                            setCamTick(Date.now());
                          }}
                          className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors whitespace-nowrap ${
                            selectedCam === cam.id
                              ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                              : 'text-slate-400 hover:text-slate-200 border border-transparent'
                          }`}
                        >
                          {cam.shortLabel}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={refreshWebcam}
                      disabled={camLoading}
                      title="Rafraîchir la photo maintenant"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-[#0B0E17] text-[11px] font-medium text-slate-200 hover:border-cyan-500/45 hover:text-cyan-200 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${camLoading ? 'animate-spin' : ''}`} />
                      Photo
                    </button>

                    <button
                      type="button"
                      onClick={() => setCamExpanded((prev) => !prev)}
                      title={camExpanded ? 'Réduire la photo' : 'Agrandir la photo'}
                      className="p-1 rounded border border-slate-700 bg-[#0B0E17] text-slate-300 hover:border-cyan-500/45 hover:text-cyan-200"
                    >
                      {camExpanded ? (
                        <Minimize2 className="w-3 h-3" />
                      ) : (
                        <Maximize2 className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                <div className={`relative bg-[#05070B] ${isFullLayout && !camExpanded ? 'flex-1 min-h-0 flex flex-col' : ''}`}>
                  {camError ? (
                    <div className="p-6 text-center space-y-2">
                      <p className="text-xs text-amber-300">
                        La photo de la caméra est momentanément inaccessible.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-3 text-[11px]">
                        <a
                          href="https://www.cheznoo.net/webcams/browse"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                        >
                          Ouvrir sur Cheznoo.net
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <a
                          href="https://www.vision-environnement.com/en/webcam/saint-pierre-et-miquelon/saint-pierre/559-saint-pierre-et-miquelon"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-slate-300 hover:underline"
                        >
                          Vision-Environnement
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCamExpanded((prev) => !prev)}
                      title={camExpanded ? 'Cliquer pour réduire' : 'Cliquer pour agrandir'}
                      className={`block w-full text-left cursor-zoom-in focus:outline-none ${
                        isFullLayout && !camExpanded ? 'flex-1 min-h-0 overflow-hidden' : ''
                      }`}
                    >
                      <img
                        src={camUrl}
                        alt={`Webcam ${activeCam.title}`}
                        onLoad={() => {
                          setCamLoading(false);
                          setCamError(false);
                          setCamUpdatedAt(Date.now());
                        }}
                        onError={() => {
                          setCamLoading(false);
                          setCamError(true);
                        }}
                        className={`w-full bg-[#05070B] transition-all duration-200 ${
                          camExpanded
                            ? isFullLayout
                              ? 'object-contain max-h-[68vh]'
                              : 'object-cover max-h-[520px]'
                            : isFullLayout
                              ? 'object-cover h-full min-h-[190px] max-h-[380px]'
                              : 'object-cover max-h-[260px]'
                        }`}
                      />
                    </button>
                  )}

                  <div className="px-3.5 py-1 bg-[#05070B]/95 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400 shrink-0">
                    <span>
                      Source : Cheznoo.net (SPM Telecom) · Actualisée à {camUpdatedStr} (auto 60 s)
                    </span>
                    <a
                      href="https://www.cheznoo.net/webcams/browse"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                    >
                      Flux vidéo en direct
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              </div>

              {/* 24h Forecast Strip */}
              <div className={`rounded-xl bg-[#07090E] border border-slate-800 ${isFullLayout ? 'p-2.5 space-y-1.5 shrink-0' : 'p-3 space-y-2'}`}>
                <div className="text-xs font-semibold text-slate-200">
                  Prévisions 24 h ({activeMeta.label})
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {activeModel.hourly24.map((pt) => {
                    const ptWmo = describeWmoCode(pt.weatherCode);
                    return (
                      <div
                        key={pt.timeIso}
                        className={`shrink-0 rounded-lg bg-[#0B0E17] border border-slate-800/80 text-center font-mono ${
                          isFullLayout ? 'w-[68px] p-1.5 space-y-0.5' : 'w-[76px] p-2 space-y-1'
                        }`}
                      >
                        <div className="text-[10px] text-slate-400">{pt.hourLabel}</div>
                        <div className={isFullLayout ? 'text-sm leading-none' : 'text-base leading-none'}>
                          {ptWmo.icon}
                        </div>
                        <div className="text-xs font-semibold text-slate-100 tabular-nums">
                          {pt.tempC.toFixed(0)}°
                        </div>
                        <div className="text-[10px] text-cyan-300 tabular-nums">
                          {Math.round(pt.windKt)} kt
                        </div>
                        <div className="text-[9px] text-amber-300/90 tabular-nums">
                          raf {Math.round(pt.windGustKt)}
                        </div>
                        {pt.waveHeightM !== undefined && (
                          <div className="text-[9px] text-sky-300 tabular-nums">
                            ~{pt.waveHeightM.toFixed(1)} m
                          </div>
                        )}
                        {pt.precipMm > 0 && (
                          <div className="text-[9px] text-blue-300 tabular-nums">
                            {pt.precipMm.toFixed(1)} mm
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 4-model comparison table */}
              <div className="rounded-xl bg-[#07090E] border border-slate-800 overflow-hidden shrink-0">
                <div className={`px-3.5 ${isFullLayout ? 'py-1.5' : 'py-2'} border-b border-slate-800 flex flex-wrap items-center justify-between gap-2`}>
                  <span className="text-xs font-semibold text-slate-200">
                    Comparaison en direct des 4 modèles (Saint-Pierre)
                  </span>
                  <a
                    href="https://meteofrance.pm"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-cyan-400 hover:underline inline-flex items-center gap-1"
                  >
                    Vigilances officielles Météo-France SPM
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs font-mono">
                    <thead className="bg-slate-900/60 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className={`text-left px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Modèle</th>
                        <th className={`text-right px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Temp</th>
                        <th className={`text-right px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Vent</th>
                        <th className={`text-right px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Rafales</th>
                        <th className={`text-right px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Pression</th>
                        <th className={`text-right px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>Précip.</th>
                        <th className={`text-left px-3 ${isFullLayout ? 'py-1.5' : 'py-2'}`}>État</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {WEATHER_MODELS.map((m) => {
                        const row = bundle?.models[m.id];
                        const active = selectedModel === m.id;
                        const rw = row ? describeWmoCode(row.current.weatherCode) : null;
                        return (
                          <tr
                            key={m.id}
                            onClick={() => row && setSelectedModel(m.id)}
                            className={`cursor-pointer transition-colors ${
                              active ? 'bg-cyan-500/10' : 'hover:bg-slate-800/40'
                            }`}
                          >
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-slate-100 font-semibold`}>
                              {m.shortLabel}{' '}
                              <span className="text-[10px] font-normal text-slate-500">
                                {m.resolution}
                              </span>
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-right tabular-nums text-slate-200`}>
                              {row ? `${row.current.tempC.toFixed(1)}°C` : '—'}
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-right tabular-nums text-cyan-300`}>
                              {row
                                ? `${row.current.windKt.toFixed(0)} kt ${degToCompassFr(row.current.windDirDeg)}`
                                : '—'}
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-right tabular-nums text-amber-300`}>
                              {row ? `${row.current.windGustKt.toFixed(0)} kt` : '—'}
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-right tabular-nums text-emerald-300`}>
                              {row ? `${row.current.pressureMslHpa.toFixed(1)} hPa` : '—'}
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-right tabular-nums text-sky-300`}>
                              {row ? `${row.current.precipMm.toFixed(2)} mm` : '—'}
                            </td>
                            <td className={`px-3 ${isFullLayout ? 'py-1.5' : 'py-2'} text-slate-300 whitespace-nowrap`}>
                              {rw ? `${rw.icon} ${rw.label}` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {bundle && bundle.errors.length > 0 && (
                <div className="text-[11px] font-mono text-amber-300/90 shrink-0">
                  Sources temporairement indisponibles : {bundle.errors.join(' · ')}
                </div>
              )}
            </div>

            {/* Right vertical HF Propagation sidebar in fullscreen / 2nd-screen layout */}
            {isFullLayout && (
              <aside className="rounded-xl bg-[#07090E] border border-slate-800 p-3.5 flex flex-col gap-3 min-h-0">
                <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-800">
                  <div className="flex items-start gap-2 min-w-0">
                    <Radio className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 leading-tight">
                        Propagation HF du jour
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                        GN16vs · NOAA SWPC · Maj {propUpdatedStr}
                      </div>
                    </div>
                  </div>
                </div>

                {!propData || !propAssessment ? (
                  <div className="py-6 text-xs text-slate-400 flex items-center justify-center gap-2">
                    {propLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400" />}
                    <span>
                      {propError
                        ? 'Indices solaires NOAA indisponibles.'
                        : 'Chargement NOAA SWPC…'}
                    </span>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col gap-3 min-h-0">
                    {/* Overall 5-level summary */}
                    <div className="p-3 rounded-lg bg-[#0B0E17] border border-slate-800/80 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[10px] uppercase tracking-wider text-slate-400">
                          Indice global
                        </div>
                        <div className="mt-1">
                          <LevelMeter level={propAssessment.overall} />
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded border text-xs font-mono font-semibold ${propAssessment.overall.bgClass} ${propAssessment.overall.borderClass} ${propAssessment.overall.textClass}`}
                      >
                        {propAssessment.overall.label}
                      </span>
                    </div>

                    {/* Solar & geomagnetic indices */}
                    <div className="p-3 rounded-lg bg-[#0B0E17] border border-slate-800/80 space-y-2.5 font-mono text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[10px] text-slate-400">Flux SFI</div>
                          <div className="text-base font-bold text-amber-300 tabular-nums">
                            {propData.sfi}
                            {propData.sfi90DayMean !== null && (
                              <span className="ml-1 text-[10px] font-normal text-slate-500">
                                /{propData.sfi90DayMean}
                              </span>
                            )}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">Indice Kp / A</div>
                          <div className="text-base font-bold tabular-nums">
                            <span
                              className={
                                propData.kp >= 5
                                  ? 'text-rose-300'
                                  : propData.kp >= 4
                                    ? 'text-orange-300'
                                    : 'text-emerald-300'
                              }
                            >
                              {propData.kp.toFixed(1)}
                            </span>
                            {propData.aRunning !== null && (
                              <span className="ml-1.5 text-xs font-normal text-slate-300">
                                A:{propData.aRunning}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-slate-800/70 text-[11px]">
                        <span className="text-slate-300">
                          R{propData.rScale} · S{propData.sScale} · G{propData.gScale}
                        </span>
                        {propData.kpHistory.length > 0 && (
                          <div className="flex items-end gap-1 h-6" title="Tendance Kp (dernières 24 h)">
                            <span className="text-[9px] text-slate-500 mr-0.5 self-center">24h</span>
                            {propData.kpHistory.map((pt) => {
                              const hPct = Math.max(20, Math.min(100, (pt.kp / 7) * 100));
                              const color =
                                pt.kp >= 5
                                  ? 'bg-rose-400'
                                  : pt.kp >= 4
                                    ? 'bg-orange-400'
                                    : pt.kp >= 3
                                      ? 'bg-amber-400'
                                      : 'bg-emerald-400';
                              return (
                                <span
                                  key={pt.timeTag}
                                  title={`${pt.timeTag.slice(11, 16)} UTC : Kp ${pt.kp.toFixed(1)}`}
                                  style={{ height: `${hPct}%` }}
                                  className={`w-2 rounded-sm ${color}`}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 4 HF Bands stacked vertically */}
                    <div className="space-y-2">
                      {propAssessment.bands.map((b) => (
                        <div
                          key={b.id}
                          className="p-2.5 rounded-lg bg-[#0B0E17] border border-slate-800/80 space-y-2"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <div>
                              <span className="text-xs font-mono font-semibold text-slate-100">
                                {b.label}
                              </span>
                              <span className="ml-1.5 text-[10px] font-mono text-slate-500">
                                {b.range}
                              </span>
                            </div>
                            {b.highlight && (
                              <span className="text-[9px] font-mono text-cyan-300 whitespace-nowrap">
                                {b.highlight}
                              </span>
                            )}
                          </div>
                          <div className="space-y-1.5 pt-1 border-t border-slate-800/70">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="inline-flex items-center gap-1 text-slate-400 shrink-0">
                                <Sun className="w-3 h-3 text-amber-300" />
                                Jour
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                <LevelMeter level={b.day} compact />
                                <span className={`font-mono font-medium text-[10px] w-[68px] text-right whitespace-nowrap ${b.day.textClass}`}>
                                  {b.day.label}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="inline-flex items-center gap-1 text-slate-400 shrink-0">
                                <Moon className="w-3 h-3 text-sky-300" />
                                Nuit
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                <LevelMeter level={b.night} compact />
                                <span className={`font-mono font-medium text-[10px] w-[68px] text-right whitespace-nowrap ${b.night.textClass}`}>
                                  {b.night.label}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Plain-French summary + alerts */}
                    <div className="p-2.5 rounded-lg bg-[#0B0E17] border border-slate-800/80 text-[11px] leading-relaxed text-slate-300 space-y-1.5">
                      <p>{propAssessment.summary}</p>
                      {propAssessment.blackoutNote && (
                        <p className="text-amber-300 font-mono text-[10px]">
                          {propAssessment.blackoutNote}
                        </p>
                      )}
                      {propAssessment.auroraNote && (
                        <p className="text-fuchsia-300 font-mono text-[10px]">
                          {propAssessment.auroraNote}
                        </p>
                      )}
                    </div>

                    {/* Compact 5-level legend pushed to bottom */}
                    <div className="mt-auto pt-2 border-t border-slate-800/80 space-y-1">
                      <div className="text-[9px] uppercase tracking-wider text-slate-500 font-mono">
                        Échelle (auto 15 min)
                      </div>
                      <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-[10px] font-mono">
                        <span className="text-rose-300">● Très faible</span>
                        <span className="text-orange-300">● Faible</span>
                        <span className="text-amber-300">● Moyen</span>
                        <span className="text-lime-300">● Bon</span>
                        <span className="text-emerald-300">● Très bon</span>
                      </div>
                    </div>
                  </div>
                )}
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (standalone) {
    return modalCard;
  }

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !isFullscreen) {
          onClose();
        }
      }}
      className={`fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center ${
        isFullscreen ? 'p-0' : 'p-4'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Station Météo Saint-Pierre-et-Miquelon"
    >
      {modalCard}
    </div>
  );
}
