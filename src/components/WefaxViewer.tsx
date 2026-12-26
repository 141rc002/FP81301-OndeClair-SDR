import { useEffect, useRef, useState } from 'react';
import { Download, Trash2, CloudRain, Play, RotateCcw, Radio } from 'lucide-react';
import { RasterTriggerState } from '../dsp/decoders';
import { RasterZoomViewport } from './RasterZoomViewport';

interface WefaxViewerProps {
  lines: Uint8ClampedArray[];
  width: number;
  totalLines: number;
  toneHz: number;
  lpm: 60 | 90 | 120;
  onChangeLpm: (lpm: 60 | 90 | 120) => void;
  state: RasterTriggerState;
  startSignalLabel: string;
  autoTrigger: boolean;
  onToggleAutoTrigger: () => void;
  onForceStart: () => void;
  onRearm: () => void;
  onClear: () => void;
}

export function WefaxViewer({
  lines,
  width,
  totalLines,
  toneHz,
  lpm,
  onChangeLpm,
  state,
  startSignalLabel,
  autoTrigger,
  onToggleAutoTrigger,
  onForceStart,
  onRearm,
  onClear,
}: WefaxViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const backingRef = useRef<HTMLCanvasElement | null>(null);
  const rowImgRef = useRef<ImageData | null>(null);
  const renderCacheRef = useRef<{
    count: number;
    firstRowRef: Uint8ClampedArray | null;
    width: number;
    phaseShiftPx: number;
    slantPxPerLine: number;
    invertColors: boolean;
    contrastGamma: number;
    allocHeight: number;
  }>({
    count: 0,
    firstRowRef: null,
    width: 0,
    phaseShiftPx: 0,
    slantPxPerLine: 0,
    invertColors: false,
    contrastGamma: 1.45,
    allocHeight: 0,
  });

  const [phaseShiftPct, setPhaseShiftPct] = useState(0);
  const [slantPxPerLine, setSlantPxPerLine] = useState(0);
  const [invertColors, setInvertColors] = useState(false);
  const [contrastGamma, setContrastGamma] = useState(1.45);

  const phaseShiftPx = Math.round((phaseShiftPct / 100) * width);

  const height = Math.max(1, lines.length);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || lines.length === 0) {
      renderCacheRef.current.count = 0;
      renderCacheRef.current.firstRowRef = null;
      return;
    }

    if (!backingRef.current) {
      backingRef.current = document.createElement('canvas');
    }
    const backing = backingRef.current;
    const minAllocHeight = Math.ceil(Math.max(400, lines.length) / 400) * 400;
    let canvasResized = false;
    if (backing.width !== width || backing.height < minAllocHeight) {
      const prevCopy = document.createElement('canvas');
      if (backing.width === width && backing.height > 0) {
        prevCopy.width = backing.width;
        prevCopy.height = backing.height;
        prevCopy.getContext('2d')?.drawImage(backing, 0, 0);
      }
      backing.width = width;
      backing.height = minAllocHeight;
      if (prevCopy.width === width && prevCopy.height > 0) {
        backing.getContext('2d')?.drawImage(prevCopy, 0, 0);
      }
      canvasResized = true;
    }

    if (canvas.width !== width || canvas.height !== backing.height) {
      canvas.width = width;
      canvas.height = backing.height;
      canvasResized = true;
    }

    const backCtx = backing.getContext('2d');
    const visCtx = canvas.getContext('2d');
    if (!backCtx || !visCtx) return;

    if (!rowImgRef.current || rowImgRef.current.width !== width) {
      rowImgRef.current = backCtx.createImageData(width, 1);
    }
    const rowImg = rowImgRef.current;
    const rowData = rowImg.data;

    const prev = renderCacheRef.current;
    const canAppendOnly =
      prev.width === width &&
      prev.phaseShiftPx === phaseShiftPx &&
      prev.slantPxPerLine === slantPxPerLine &&
      prev.invertColors === invertColors &&
      prev.contrastGamma === contrastGamma &&
      prev.count > 0 &&
      lines.length >= prev.count &&
      lines[0] === prev.firstRowRef;

    const startY = canAppendOnly ? prev.count : 0;
    const rowsToDraw = lines.length - startY;

    if (canvasResized && canAppendOnly) {
      visCtx.drawImage(backing, 0, 0, width, prev.count, 0, 0, width, prev.count);
    }

    if (rowsToDraw > 0) {
      // Precomputed 256-entry gamma LUT keeps per-line blitting instant on older CPUs
      const lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        const mapped = Math.round(255 * Math.pow(i / 255, contrastGamma));
        lut[i] = invertColors ? 255 - mapped : mapped;
      }

      // Draw each newly completed line individually from its buffered ImageData row
      for (let y = startY; y < lines.length; y++) {
        const row = lines[y];
        const totalShift = Math.round(phaseShiftPx + y * slantPxPerLine);
        for (let x = 0; x < width; x++) {
          const srcX = (((x + totalShift) % width) + width) % width;
          const lum = lut[row[srcX]];
          const idx = x * 4;
          rowData[idx] = lum;
          rowData[idx + 1] = lum;
          rowData[idx + 2] = lum;
          rowData[idx + 3] = 255;
        }
        backCtx.putImageData(rowImg, 0, y);
        visCtx.putImageData(rowImg, 0, y);
      }
    }

    renderCacheRef.current = {
      count: lines.length,
      firstRowRef: lines[0] ?? null,
      width,
      phaseShiftPx,
      slantPxPerLine,
      invertColors,
      contrastGamma,
      allocHeight: backing.height,
    };
  }, [lines, width, height, phaseShiftPx, slantPxPerLine, invertColors, contrastGamma]);

  const handleAutoPhase = () => {
    if (lines.length < 4 || width <= 0) return;
    const sampleStart = Math.max(0, lines.length - 30);
    const colSums = new Float64Array(width);
    for (let y = sampleStart; y < lines.length; y++) {
      const row = lines[y];
      const slantOff = Math.round(y * slantPxPerLine);
      for (let x = 0; x < width; x++) {
        const srcX = (((x + slantOff) % width) + width) % width;
        colSums[x] += row[srcX];
      }
    }
    // Locate the darkest vertical sync margin band (~1.5% of line width)
    const bandW = Math.max(8, Math.round(width * 0.015));
    let minSum = Infinity;
    let bestCol = 0;
    let winSum = 0;
    for (let x = 0; x < bandW; x++) winSum += colSums[x];
    for (let x = 0; x < width; x++) {
      if (winSum < minSum) {
        minSum = winSum;
        bestCol = x;
      }
      winSum -= colSums[x];
      winSum += colSums[(x + bandW) % width];
    }
    // Wrap shift into [-50%, +50%] so the black margin lands cleanly at the left edge
    let rawPct = (bestCol / width) * 100;
    if (rawPct > 50) rawPct -= 100;
    setPhaseShiftPct(Math.round(rawPct * 5) / 5);
  };

  const exportPng = () => {
    const backing = backingRef.current;
    if (!backing || lines.length === 0) return;
    const out = document.createElement('canvas');
    out.width = width;
    out.height = lines.length;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(backing, 0, 0, width, lines.length, 0, 0, width, lines.length);
    const url = out.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `wefax-carte-meteo-${Date.now()}.png`;
    a.click();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-slate-400 font-mono tabular-nums">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-semibold ${
              state === 'RECEIVING'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : state === 'PHASING'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            <Radio className="w-3 h-3" />
            {state === 'RECEIVING'
              ? 'RÉCEPTION'
              : state === 'PHASING'
              ? 'PHASAGE'
              : 'ATTENTE SIGNAL'}
          </span>
          <span className="font-sans text-slate-300">{startSignalLabel}</span>
          <span aria-hidden="true">·</span>
          <span>
            Lignes : <strong className="text-cyan-300">{totalLines}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Sous-porteuse : <strong className="text-amber-300">{toneHz} Hz</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleAutoTrigger}
            className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors ${
              autoTrigger
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400'
            }`}
            title="Lance et réarme automatiquement le décodage sur le signal 300/675 Hz ou phasage"
          >
            Déclenchement {autoTrigger ? 'Auto' : 'Manuel'}
          </button>

          {state !== 'RECEIVING' ? (
            <button
              type="button"
              onClick={onForceStart}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 text-xs font-medium"
            >
              <Play className="w-3 h-3 fill-current" />
              Démarrer
            </button>
          ) : (
            <button
              type="button"
              onClick={onRearm}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#07090E] border border-slate-700 text-slate-300 hover:border-cyan-500/50 text-xs"
              title="Réarmer pour attendre la prochaine transmission WEFAX"
            >
              <RotateCcw className="w-3 h-3" />
              Réarmer
            </button>
          )}

          <label className="flex items-center gap-1.5 text-slate-400">
            <span>Vitesse</span>
            <select
              value={lpm}
              onChange={(e) => onChangeLpm(Number(e.target.value) as 60 | 90 | 120)}
              className="bg-[#07090E] border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value={120}>120 LPM (Météo)</option>
              <option value={90}>90 LPM</option>
              <option value={60}>60 LPM</option>
            </select>
          </label>

          <label
            className="flex items-center gap-1.5 text-slate-400"
            title="Décalage horizontal manuel (-50 % à +50 % de la largeur de ligne) pour recentrer la marge noire"
          >
            <span>Phasing</span>
            <input
              type="range"
              min={-50}
              max={50}
              step={0.2}
              value={phaseShiftPct}
              onChange={(e) => setPhaseShiftPct(Number(e.target.value))}
              className="w-24 sdr-slider"
            />
            <span className="font-mono text-[11px] text-slate-300 w-12 text-right">
              {phaseShiftPct > 0 ? `+${phaseShiftPct.toFixed(1)}%` : `${phaseShiftPct.toFixed(1)}%`}
            </span>
            {phaseShiftPct !== 0 && (
              <button
                type="button"
                onClick={() => setPhaseShiftPct(0)}
                className="px-1.5 py-0.5 rounded border border-slate-700 text-[10px] text-slate-300 hover:text-cyan-300"
                title="Réinitialiser le phasing à 0 %"
              >
                0%
              </button>
            )}
          </label>

          <button
            type="button"
            disabled={lines.length < 4}
            onClick={handleAutoPhase}
            className="px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40 text-xs"
            title="Centre automatiquement la marge noire de synchronisation sur le bord gauche"
          >
            Phasing auto
          </button>

          <label
            className="flex items-center gap-1.5 text-slate-400"
            title={`Corrige une dérive d'horloge (${width > 0 ? Math.round((slantPxPerLine / width) * 1_000_000) : 0} ppm)`}
          >
            <span>Inclinaison</span>
            <input
              type="range"
              min={-15}
              max={15}
              step={0.1}
              value={slantPxPerLine}
              onChange={(e) => setSlantPxPerLine(Number(e.target.value))}
              className="w-20 sdr-slider"
            />
            <span className="font-mono text-[11px] text-slate-300 w-10 text-right">
              {slantPxPerLine === 0 ? '0' : slantPxPerLine.toFixed(1)}
            </span>
            {slantPxPerLine !== 0 && (
              <button
                type="button"
                onClick={() => setSlantPxPerLine(0)}
                className="px-1.5 py-0.5 rounded border border-slate-700 text-[10px] text-slate-300 hover:text-cyan-300"
                title="Réinitialiser l'inclinaison"
              >
                0
              </button>
            )}
          </label>

          <label
            className="flex items-center gap-1.5 text-slate-400"
            title="Assombrit ou éclaircit les traits fins et chiffres de la carte (gamma)"
          >
            <span>Contraste</span>
            <input
              type="range"
              min={0.7}
              max={2.6}
              step={0.05}
              value={contrastGamma}
              onChange={(e) => setContrastGamma(Number(e.target.value))}
              className="w-20 sdr-slider"
            />
            <span className="font-mono text-[11px] text-slate-300 w-8 text-right">
              {contrastGamma.toFixed(2)}
            </span>
          </label>

          <button
            type="button"
            onClick={() => setInvertColors((v) => !v)}
            className={`px-2.5 py-1 rounded border text-xs transition-colors ${
              invertColors
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-300'
            }`}
          >
            Inverser
          </button>

          <button
            type="button"
            disabled={lines.length === 0}
            onClick={exportPng}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            PNG
          </button>

          <button
            type="button"
            onClick={onClear}
            className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <RasterZoomViewport
        title={`Carte WEFAX (${width}×${lines.length} px)`}
        nativeWidth={width}
        nativeHeight={height}
        lineCount={lines.length}
        defaultHeightClass="h-[clamp(580px,74vh,840px)]"
        expandedHeightClass="h-[88vh]"
        canvasRef={canvasRef}
        emptyState={
          <div className="flex flex-col items-center justify-center text-center px-4 py-8">
            <CloudRain className="w-5 h-5 text-cyan-400 mb-2" />
            <div className="text-sm font-medium text-slate-200">
              {state === 'PHASING'
                ? 'Signal de lancement WEFAX détecté — synchronisation de phase en cours…'
                : 'En attente du signal de lancement de la station WEFAX (300 / 675 Hz ou phasage)'}
            </div>
            <p className="mt-1 text-xs text-slate-400 max-w-lg">
              Le tracé démarre automatiquement dès réception du signal de début d&apos;émission (USB 1500/2300 Hz). Cliquez sur &laquo; Démarrer &raquo; pour capturer immédiatement sans attendre.
            </p>
          </div>
        }
      />
    </div>
  );
}
