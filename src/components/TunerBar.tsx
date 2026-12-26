import React, { useEffect, useRef, useState } from 'react';
import {
  Volume2,
  VolumeX,
  Play,
  Square,
  Disc,
  Download,
  Antenna,
  Grid,
  X,
  Mic,
  Gauge,
} from 'lucide-react';
import {
  DIRECT_SAMPLING_CUTOFF_HZ,
  formatFrequency,
  MODE_CATEGORIES,
  MODE_LABELS,
} from '../data/presets';
import { DemodMode, STATION_QTH } from '../types/sdr';
import { VuLiveSample, VuMeterNeedle } from './VuMeterNeedle';

interface TunerBarProps {
  tuneFreqHz: number;
  onTuneFreq: (freqHz: number) => void;
  vfoStepHz: number;
  onChangeVfoStep: (stepHz: number) => void;
  mode: DemodMode;
  onChangeMode: (mode: DemodMode) => void;
  bandwidthHz: number;
  onChangeBandwidth: (bw: number) => void;
  signalDb: number;
  vuLiveRef?: React.MutableRefObject<VuLiveSample>;
  squelchOpen: boolean;
  audioActive: boolean;
  onToggleAudio: () => void;
  soundcardActive: boolean;
  onToggleSoundcard: () => void;
  volume: number;
  muted: boolean;
  onChangeVolume: (vol: number, muted: boolean) => void;
  squelchDb: number;
  onChangeSquelch: (db: number) => void;
  autoGain: boolean;
  gainDb: number;
  onChangeGain: (auto: boolean, db: number) => void;
  useRecommendedGain: boolean;
  onToggleRecommendedGain: () => void;
  recommendedGainDb?: number;
  recording: boolean;
  onToggleRecord: () => void;
  lastRecordingUrl: string | null;
}

const QUICK_MODES: DemodMode[] = [
  'WFM',
  'NFM',
  'AM',
  'USB',
  'LSB',
  'CW',
  'FT8',
  'ROS',
  'WEFAX',
  'AIS',
  'ADSB',
];

const VFO_STEPS: { label: string; hz: number }[] = [
  { label: '10 Hz', hz: 10 },
  { label: '100 Hz', hz: 100 },
  { label: '500 Hz', hz: 500 },
  { label: '1 kHz', hz: 1_000 },
  { label: '2.5 kHz', hz: 2_500 },
  { label: '12.5 kHz', hz: 12_500 },
  { label: '25 kHz', hz: 25_000 },
  { label: '100 kHz', hz: 100_000 },
];

