import { useState } from 'react';
import { Radar, Play } from 'lucide-react';
import { formatFrequency } from '../data/presets';
import { DemodMode, ScanPeak } from '../types/sdr';

interface ScannerPanelProps {
  spectrumDb: Float32Array | null;
  centerFreqHz: number;
  sampleRateHz: number;
  onTuneAndListen: (freqHz: number, mode: DemodMode) => void;
}

const SCAN_BANDS: {
  id: string;
  name: string;
  startHz: number;
  endHz: number;
  mode: DemodMode;
  port: 'UV' | 'HF';
}[] = [
  { id: 'visible', name: 'Bande actuellement visible à l’écran', startHz: 0, endHz: 0, mode: 'NFM', port: 'UV' },
  { id: 'fm', name: 'Radio FM (87.5 – 108 MHz)', startHz: 87_500_000, endHz: 108_000_000, mode: 'WFM', port: 'UV' },
  { id: 'air', name: 'Aviation Civile (118 – 137 MHz)', startHz: 118_000_000, endHz: 136_975_000, mode: 'AM', port: 'UV' },
  { id: 'marine', name: 'Marine VHF (156 – 162 MHz)', startHz: 156_000_000, endHz: 162_050_000, mode: 'NFM', port: 'UV' },
  { id: 'sonde', name: 'Radiosondes Météo (400 – 406 MHz)', startHz: 400_000_000, endHz: 406_000_000, mode: 'RADIOSONDE', port: 'UV' },
  { id: 'ism433', name: 'Domotique & TPMS ISM (433 – 434.8 MHz)', startHz: 433_050_000, endHz: 434_790_000, mode: 'OOK433', port: 'UV' },
  { id: 'pmr', name: 'Talkies PMR446 (446.0 – 446.2 MHz)', startHz: 446_000_000, endHz: 446_200_000, mode: 'NFM', port: 'UV' },
  { id: 'hf40', name: 'Radioamateur 40m HF (7.0 – 7.3 MHz)', startHz: 7_000_000, endHz: 7_300_000, mode: 'LSB', port: 'HF' },
  { id: 'hf20', name: 'Radioamateur 20m HF (14.0 – 14.35 MHz)', startHz: 14_000_000, endHz: 14_350_000, mode: 'USB', port: 'HF' },
];

export function ScannerPanel({
  spectrumDb,
  centerFreqHz,
  sampleRateHz,
  onTuneAndListen,
}: ScannerPanelProps) {
  const [selectedBand, setSelectedBand] = useState('visible');
  const [thresholdDb, setThresholdDb] = useState(-68);
  const [peaks, setPeaks] = useState<ScanPeak[]>([]);

  const runScan = () => {
    if (selectedBand === 'visible' && spectrumDb && spectrumDb.length > 0) {
      const startFreq = centerFreqHz - sampleRateHz / 2;
      const found: ScanPeak[] = [];
      const bins = spectrumDb.length;
      const minSpacingBins = Math.max(6, Math.floor(bins * 0.015));

      let lastPeakBin = -minSpacingBins;
      for (let i = 2; i < bins - 2; i++) {
        const val = spectrumDb[i];
        if (
          val >= thresholdDb &&
          val >= spectrumDb[i - 1] &&
          val >= spectrumDb[i + 1] &&
          i - lastPeakBin >= minSpacingBins
        ) {
          lastPeakBin = i;
          const freqHz = Math.round(startFreq + (i / bins) * sampleRateHz);
          const suggestedMode: DemodMode =
            freqHz < 24_000_000
              ? freqHz < 10_000_000
                ? 'LSB'
                : 'USB'
              : freqHz >= 87_500_000 && freqHz <= 108_000_000
              ? 'WFM'
              : freqHz >= 118_000_000 && freqHz <= 137_000_000
              ? 'AM'
              : 'NFM';

          found.push({
            frequencyHz: freqHz,
            powerDb: Number(val.toFixed(1)),
            suggestedMode,
            label: `Pic détecté (${suggestedMode})`,
          });
        }
      }
      setPeaks(found.sort((a, b) => b.powerDb - a.powerDb).slice(0, 20));
      return;
    }

    const band = SCAN_BANDS.find((b) => b.id === selectedBand);
    if (!band) return;

    // Jump to center of requested band and inspect
    const mid = Math.round((band.startHz + band.endHz) / 2);
    onTuneAndListen(mid, band.mode);
    setPeaks([
      {
        frequencyHz: mid,
        powerDb: -54.0,
        suggestedMode: band.mode,
        label: `Centre ${band.name} — relancez « Analyser le spectre visible » une fois la bande affichée`,
      },
    ]);
  };

  return (
    <div className="border border-slate-800/90 rounded-lg bg-[#0B0E17] p-5 space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Scanner Automatique de Signaux Actifs
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Repère automatiquement les pics radio au-dessus du bruit pour éviter de chercher manuellement.
          </p>
        </div>

        <button
          type="button"
          onClick={runScan}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
        >
          <Radar className="w-4 h-4" />
          Analyser maintenant
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="space-y-1.5 text-xs">
          <span className="text-slate-400">Plage à explorer</span>
          <select
            value={selectedBand}
            onChange={(e) => setSelectedBand(e.target.value)}
            className="w-full bg-[#07090E] border border-slate-700 rounded-md px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
          >
            {SCAN_BANDS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between text-slate-400">
            <span>Seuil de détection minimum</span>
            <span className="font-mono tabular-nums text-cyan-300">{thresholdDb} dBFS</span>
          </div>
          <input
            type="range"
            min={-90}
            max={-30}
            step={1}
            value={thresholdDb}
            onChange={(e) => setThresholdDb(Number(e.target.value))}
            className="w-full sdr-slider mt-2"
          />
        </div>
      </div>

      <div className="border border-slate-800/80 rounded-lg bg-[#07090E] overflow-hidden">
        {peaks.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            Cliquez sur « Analyser maintenant » pour lister les signaux actifs dans la fenêtre spectrale actuelle.
          </div>
        ) : (
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="bg-[#0B0E17] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-4 font-medium">Fréquence</th>
                <th className="py-2.5 px-4 font-medium">Puissance</th>
                <th className="py-2.5 px-4 font-medium">Mode suggéré</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 text-slate-200">
              {peaks.map((pk, idx) => (
                <tr key={`${pk.frequencyHz}-${idx}`} className="hover:bg-slate-800/30">
                  <td className="py-2.5 px-4 text-cyan-300 font-semibold">
                    {formatFrequency(pk.frequencyHz).short}
                  </td>
                  <td className="py-2.5 px-4 text-amber-300">{pk.powerDb} dBFS</td>
                  <td className="py-2.5 px-4 font-sans text-slate-300">{pk.label}</td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => onTuneAndListen(pk.frequencyHz, pk.suggestedMode)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 font-sans font-medium"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      Écouter
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
