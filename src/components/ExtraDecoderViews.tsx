import { useEffect, useState } from 'react';
import { Clock, Radio, Compass, Waves, Signal, Cpu, Navigation } from 'lucide-react';
import {
  ChuState,
  getIbpScheduleNow,
  IBP_BANDS,
  IbpState,
  LoraState,
  MfskFsqState,
  NdbDgpsState,
  RdsState,
} from '../dsp/extraDecoders';
import { DemodMode, STATION_QTH } from '../types/sdr';

interface TuneProps {
  onSelectMode: (m: DemodMode, freqHz?: number) => void;
  tuneFreqHz?: number;
}

export function ChuView({
  state,
  onSelectMode,
  tuneFreqHz,
}: { state: ChuState | null } & TuneProps) {
  const s = state;
  const freqs = [
    { hz: 3_330_000, label: '3.330 MHz', note: 'Nuit' },
    { hz: 7_850_000, label: '7.850 MHz', note: '24h/24' },
    { hz: 14_670_000, label: '14.670 MHz', note: 'Jour' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-200">
        <div>
          <strong className="text-amber-300">CHU Canada arrêté le 22 juin 2026 :</strong> le CNRC a
          définitivement cessé les émissions ondes courtes (3.330, 7.850 et 14.670 MHz). Ce décodeur
          reste disponible pour relire d’anciens fichiers WAV. Pour écouter une horloge HF active en{' '}
          <strong className="text-white">AM</strong> :
        </div>
        <div className="flex items-center gap-1.5 font-mono">
          {[
            { hz: 5_000_000, label: 'WWV 5 MHz' },
            { hz: 10_000_000, label: 'WWV 10 MHz' },
            { hz: 15_000_000, label: 'WWV 15 MHz' },
          ].map((w) => (
            <button
              key={w.hz}
              type="button"
              onClick={() => onSelectMode('AM', w.hz)}
              className="px-2 py-1 rounded border border-amber-400/40 bg-[#07090E] text-amber-200 hover:bg-amber-500/20 text-[11px] transition-colors"
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              s?.carrierLocked
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {s?.statusLabel ?? 'Attente top 1000 Hz / trame FSK 2025-2225 Hz…'}
          </span>
          <span className="text-slate-400">
            NRC Canada · USB · Bell 103 300 bd (sec 31–39)
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {freqs.map((f) => {
            const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - f.hz) < 5000;
            return (
              <button
                key={f.hz}
                type="button"
                onClick={() => onSelectMode('CHU', f.hz)}
                className={`px-2 py-1 rounded border text-[11px] font-mono transition-colors ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                    : 'bg-[#07090E] border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                {f.label} <span className="text-slate-500">({f.note})</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Clock className="w-3 h-3 text-emerald-400" />
            Dernière heure décodée
          </div>
          <div className="mt-1 text-lg font-mono font-semibold text-emerald-300 tabular-nums">
            {s?.lastDecoded?.format === 'A' ? s.lastDecoded.utc : '--:--:-- UTC'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {s?.lastDecoded?.dayOfYear ? `Jour julien ${s.lastDecoded.dayOfYear}` : 'En attente trame Format A'}
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Top 1000 Hz</div>
          <div className="mt-1 text-lg font-mono font-semibold text-cyan-300 tabular-nums">
            {s ? `${s.tickSnrDb >= 0 ? '+' : ''}${s.tickSnrDb.toFixed(1)} dB` : '--'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {s?.tickCount ?? 0} top(s) détecté(s)
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">FSK 2025/2225 Hz</div>
          <div className="mt-1 text-lg font-mono font-semibold text-amber-300 tabular-nums">
            {s ? `${s.fskSnrDb >= 0 ? '+' : ''}${s.fskSnrDb.toFixed(1)} dB` : '--'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {s?.validFrames ?? 0} trame(s) valide(s)
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Octets récents</div>
          <div className="mt-1 text-xs font-mono text-slate-300 break-all min-h-[2.2rem]">
            {s?.lastBitStream || '—'}
          </div>
        </div>
      </div>

      {s && s.history.length > 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#07090E] overflow-hidden">
          <table className="w-full text-xs font-mono">
            <thead className="bg-slate-900/70 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="text-left px-3 py-1.5">Heure UTC</th>
                <th className="text-left px-3 py-1.5">Format</th>
                <th className="text-left px-3 py-1.5">Trame brute (10 octets)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {s.history.map((h, i) => (
                <tr key={`${h.rawHex}-${i}`}>
                  <td className="px-3 py-1.5 text-emerald-300">{h.utc}</td>
                  <td className="px-3 py-1.5">Format {h.format}</td>
                  <td className="px-3 py-1.5 text-slate-400">{h.rawHex}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-4 rounded-lg border border-slate-800 bg-[#07090E] text-xs text-slate-400">
          CHU n’émet plus en direct depuis le <strong className="text-slate-200">22 juin 2026</strong>.
          Pour tester une réception horaire active, réglez votre Kenwood TS-140S en{' '}
          <strong className="text-slate-200">AM</strong> sur{' '}
          <strong className="text-cyan-300">WWV 10.000 MHz</strong> (ou 5.000 MHz tôt le matin/soir,
          15.000 MHz l’après-midi).
        </div>
      )}
    </div>
  );
}

export function IbpView({
  state,
  onSelectMode,
  tuneFreqHz,
}: { state: IbpState | null } & TuneProps) {
  const [liveSched, setLiveSched] = useState(() => getIbpScheduleNow());

  useEffect(() => {
    const id = window.setInterval(() => setLiveSched(getIbpScheduleNow()), 500);
    return () => window.clearInterval(id);
  }, []);

  const bands = liveSched.bands;
  const pct = ((10 - liveSched.secRemaining) / 10) * 100;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 font-semibold">
            CYCLE UTC #{liveSched.slotIndex + 1}/18 · {liveSched.utcNow} UTC
          </span>
          <span className="text-slate-400">
            Prochaine balise dans <strong className="text-cyan-300">{liveSched.secRemaining}s</strong>
          </span>
          {state && (
            <span
              className={`px-2 py-0.5 rounded border ${
                state.signalHeard
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                  : state.humRejected
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : 'border-slate-800 bg-[#07090E] text-slate-400'
              }`}
            >
              {state.inputSilent
                ? 'Entrée audio silencieuse (< -68 dBFS)'
                : state.humRejected
                  ? `Tonalité fixe ignorée (${state.peakToneHz} Hz · ronflette ?)`
                  : `SNR audio : ${state.liveSnrDb >= 0 ? '+' : ''}${state.liveSnrDb.toFixed(1)} dB (${state.peakToneHz} Hz)`}
            </span>
          )}
        </div>
        <span className="text-[11px] text-slate-500">
          Distances &amp; azimuts depuis {STATION_QTH.callsign} ({STATION_QTH.locator})
        </span>
      </div>

      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
        <div
          className="h-full bg-cyan-400 transition-all duration-300"
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        {bands.map((b, idx) => {
          const isTuned =
            tuneFreqHz !== undefined && Math.abs(tuneFreqHz - b.freqHz) <= 6000;
          const freqInfo = IBP_BANDS[idx];
          return (
            <button
              key={b.label}
              type="button"
              onClick={() => onSelectMode('IBP', freqInfo.usbDialHz)}
              className={`p-2.5 rounded-lg border text-left transition-colors ${
                isTuned
                  ? 'bg-cyan-500/15 border-cyan-500/50'
                  : 'bg-[#07090E] border-slate-800 hover:border-slate-600'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className={isTuned ? 'text-cyan-300 font-semibold' : 'text-slate-300'}>
                  {b.label} · {(freqInfo.usbDialHz / 1_000_000).toFixed(4)}
                </span>
                <Compass className="w-3 h-3 text-slate-500" />
              </div>
              <div className="text-[10px] font-mono text-slate-500">
                USB (−700 Hz · balise {(freqInfo.freqHz / 1_000_000).toFixed(3)})
              </div>
              <div className="mt-1 text-base font-mono font-bold text-amber-300">
                {b.beacon.callsign}
              </div>
              <div className="text-[11px] text-slate-300 truncate">{b.beacon.qth}</div>
              <div className="mt-0.5 text-[10px] font-mono text-slate-400">
                {b.beacon.distanceKm.toLocaleString('fr-FR')} km · {b.beacon.azimuthDeg}°
              </div>
            </button>
          );
        })}
      </div>

      {state && state.heardLog.length > 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#07090E] overflow-hidden max-h-48 overflow-y-auto">
          <table className="w-full text-xs font-mono">
            <thead className="bg-slate-900/70 text-slate-400 border-b border-slate-800 sticky top-0">
              <tr>
                <th className="text-left px-3 py-1.5">UTC</th>
                <th className="text-left px-3 py-1.5">Bande</th>
                <th className="text-left px-3 py-1.5">Balise</th>
                <th className="text-left px-3 py-1.5">QTH</th>
                <th className="text-right px-3 py-1.5">Distance</th>
                <th className="text-right px-3 py-1.5">SNR max</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {state.heardLog.map((row) => (
                <tr key={row.id}>
                  <td className="px-3 py-1.5 text-slate-400">{row.utc}</td>
                  <td className="px-3 py-1.5 text-cyan-300">{row.band}</td>
                  <td className="px-3 py-1.5 text-amber-300 font-semibold">{row.callsign}</td>
                  <td className="px-3 py-1.5 text-slate-300">{row.qth}</td>
                  <td className="px-3 py-1.5 text-right">{row.distanceKm} km</td>
                  <td className="px-3 py-1.5 text-right text-emerald-300">+{row.peakSnrDb} dB</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-3 rounded-lg border border-slate-800 bg-[#07090E] text-xs text-slate-400">
          Réglez votre Kenwood TS-140S en <strong className="text-slate-200">USB</strong> sur la
          fréquence affichée (700 Hz sous la balise pour entendre la note Morse à 700 Hz). Les 18
          balises émettent à tour de rôle pendant 10 s (100 W → 10 W → 1 W → 0.1 W).
        </div>
      )}
    </div>
  );
}

export function MfskFsqView({
  mode,
  state,
  onChangeCenterHz,
  onChangeFsqBaud,
  onSelectMode,
}: {
  mode: 'MFSK32' | 'FSQ';
  state: MfskFsqState | null;
  onChangeCenterHz: (hz: number) => void;
  onChangeFsqBaud: (b: 2 | 3 | 4.5 | 6) => void;
  onSelectMode: (m: DemodMode, freqHz?: number) => void;
}) {
  const bars = state?.toneBarsDb ?? new Float32Array(mode === 'MFSK32' ? 32 : 33).fill(-90);
  const centerHz = state?.centerHz ?? 1500;
  const fsqBauds: (2 | 3 | 4.5 | 6)[] = [2, 3, 4.5, 6];

  const channels =
    mode === 'MFSK32'
      ? [
          { hz: 9_265_000, label: '9.265 MHz (Radiogram)' },
          { hz: 15_770_000, label: '15.770 MHz (WRMI)' },
        ]
      : [
          { hz: 7_105_000, label: '7.105 (40m)' },
          { hz: 10_144_000, label: '10.144 (30m)' },
          { hz: 14_112_000, label: '14.112 (20m)' },
        ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              state?.carrierLocked
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {state?.statusLabel ?? `Attente signal ${mode}…`}
          </span>
          <span className="text-slate-400">
            SNR : {state ? `${state.snrDb >= 0 ? '+' : ''}${state.snrDb.toFixed(1)} dB` : '--'}
          </span>
          <span className="text-slate-500">{state?.symbolCount ?? 0} sym.</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {channels.map((ch) => (
            <button
              key={ch.hz}
              type="button"
              onClick={() => onSelectMode(mode, ch.hz)}
              className="px-2 py-1 rounded border border-slate-800 bg-[#07090E] text-[11px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
            >
              {ch.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 p-2.5 rounded-lg bg-[#07090E] border border-slate-800 text-xs">
        <label className="flex items-center gap-2 font-mono text-slate-300">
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

        {mode === 'FSQ' && (
          <div className="flex items-center gap-1 font-mono">
            <span className="text-slate-400 mr-1">Vitesse :</span>
            {fsqBauds.map((b) => {
              const active = state?.baudRate === b;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => onChangeFsqBaud(b)}
                  className={`px-2 py-0.5 rounded border text-[11px] ${
                    active
                      ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                      : 'bg-[#0B0E17] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {b} bd
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Live 32/33 tone bank visualizer */}
      <div className="p-2.5 rounded-lg bg-[#07090E] border border-slate-800">
        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1.5">
          <span className="flex items-center gap-1">
            <Waves className="w-3 h-3 text-cyan-400" />
            Banque de {bars.length} tonalités ({mode === 'MFSK32' ? '31.25 Hz / ton · 1 kHz' : '8.79 Hz / ton · 290 Hz'})
          </span>
          <span>Ton actif : {state && state.activeTone >= 0 ? `#${state.activeTone}` : '—'}</span>
        </div>
        <div className="h-14 flex items-end gap-[2px]">
          {Array.from(bars).map((db, idx) => {
            const norm = Math.max(4, Math.min(100, ((db + 90) / 65) * 100));
            const isActive = state?.activeTone === idx;
            return (
              <div
                key={idx}
                className={`flex-1 rounded-t-sm transition-all duration-75 ${
                  isActive ? 'bg-emerald-400' : 'bg-cyan-500/50'
                }`}
                style={{ height: `${norm}%` }}
              />
            );
          })}
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800 min-h-[120px] max-h-60 overflow-y-auto font-mono text-sm text-emerald-300 whitespace-pre-wrap">
        {state?.decodedText || (
          <span className="text-slate-500 text-xs">
            Aucun caractère décodé pour le moment. En attente d’une porteuse {mode} nette (USB, filtre centré autour de {centerHz} Hz).
          </span>
        )}
      </div>
    </div>
  );
}

export function RdsView({ state }: { state: RdsState | null }) {
  const s = state;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
            s?.synced
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : s?.iqRateOk
                ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
          }`}
        >
          {s?.statusLabel ?? 'Attente station FM avec sous-porteuse 57 kHz…'}
        </span>
        <div className="flex items-center gap-3 text-slate-400">
          <span>Pilote 19 kHz : {s ? `${s.pilotSnrDb.toFixed(1)} dB` : '--'}</span>
          <span>RDS 57 kHz : {s ? `${s.rdsSnrDb.toFixed(1)} dB` : '--'}</span>
          <span>Blocs CRC OK : {s?.validBlocks ?? 0}</span>
        </div>
      </div>

      {s && !s.iqRateOk && (
        <div className="p-3 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-200">
          Le décodage RDS utilise la sous-porteuse FM à <strong>57 kHz</strong> : il nécessite votre clé <strong>RTL-SDR</strong> (large bande IQ ≥ 180 kHz), et non l’entrée carte son du PC.
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800 md:col-span-2">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Radio className="w-3 h-3 text-cyan-400" />
            Nom de station (PS)
          </div>
          <div className="mt-1 text-2xl font-mono font-bold tracking-[0.2em] text-cyan-300">
            {s?.psName || '--------'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Code PI / PTY</div>
          <div className="mt-1 text-lg font-mono font-semibold text-amber-300">
            {s?.piCode || '----'}
          </div>
          <div className="text-[11px] text-slate-400">{s?.ptyLabel || '—'}</div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Heure RDS (CT)</div>
          <div className="mt-1 text-lg font-mono font-semibold text-emerald-300">
            {s?.clockTime || '--:-- UTC'}
          </div>
          <div className="text-[10px] text-slate-500">{s?.validGroups ?? 0} groupe(s)</div>
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800">
        <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">RadioText (RT)</div>
        <div className="font-mono text-sm text-emerald-300 min-h-[1.5rem]">
          {s?.radioText || <span className="text-slate-500 text-xs">En attente de groupes RadioText 2A/2B…</span>}
        </div>
      </div>

      {s && s.altFreqsMhz.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
          <span className="text-slate-400">Fréquences alternatives (AF) :</span>
          {s.altFreqsMhz.map((f) => (
            <span
              key={f}
              className="px-2 py-0.5 rounded bg-[#07090E] border border-slate-800 text-cyan-300"
            >
              {f.toFixed(1)} MHz
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function NdbView({
  state,
  onSelectMode,
  tuneFreqHz,
}: { state: NdbDgpsState | null } & TuneProps) {
  const quick = [
    { hz: 315_000, label: 'Cape Race DGPS (315 kHz)' },
    { hz: 307_000, label: 'Fox Island DGPS (307 kHz)' },
    { hz: 382_000, label: 'NDB Aéro (382 kHz)' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
            state?.signalKind !== 'NONE' && state
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
          }`}
        >
          {state?.statusLabel ?? 'Attente balise LF/MF NDB ou DGPS…'}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {quick.map((q) => {
            const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - q.hz) < 3000;
            return (
              <button
                key={q.hz}
                type="button"
                onClick={() => onSelectMode('NDB', q.hz)}
                className={`px-2 py-1 rounded border text-[11px] ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                    : 'bg-[#07090E] border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                {q.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Navigation className="w-3 h-3 text-cyan-400" />
            Type de balise
          </div>
          <div className="mt-1 text-base font-mono font-semibold text-cyan-300">
            {state?.signalKind === 'DGPS_MSK'
              ? `DGPS MSK ${state.dgpsBaud} bd`
              : state?.signalKind === 'NDB_CW'
                ? 'NDB Morse CW'
                : 'Veille LF/MF'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Tonalité / SNR</div>
          <div className="mt-1 text-base font-mono font-semibold text-emerald-300 tabular-nums">
            {state ? `${state.peakToneHz} Hz · +${state.snrDb.toFixed(1)} dB` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Vitesse Morse</div>
          <div className="mt-1 text-base font-mono font-semibold text-amber-300">
            {state ? `${state.wpm} MPM` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Indicateur porteuse</div>
          <div className="mt-1.5 flex items-center gap-2 text-xs font-mono text-slate-300">
            <span
              className={`inline-block w-2.5 h-2.5 rounded-full ${
                state?.toneActive ? 'bg-emerald-400' : 'bg-slate-700'
              }`}
            />
            {state?.toneActive ? 'Manipulation ON' : 'Silence / Off'}
          </div>
        </div>
      </div>

      <div className="p-3 rounded-lg bg-[#05070B] border border-slate-800 font-mono text-lg text-emerald-300 tracking-widest min-h-[3.2rem]">
        {state?.decodedId || (
          <span className="text-slate-500 text-xs tracking-normal">
            En attente d’indicatif Morse NDB (ex. SB, YSJ, CY…) — fonctionne en USB/CW avec décalage d’environ 400 à 1020 Hz.
          </span>
        )}
      </div>

      {state && state.recentIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
          <span className="text-slate-400">Indicatifs reçus :</span>
          {state.recentIds.map((id) => (
            <span
              key={id}
              className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold"
            >
              {id}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function LoraView({
  state,
  onSelectMode,
  tuneFreqHz,
}: { state: LoraState | null } & TuneProps) {
  const quick = [
    { hz: 906_875_000, label: '906.875 MHz (Meshtastic NA)' },
    { hz: 915_000_000, label: '915.0 MHz (ISM NA)' },
    { hz: 433_175_000, label: '433.175 MHz (EU)' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span
          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
            state?.activeBurst
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              : state?.iqRateOk
                ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
          }`}
        >
          {state?.statusLabel ?? 'Veille rafales chirp CSS (125 / 250 / 500 kHz)…'}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {quick.map((q) => {
            const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - q.hz) < 50_000;
            return (
              <button
                key={q.hz}
                type="button"
                onClick={() => onSelectMode('LORA', q.hz)}
                className={`px-2 py-1 rounded border text-[11px] ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200'
                    : 'bg-[#07090E] border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                {q.label}
              </button>
            );
          })}
        </div>
      </div>

      {state && !state.iqRateOk && (
        <div className="p-3 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-200">
          La détection des chirps LoRa / Meshtastic (125–500 kHz) nécessite votre clé <strong>RTL-SDR</strong> (flux IQ ≥ 200 kHz).
        </div>
      )}

      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Cpu className="w-3 h-3 text-teal-400" />
            Rafales détectées
          </div>
          <div className="mt-1 text-xl font-mono font-semibold text-teal-300 tabular-nums">
            {state?.burstCount ?? 0}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Signal className="w-3 h-3 text-cyan-400" />
            SNR crête
          </div>
          <div className="mt-1 text-xl font-mono font-semibold text-cyan-300 tabular-nums">
            {state ? `${state.lastPeakSnrDb >= 0 ? '+' : ''}${state.lastPeakSnrDb.toFixed(1)} dB` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Plancher bruit IQ</div>
          <div className="mt-1 text-xl font-mono font-semibold text-slate-300 tabular-nums">
            {state ? `${state.noiseFloorDb.toFixed(1)} dB` : '--'}
          </div>
        </div>
      </div>

      {state && state.bursts.length > 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#07090E] overflow-hidden max-h-56 overflow-y-auto">
          <table className="w-full text-xs font-mono">
            <thead className="bg-slate-900/70 text-slate-400 border-b border-slate-800 sticky top-0">
              <tr>
                <th className="text-left px-3 py-1.5">UTC</th>
                <th className="text-right px-3 py-1.5">Décalage</th>
                <th className="text-right px-3 py-1.5">Largeur</th>
                <th className="text-center px-3 py-1.5">SF est.</th>
                <th className="text-center px-3 py-1.5">Pente</th>
                <th className="text-right px-3 py-1.5">SNR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {state.bursts.map((b) => (
                <tr key={b.id}>
                  <td className="px-3 py-1.5 text-slate-400">{b.utc}</td>
                  <td className="px-3 py-1.5 text-right">{(b.offsetHz / 1000).toFixed(1)} kHz</td>
                  <td className="px-3 py-1.5 text-right text-cyan-300">{b.bandwidthKhz} kHz</td>
                  <td className="px-3 py-1.5 text-center text-amber-300">{b.sfEstimate}</td>
                  <td className="px-3 py-1.5 text-center">{b.direction}</td>
                  <td className="px-3 py-1.5 text-right text-emerald-300">+{b.snrDb} dB</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-3 rounded-lg border border-slate-800 bg-[#07090E] text-xs text-slate-400">
          Détecte en direct les pentes linéaires (chirps montants/descendants) des trames LoRa et Meshtastic sur le flux IQ large bande RTL-SDR.
        </div>
      )}
    </div>
  );
}
