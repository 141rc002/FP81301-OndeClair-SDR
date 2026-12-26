import { useMemo, useState } from 'react';
import { Clock, Anchor, Waves, CloudSun, AudioWaveform } from 'lucide-react';
import {
  CTCSS_TONES_HZ,
  CtcssState,
  parseSynopMetarText,
  SitorState,
  ThrobState,
  VlfClockProto,
  WwvbState,
} from '../dsp/moreDecoders';
import { DemodMode } from '../types/sdr';

interface TuneProps {
  onSelectMode: (m: DemodMode, freqHz?: number) => void;
  tuneFreqHz?: number;
}

export function WwvbView({
  state,
  onChangeProtocol,
  onSelectMode,
}: {
  state: WwvbState | null;
  onChangeProtocol: (p: VlfClockProto) => void;
} & TuneProps) {
  const proto = state?.protocol ?? 'WWVB';
  const buttons: { p: VlfClockProto; hz: number; label: string }[] = [
    { p: 'WWVB', hz: 60_000, label: 'WWVB 60 kHz (USA)' },
    { p: 'DCF77', hz: 77_500, label: 'DCF77 77.5 kHz (DE)' },
    { p: 'MSF', hz: 60_000, label: 'MSF 60 kHz (UK)' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
            state?.carrierLocked
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
          }`}
        >
          {state?.statusLabel ?? `Attente porteuse horaire ${proto}…`}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {buttons.map((b) => (
            <button
              key={b.p}
              type="button"
              onClick={() => {
                onChangeProtocol(b.p);
                onSelectMode('WWVB', b.hz);
              }}
              className={`px-2 py-1 rounded border text-[11px] ${
                proto === b.p
                  ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                  : 'bg-[#07090E] border-slate-800 text-slate-300 hover:border-slate-600'
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Clock className="w-3 h-3 text-emerald-400" />
            Heure atomique décodée
          </div>
          <div className="mt-1 text-lg font-mono font-semibold text-emerald-300 tabular-nums">
            {state?.lastDecoded?.utc ?? '--:--:-- UTC'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {state?.lastDecoded?.dateLabel ?? 'En attente trame complète (60 s)'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            Creux d’enveloppe AM
          </div>
          <div className="mt-1 text-lg font-mono font-semibold text-cyan-300 tabular-nums">
            -{state?.carrierDropPct ?? 0} %
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            Contraste : {state ? `${state.snrDb.toFixed(1)} dB` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            Trame en cours
          </div>
          <div className="mt-1 text-lg font-mono font-semibold text-amber-300 tabular-nums">
            {state?.bitIndex ?? 0} / 60 s
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {state?.validFrames ?? 0} trame(s) valide(s)
          </div>
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800">
        <div className="text-[10px] font-mono text-slate-400 mb-1.5">
          Registre des impulsions (0 / 1 / M = marqueur de synchro)
        </div>
        <div className="font-mono text-xs text-emerald-300 tracking-widest break-all min-h-[1.5rem]">
          {state?.currentBits || <span className="text-slate-500 tracking-normal">Aucune impulsion détectée (antenne filaire LF/VLF recommandée la nuit).</span>}
        </div>
      </div>
    </div>
  );
}

export function SitorView({
  state,
  onChangeCenterHz,
  onToggleReverse,
  onSelectMode,
}: {
  state: SitorState | null;
  onChangeCenterHz: (hz: number) => void;
  onToggleReverse: () => void;
} & TuneProps) {
  const centerHz = state?.centerHz ?? 1700;
  const freqs = [
    { mode: 'NAVTEX' as const, hz: 516_300, label: '518 kHz (USB 516.3)' },
    { mode: 'NAVTEX' as const, hz: 488_300, label: '490 kHz (USB 488.3)' },
    { mode: 'NAVTEX' as const, hz: 4_207_800, label: '4.2095 MHz (USB 4.2078)' },
    { mode: 'SITOR' as const, hz: 4_210_000, label: '4.210 MHz' },
    { mode: 'SITOR' as const, hz: 8_416_500, label: '8.4165 MHz' },
    { mode: 'SITOR' as const, hz: 12_579_000, label: '12.579 MHz' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold flex items-center gap-1 ${
            state?.carrierLocked
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
          }`}
        >
          <Anchor className="w-3 h-3" />
          {state?.statusLabel ?? 'Attente signal NAVTEX / SITOR-B (CCIR-476 · 100 bd · 170 Hz)…'}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {freqs.map((f) => (
            <button
              key={f.hz}
              type="button"
              onClick={() => onSelectMode(f.mode, f.hz)}
              className="px-2 py-1 rounded border border-slate-800 bg-[#07090E] text-[11px] text-slate-300 hover:border-cyan-500/40"
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 p-2.5 rounded-lg bg-[#07090E] border border-slate-800 text-xs font-mono">
        <label className="flex items-center gap-2 text-slate-300">
          <span>Centre AF</span>
          <input
            type="range"
            min={700}
            max={2400}
            step={10}
            value={centerHz}
            onChange={(e) => onChangeCenterHz(Number(e.target.value))}
            className="w-36 accent-cyan-400"
          />
          <span className="text-cyan-300 w-16 tabular-nums">{centerHz} Hz</span>
        </label>
        <button
          type="button"
          onClick={onToggleReverse}
          className={`px-2 py-1 rounded border text-[11px] ${
            state?.reverse
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-amber-500/15 border-amber-500/45 text-amber-300'
          }`}
        >
          Polarité : {state?.reverse ? 'USB Std (Mark bas)' : 'Inversée (Mark haut)'}
        </button>
        <span className="text-slate-400">
          SNR : {state ? `${state.snrDb >= 0 ? '+' : ''}${state.snrDb.toFixed(1)} dB` : '--'}
        </span>
        <span className="text-emerald-300">
          CCIR-476 valide : {state?.validRatioPct ?? 0} % ({state?.validSymbols ?? 0})
        </span>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800 min-h-[120px] max-h-60 overflow-y-auto font-mono text-sm text-emerald-300 whitespace-pre-wrap">
        {state?.decodedText || (
          <span className="text-slate-500 text-xs">
            En attente de trames NAVTEX / SITOR-B (CCIR-476 à poids 4/7 strict). En USB, réglez le Kenwood{' '}
            <strong className="text-slate-300">1,7 kHz en dessous</strong> de la fréquence (ex. <strong className="text-cyan-300">516,3 kHz</strong> pour 518 kHz ou <strong className="text-cyan-300">4207,8 kHz</strong> pour 4209,5 kHz) afin de centrer les deux tons sur 1700 Hz.
          </span>
        )}
      </div>
    </div>
  );
}

export function ThrobView({
  state,
  onChangeCenterHz,
  onChangeSpeed,
  onSelectMode,
}: {
  state: ThrobState | null;
  onChangeCenterHz: (hz: number) => void;
  onChangeSpeed: (s: 2 | 4) => void;
} & TuneProps) {
  const bars = state?.toneBarsDb ?? new Float32Array(9).fill(-90);
  const centerHz = state?.centerHz ?? 1500;
  const speed = state?.speed ?? 4;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
            state?.carrierLocked
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
          }`}
        >
          {state?.statusLabel ?? `Attente signal THROB-${speed}…`}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectMode('THROB', 7_041_000)}
            className="px-2 py-1 rounded border border-slate-800 bg-[#07090E] text-[11px] text-slate-300 hover:border-cyan-500/40"
          >
            7.041 MHz (40m)
          </button>
          <button
            type="button"
            onClick={() => onSelectMode('THROB', 14_072_000)}
            className="px-2 py-1 rounded border border-slate-800 bg-[#07090E] text-[11px] text-slate-300 hover:border-cyan-500/40"
          >
            14.072 MHz (20m)
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 p-2.5 rounded-lg bg-[#07090E] border border-slate-800 text-xs font-mono">
        <label className="flex items-center gap-2 text-slate-300">
          <span>Centre AF</span>
          <input
            type="range"
            min={900}
            max={2100}
            step={10}
            value={centerHz}
            onChange={(e) => onChangeCenterHz(Number(e.target.value))}
            className="w-36 accent-cyan-400"
          />
          <span className="text-cyan-300 w-16 tabular-nums">{centerHz} Hz</span>
        </label>
        <div className="flex items-center gap-1">
          {([2, 4] as const).map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => onChangeSpeed(sp)}
              className={`px-2 py-0.5 rounded border text-[11px] ${
                speed === sp
                  ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                  : 'bg-[#0B0E17] border-slate-800 text-slate-400'
              }`}
            >
              THROB-{sp}
            </button>
          ))}
        </div>
        <span className="text-slate-400">
          SNR : {state ? `${state.snrDb >= 0 ? '+' : ''}${state.snrDb.toFixed(1)} dB` : '--'}
        </span>
      </div>

      <div className="p-2.5 rounded-lg bg-[#07090E] border border-slate-800">
        <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1 mb-1.5">
          <Waves className="w-3 h-3 text-cyan-400" />
          9 tonalités THROB (bi-tonal ultra-étroit ~64 Hz)
        </div>
        <div className="h-14 flex items-end gap-1.5">
          {Array.from(bars).map((db, idx) => {
            const norm = Math.max(6, Math.min(100, ((db + 90) / 65) * 100));
            const active =
              state?.activeTones[0] === idx || state?.activeTones[1] === idx;
            return (
              <div
                key={idx}
                className={`flex-1 rounded-t transition-all duration-75 ${
                  active ? 'bg-emerald-400' : 'bg-cyan-500/50'
                }`}
                style={{ height: `${norm}%` }}
              />
            );
          })}
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800 min-h-[110px] max-h-56 overflow-y-auto font-mono text-sm text-emerald-300 whitespace-pre-wrap">
        {state?.decodedText || (
          <span className="text-slate-500 text-xs">
            En attente d’une paire de tonalités THROB-{speed} stable…
          </span>
        )}
      </div>
    </div>
  );
}

export function SynopView({ liveRttyText }: { liveRttyText: string }) {
  const [manualText, setManualText] = useState('');
  const combined = `${manualText}\n${liveRttyText}`;
  const reports = useMemo(() => parseSynopMetarText(combined), [combined]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="px-2 py-0.5 rounded border border-cyan-500/35 bg-cyan-500/10 text-cyan-300 font-mono font-semibold flex items-center gap-1">
          <CloudSun className="w-3.5 h-3.5" />
          Analyseur WMO SYNOP / SHIP &amp; METAR ({reports.length} bulletin{reports.length > 1 ? 's' : ''})
        </span>
        <span className="text-slate-400">
          Analyse automatiquement le flux RTTY reçu ou tout bulletin collé ci-dessous
        </span>
      </div>

      <textarea
        value={manualText}
        onChange={(e) => setManualText(e.target.value)}
        rows={3}
        placeholder="Collez un bulletin brut ici (ex. METAR LFVP 201800Z 27018G28KT 9999 BKN012 04/01 Q1009= ou AAXX 20184 71805 ...)"
        className="w-full rounded-lg bg-[#05070B] border border-slate-800 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500/60"
      />

      {reports.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {reports.map((r) => (
            <div
              key={r.id}
              className="p-3 rounded-lg bg-[#07090E] border border-slate-800 space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="font-semibold text-amber-300">{r.station}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  {r.kind} · {r.obsTime}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs font-mono text-slate-200">
                {r.wind && <div>Vent : <span className="text-cyan-300">{r.wind}</span></div>}
                {r.pressureHpa !== undefined && (
                  <div>Pression : <span className="text-emerald-300">{r.pressureHpa} hPa</span></div>
                )}
                {r.tempC !== undefined && (
                  <div>
                    Temp : <span className="text-amber-200">{r.tempC} °C</span>
                    {r.dewC !== undefined ? ` (rosée ${r.dewC} °C)` : ''}
                  </div>
                )}
                {r.visibility && <div>Visi : <span className="text-slate-300">{r.visibility}</span></div>}
                {r.clouds && <div className="col-span-2">Nuages : <span className="text-slate-300">{r.clouds}</span></div>}
                {r.phenomena && <div className="col-span-2">Phénomènes : <span className="text-sky-300">{r.phenomena}</span></div>}
              </div>
              <div className="text-[10px] font-mono text-slate-500 truncate">{r.raw}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800 text-xs text-slate-400">
          Aucun bulletin METAR / SYNOP / SHIP détecté pour le moment. Collez un texte WMO ou décodez un bulletin RTTY maritime pour le traduire en cartes lisibles.
        </div>
      )}
    </div>
  );
}

export function CtcssView({ state }: { state: CtcssState | null }) {
  const bars = state?.spectrumDb ?? new Float32Array(CTCSS_TONES_HZ.length).fill(-90);
  const detectedHz = state?.detectedToneHz ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold flex items-center gap-1 ${
            state?.locked
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
          }`}
        >
          <AudioWaveform className="w-3.5 h-3.5" />
          {state?.statusLabel ?? 'Analyse sous-audible CTCSS / PL (67.0 – 254.1 Hz)…'}
        </span>
        <div className="flex items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] ${
              state?.burst1750Detected
                ? 'bg-amber-500/20 border-amber-500/50 text-amber-200 font-semibold'
                : 'bg-[#07090E] border-slate-800 text-slate-500'
            }`}
          >
            Bip 1750 Hz : {state?.burst1750Detected ? 'DÉTECTÉ' : 'non'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            Tonalité CTCSS / PL verrouillée
          </div>
          <div className="mt-1 text-2xl font-mono font-bold text-emerald-300 tabular-nums">
            {detectedHz ? `${detectedHz.toFixed(1)} Hz` : '---.- Hz'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">SNR sous-audible</div>
          <div className="mt-1 text-2xl font-mono font-bold text-cyan-300 tabular-nums">
            {state ? `${state.snrDb >= 0 ? '+' : ''}${state.snrDb.toFixed(1)} dB` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Top 3 candidats</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-xs">
            {state?.topCandidates.map((c) => (
              <span
                key={c.hz}
                className="px-2 py-0.5 rounded bg-[#0B0E17] border border-slate-800 text-slate-200"
              >
                {c.hz.toFixed(1)} <span className="text-slate-500">+{c.snrDb}dB</span>
              </span>
            )) ?? <span className="text-slate-500">—</span>}
          </div>
        </div>
      </div>

      <div className="p-2.5 rounded-lg bg-[#07090E] border border-slate-800">
        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1.5">
          <span>67.0 Hz</span>
          <span>50 tonalités standards EIA/TIA (analyse fenêtre 250 ms)</span>
          <span>254.1 Hz</span>
        </div>
        <div className="h-14 flex items-end gap-[2px]">
          {Array.from(bars).map((db, idx) => {
            const norm = Math.max(4, Math.min(100, ((db + 90) / 65) * 100));
            const isPeak = detectedHz === CTCSS_TONES_HZ[idx];
            return (
              <div
                key={idx}
                title={`${CTCSS_TONES_HZ[idx].toFixed(1)} Hz`}
                className={`flex-1 rounded-t-sm transition-all duration-75 ${
                  isPeak ? 'bg-emerald-400' : 'bg-cyan-500/45'
                }`}
                style={{ height: `${norm}%` }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