export function TunerBar({
  tuneFreqHz,
  onTuneFreq,
  vfoStepHz,
  onChangeVfoStep,
  mode,
  onChangeMode,
  bandwidthHz,
  onChangeBandwidth,
  signalDb,
  vuLiveRef,
  squelchOpen,
  audioActive,
  onToggleAudio,
  soundcardActive,
  onToggleSoundcard,
  volume,
  muted,
  onChangeVolume,
  squelchDb,
  onChangeSquelch,
  autoGain,
  gainDb,
  onChangeGain,
  useRecommendedGain,
  onToggleRecommendedGain,
  recommendedGainDb,
  recording,
  onToggleRecord,
  lastRecordingUrl,
}: TunerBarProps) {
  const [editingFreq, setEditingFreq] = useState(false);
  const [freqInput, setFreqInput] = useState('');
  const [modeCatalogOpen, setModeCatalogOpen] = useState(false);
  const vfoContainerRef = useRef<HTMLDivElement | null>(null);
  const tuneRef = useRef({ tuneFreqHz, vfoStepHz, onTuneFreq });
  tuneRef.current = { tuneFreqHz, vfoStepHz, onTuneFreq };

  useEffect(() => {
    const el = vfoContainerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const { tuneFreqHz: cur, vfoStepHz: step, onTuneFreq: tune } = tuneRef.current;
      const next = Math.max(100_000, Math.min(1_766_000_000, cur + dir * step));
      tune(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const isHfPort = tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ;
  const formatted = formatFrequency(tuneFreqHz);
  const isQuickMode = QUICK_MODES.includes(mode);

  const startEdit = () => {
    setFreqInput((tuneFreqHz / 1_000_000).toFixed(5));
    setEditingFreq(true);
  };

  const commitEdit = () => {
    setEditingFreq(false);
    const cleaned = freqInput.trim().replace(/,/g, '.').replace(/\s+/g, '');
    const parts = cleaned.split('.');
    const normalized =
      parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    const parsed = parseFloat(normalized);
    if (!Number.isNaN(parsed) && parsed >= 0.1 && parsed <= 1766) {
      onTuneFreq(Math.round(parsed * 1_000_000));
    }
  };

  const stepFreq = (deltaHz: number) => {
    const next = Math.max(100_000, Math.min(1_766_000_000, tuneFreqHz + deltaHz));
    onTuneFreq(next);
  };

  return (
    <div className="border border-slate-800/90 rounded-lg bg-[#0B0E17] p-4 space-y-4">
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        {/* Frequency, Mouse-Wheel VFO & Antenna Port Readout */}
        <div className="flex flex-wrap items-center gap-4">
          <div
            ref={vfoContainerRef}
            title="Molette de la souris sur la fréquence pour syntoniser le VFO"
            className="rounded-lg px-2 py-1 -mx-2 -my-1 hover:bg-slate-800/35 transition-colors cursor-ns-resize"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Fréquence d&apos;écoute</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-300">
                {STATION_QTH.callsign} · {STATION_QTH.locator}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`inline-flex items-center gap-1 font-medium ${
                  soundcardActive
                    ? 'text-emerald-400'
                    : isHfPort
                    ? 'text-amber-400'
                    : 'text-cyan-400'
                }`}
              >
                <Antenna className="w-3.5 h-3.5" />
                {soundcardActive
                  ? 'Entrée Carte Son PC (Transceiver sans CAT)'
                  : isHfPort
                  ? 'Port HF requis (Direct Sampling Q)'
                  : 'Port UV requis (24–1766 MHz)'}
              </span>
            </div>

            {editingFreq ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  commitEdit();
                }}
                className="mt-1 flex items-center gap-2"
              >
                <input
                  type="text"
                  autoFocus
                  value={freqInput}
                  onChange={(e) => setFreqInput(e.target.value)}
                  onBlur={commitEdit}
                  className="w-48 bg-[#07090E] border border-cyan-500 rounded px-2.5 py-1 text-2xl font-mono tabular-nums font-semibold text-slate-100 focus:outline-none"
                />
                <span className="text-xs font-mono text-slate-400">MHz</span>
              </form>
            ) : (
              <div className="mt-0.5 flex flex-wrap items-baseline gap-2.5">
                <button
                  type="button"
                  onClick={startEdit}
                  title="Cliquez pour saisir une fréquence en MHz (précision 10 Hz / 7 chiffres) ou utilisez la molette"
                  className="text-3xl font-mono tabular-nums font-bold tracking-tight text-slate-100 hover:text-cyan-300 transition-colors whitespace-nowrap"
                >
                  <span>{formatted.mainPart}</span>
                  <span className="text-slate-500">.</span>
                  <span className="text-cyan-300 text-2xl">{formatted.subPart}</span>
                </button>
                <span className="text-xs font-mono uppercase text-slate-400">
                  {formatted.unit}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#07090E] border border-slate-800 text-[11px] font-mono text-cyan-300">
                  <Gauge className="w-3 h-3 text-cyan-400" />
                  VFO Molette
                  <select
                    aria-label="Pas du VFO"
                    value={vfoStepHz}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onChangeVfoStep(Number(e.target.value))}
                    className="bg-transparent text-amber-300 font-mono focus:outline-none cursor-pointer"
                  >
                    {VFO_STEPS.map((st) => (
                      <option key={st.hz} value={st.hz} className="bg-[#0B0E17] text-slate-200">
                        {st.label}
                      </option>
                    ))}
                  </select>
                </span>
              </div>
            )}
          </div>

          {/* Quick step buttons */}
          <div className="flex items-center gap-1 border border-slate-800 rounded-md p-1 bg-[#07090E]">
            {[
              { label: '-1 M', delta: -1_000_000 },
              { label: '-25 k', delta: -25_000 },
              { label: '-1 k', delta: -1_000 },
              { label: '+1 k', delta: 1_000 },
              { label: '+25 k', delta: 25_000 },
              { label: '+1 M', delta: 1_000_000 },
            ].map((btn) => (
              <button
                key={btn.label}
                type="button"
                onClick={() => stepFreq(btn.delta)}
                className="px-2 py-1 text-xs font-mono text-slate-300 hover:bg-slate-800 hover:text-cyan-300 rounded transition-colors whitespace-nowrap"
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {/* Audio Play, Soundcard Input, Analog Needle VU Meter & WAV Record */}
        <div className="flex flex-wrap items-center gap-2.5">
          <VuMeterNeedle
            vuLiveRef={vuLiveRef}
            signalDb={signalDb}
            squelchOpen={squelchOpen}
            soundcardActive={soundcardActive}
          />

          <button
            type="button"
            onClick={onToggleSoundcard}
            title="Décoder directement depuis la prise Micro / Ligne de votre PC (transceiver HF sans CAT)"
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
              soundcardActive
                ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/30'
                : 'bg-[#07090E] border-slate-700 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-200'
            }`}
          >
            <Mic className={`w-3.5 h-3.5 ${soundcardActive ? 'text-emerald-400' : 'text-cyan-400'}`} />
            {soundcardActive ? 'Carte Son ON' : 'Carte Son'}
          </button>

          <button
            type="button"
            onClick={onToggleAudio}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              audioActive
                ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
            }`}
          >
            {audioActive ? (
              <>
                <Square className="w-3.5 h-3.5 fill-current" />
                Couper Audio
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                Écouter Audio
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleRecord}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
              recording
                ? 'bg-rose-500/20 border-rose-500/60 text-rose-300'
                : 'bg-[#07090E] border-slate-700 text-slate-200 hover:border-slate-500'
            }`}
          >
            <Disc className={`w-3.5 h-3.5 ${recording ? 'text-rose-400' : ''}`} />
            {recording ? 'Stop Enreg.' : 'Enregistrer WAV'}
          </button>

          {lastRecordingUrl && !recording && (
            <a
              href={lastRecordingUrl}
              download={`fp81301-ondeclair-${Math.round(tuneFreqHz / 1000)}kHz.wav`}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/40 hover:bg-amber-500/25 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Télécharger WAV
            </a>
          )}
        </div>
      </div>

      {/* Mode Selector + Essential Controls */}
      <div className="pt-3 border-t border-slate-800/80 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#07090E] border border-slate-800/80">
            {QUICK_MODES.map((m) => {
              const active = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChangeMode(m)}
                  title={MODE_LABELS[m]?.hint}
                  className={`px-2.5 py-1.5 rounded text-xs font-mono font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-cyan-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {MODE_LABELS[m]?.short ?? m}
                </button>
              );
            })}
            {!isQuickMode && (
              <button
                type="button"
                onClick={() => setModeCatalogOpen(true)}
                title={MODE_LABELS[mode]?.hint}
                className="px-2.5 py-1.5 rounded text-xs font-mono font-semibold bg-amber-500 text-slate-950 whitespace-nowrap"
              >
                {MODE_LABELS[mode]?.short ?? mode}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setModeCatalogOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
              modeCatalogOpen
                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                : 'bg-[#07090E] border-slate-700 text-slate-200 hover:border-cyan-500/50'
            }`}
          >
            <Grid className="w-3.5 h-3.5 text-cyan-400" />
            Tous les modes (60+)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs">
          {/* Volume */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangeVolume(volume, !muted)}
              aria-label="Muet"
              className="text-slate-300 hover:text-cyan-300"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-slate-500" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              onChange={(e) => onChangeVolume(Number(e.target.value), false)}
              className="w-20 sdr-slider"
            />
          </div>

          {/* Squelch */}
          <label className="flex items-center gap-2 text-slate-400">
            <span>Squelch</span>
            <input
              type="range"
              min={-100}
              max={-35}
              step={1}
              value={squelchDb}
              onChange={(e) => onChangeSquelch(Number(e.target.value))}
              className="w-20 sdr-slider"
            />
            <span className="w-14 font-mono tabular-nums text-slate-300">
              {squelchDb} dB
            </span>
          </label>

          {/* Bandwidth */}
          <label className="flex items-center gap-2 text-slate-400">
            <span>Filtre</span>
            <select
              value={bandwidthHz}
              onChange={(e) => onChangeBandwidth(Number(e.target.value))}
              className="bg-[#07090E] border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value={400}>400 Hz</option>
              <option value={500}>500 Hz</option>
              <option value={600}>600 Hz</option>
              <option value={800}>800 Hz</option>
              <option value={1000}>1 kHz</option>
              <option value={1200}>1.2 kHz</option>
              <option value={2000}>2 kHz</option>
              <option value={2200}>2.2 kHz</option>
              <option value={2400}>2.4 kHz</option>
              <option value={2500}>2.5 kHz</option>
              <option value={2800}>2.8 kHz</option>
              <option value={3000}>3 kHz</option>
              <option value={4000}>4 kHz</option>
              <option value={6250}>6.25 kHz</option>
              <option value={9000}>9 kHz</option>
              <option value={10000}>10 kHz</option>
              <option value={12500}>12.5 kHz</option>
              <option value={15000}>15 kHz</option>
              <option value={25000}>25 kHz</option>
              <option value={38000}>38 kHz</option>
              <option value={50000}>50 kHz</option>
              <option value={120000}>120 kHz</option>
              <option value={180000}>180 kHz</option>
              <option value={250000}>250 kHz</option>
              <option value={1536000}>1.5 MHz</option>
              <option value={2000000}>2 MHz</option>
            </select>
          </label>

          {/* Gain RF / Audio Carte Son */}
          <div className="flex flex-wrap items-center gap-2 text-slate-400">
            <button
              type="button"
              onClick={() => onChangeGain(!autoGain, gainDb)}
              className={`px-2 py-1 rounded border text-xs font-medium transition-colors ${
                autoGain
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-[#07090E] border-slate-700 text-slate-400'
              }`}
            >
              {soundcardActive ? 'Gain Audio' : 'Gain'} {autoGain ? 'Auto' : 'Manuel'}
            </button>
            {!soundcardActive && (
              <button
                type="button"
                onClick={onToggleRecommendedGain}
                title={
                  recommendedGainDb !== undefined
                    ? `Cale automatiquement le gain manuel conseillé par préréglage (ici ${recommendedGainDb} dB). Le curseur reste libre.`
                    : 'Cale automatiquement le gain manuel conseillé par préréglage. Le curseur reste libre.'
                }
                className={`px-2 py-1 rounded border text-xs font-medium transition-colors ${
                  useRecommendedGain
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                    : 'bg-[#07090E] border-slate-700 text-slate-500 hover:text-slate-300'
                }`}
              >
                Gain Conseillé
              </button>
            )}
            {!autoGain && (
              <>
                <input
                  type="range"
                  min={0}
                  max={49.6}
                  step={1}
                  value={gainDb}
                  onChange={(e) => onChangeGain(false, Number(e.target.value))}
                  className="w-20 sdr-slider"
                />
                <span className="w-14 font-mono tabular-nums text-slate-300">
                  {soundcardActive
                    ? `${gainDb - 12 >= 0 ? '+' : ''}${(gainDb - 12).toFixed(0)} dB`
                    : `${gainDb.toFixed(0)} dB`}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Expandable Full Mode Selector organized by the 7 requested families */}
      {modeCatalogOpen && (
        <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Catalogue Complet des Modes (Analogique, HAM, Aviation, Maritime, Pro, Satellites, ISM)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Sélectionnez un mode pour activer immédiatement le démodulateur et son décodeur dédié.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setModeCatalogOpen(false)}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {MODE_CATEGORIES.map((cat) => (
              <div
                key={cat.id}
                className="p-3 rounded-lg bg-[#0B0E17] border border-slate-800/80 space-y-2"
              >
                <div className="text-xs font-semibold text-cyan-300">
                  {cat.title}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {cat.modes.map((m) => {
                    const active = mode === m;
                    const info = MODE_LABELS[m];
                    return (
                      <button
                        key={m}
                        type="button"
                        title={info?.hint}
                        onClick={() => {
                          onChangeMode(m);
                          setModeCatalogOpen(false);
                        }}
                        className={`px-2.5 py-1 rounded text-xs font-mono transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-cyan-500 text-slate-950 font-semibold'
                            : 'bg-[#07090E] text-slate-300 border border-slate-800 hover:border-cyan-500/50 hover:text-cyan-200'
                        }`}
                      >
                        {info?.short ?? m}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
