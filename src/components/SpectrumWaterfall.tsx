import { MutableRefObject, useEffect, useRef, useState, useCallback } from 'react';
import { Crosshair } from 'lucide-react';
import { formatFrequency } from '../data/presets';
import { ColormapId } from '../types/sdr';

export interface RttyWaterfallOverlay {
  centerHz: number;
  markHz: number;
  spaceHz: number;
  shiftHz: number;
  baudRate: number;
  reverse: boolean;
  snrDb: number;
  framingPct: number;
  locked: boolean;
  callsign?: string;
  snippet?: string;
  otherPeaks?: number[];
  audioBaseFreqHz: number;
  isLsb?: boolean;
}

interface SpectrumWaterfallProps {
  spectrumDb: Float32Array | null;
  spectrumLiveRef?: MutableRefObject<Float32Array | null>;
  spectrumSeqRef?: MutableRefObject<number>;
  centerFreqHz: number;
  tuneFreqHz: number;
  markerFreqHz?: number;
  sampleRateHz: number;
  bandwidthHz: number;
  colormap: ColormapId;
  onChangeColormap: (c: ColormapId) => void;
  fftSize: number;
  onChangeFftSize: (size: number) => void;
  onTuneFreq: (freqHz: number) => void;
  onCenterFreq?: () => void;
  vfoStepHz?: number;
  canChangeSampleRate?: boolean;
  onChangeSampleRate?: (rateHz: number) => void;
  rttyOverlay?: RttyWaterfallOverlay | null;
  onSelectRttyAudioHz?: (audioHz: number) => void;
}

const DB_MIN = -105;
const DB_MAX = -15;

function buildColorLut(id: ColormapId): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let r = 0;
    let g = 0;
    let b = 0;

    if (id === 'cyan') {
      if (t < 0.35) {
        const k = t / 0.35;
        r = 7;
        g = 12 + k * 45;
        b = 24 + k * 75;
      } else if (t < 0.72) {
        const k = (t - 0.35) / 0.37;
        r = 7 + k * 14;
        g = 57 + k * 155;
        b = 99 + k * 135;
      } else {
        const k = (t - 0.72) / 0.28;
        r = 21 + k * 234;
        g = 212 + k * 25;
        b = 234 - k * 160;
      }
    } else if (id === 'thermal') {
      if (t < 0.33) {
        const k = t / 0.33;
        r = k * 120;
        g = 8;
        b = 40 + k * 80;
      } else if (t < 0.68) {
        const k = (t - 0.33) / 0.35;
        r = 120 + k * 130;
        g = 8 + k * 120;
        b = 120 - k * 110;
      } else {
        const k = (t - 0.68) / 0.32;
        r = 250;
        g = 128 + k * 127;
        b = 10 + k * 210;
      }
    } else if (id === 'viridis') {
      r = Math.round(255 * Math.min(1, Math.max(0, 0.27 + t * 0.65 - Math.sin(t * Math.PI) * 0.3)));
      g = Math.round(255 * Math.min(1, Math.max(0, t * 0.92)));
      b = Math.round(255 * Math.min(1, Math.max(0, 0.33 + Math.sin(t * Math.PI) * 0.45 - t * 0.45)));
    } else {
      if (t < 0.4) {
        const k = t / 0.4;
        r = 5;
        g = 20 + k * 120;
        b = 60 + k * 170;
      } else if (t < 0.75) {
        const k = (t - 0.4) / 0.35;
        r = k * 245;
        g = 140 + k * 105;
        b = 230 * (1 - k);
      } else {
        const k = (t - 0.75) / 0.25;
        r = 245 + k * 10;
        g = 245 * (1 - k * 0.75);
        b = 0;
      }
    }

    lut[i * 4] = r;
    lut[i * 4 + 1] = g;
    lut[i * 4 + 2] = b;
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

export function SpectrumWaterfall({
  spectrumDb,
  spectrumLiveRef,
  spectrumSeqRef,
  centerFreqHz,
  tuneFreqHz,
  markerFreqHz,
  sampleRateHz,
  bandwidthHz,
  colormap,
  onChangeColormap,
  fftSize,
  onChangeFftSize,
  onTuneFreq,
  onCenterFreq,
  vfoStepHz = 1_000,
  canChangeSampleRate,
  onChangeSampleRate,
  rttyOverlay,
  onSelectRttyAudioHz,
}: SpectrumWaterfallProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasAreaRef = useRef<HTMLDivElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waterfallCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wfImageRef = useRef<ImageData | null>(null);
  const specGradRef = useRef<CanvasGradient | null>(null);
  const lutRef = useRef<Uint8ClampedArray>(buildColorLut(colormap));
  const lastSeqRef = useRef<number>(-1);
  const effectiveMarkerFreqHz = markerFreqHz ?? tuneFreqHz;
  const tuningRef = useRef({
    centerFreqHz,
    tuneFreqHz: effectiveMarkerFreqHz,
    sampleRateHz,
    bandwidthHz,
    vfoStepHz,
    onTuneFreq,
    rttyOverlay,
  });
  tuningRef.current = {
    centerFreqHz,
    tuneFreqHz: effectiveMarkerFreqHz,
    sampleRateHz,
    bandwidthHz,
    vfoStepHz,
    onTuneFreq,
    rttyOverlay,
  };

  const [hoverInfo, setHoverInfo] = useState<{
    freqHz: number;
    db: number | null;
    xPct: number;
  } | null>(null);

  useEffect(() => {
    lutRef.current = buildColorLut(colormap);
  }, [colormap]);

  const drawFrame = useCallback((binsData: Float32Array, scrollWaterfall: boolean) => {
    const specCanvas = spectrumCanvasRef.current;
    const wfCanvas = waterfallCanvasRef.current;
    if (!specCanvas || !wfCanvas || binsData.length === 0) return;

    const {
      centerFreqHz: cFreq,
      tuneFreqHz: tFreq,
      sampleRateHz: sRate,
      bandwidthHz: bwHz,
    } = tuningRef.current;

    const w = specCanvas.width;
    const h = specCanvas.height;
    const ctx = specCanvas.getContext('2d');
    if (!ctx) return;

    // 1. Background & Grid
    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748b';

    for (let db = -90; db <= -30; db += 15) {
      const y = ((DB_MAX - db) / (DB_MAX - DB_MIN)) * (h - 22);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.fillText(`${db} dB`, 6, y - 3);
    }

    // Frequency grid ticks
    const startFreq = cFreq - sRate / 2;
    const ticks = 6;
    for (let i = 1; i < ticks; i++) {
      const x = (i / ticks) * w;
      const f = startFreq + (i / ticks) * sRate;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h - 22);
      ctx.stroke();
      const label =
        sRate <= 25_000 && f >= 1_000_000
          ? `${(f / 1_000_000).toFixed(4)} MHz`
          : formatFrequency(f).short;
      ctx.fillText(label, x - 28, h - 6);
    }

    // 2. Passband filter shaded box around effectiveMarkerFreqHz + VFO dial line when offset (soundcard USB/LSB)
    const tuneNorm = (tFreq - startFreq) / sRate;
    const bwNorm = Math.max(0.004, bwHz / sRate);
    const tuneX = tuneNorm * w;
    const bwPx = Math.max(6, bwNorm * w);

    ctx.fillStyle = 'rgba(6, 182, 212, 0.14)';
    ctx.fillRect(tuneX - bwPx / 2, 0, bwPx, h - 22);

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(tuneX, 0);
    ctx.lineTo(tuneX, h - 22);
    ctx.stroke();

    const { rttyOverlay: rtty } = tuningRef.current;

    if (rtty) {
      // Draw crisp Aurora-style Mark/Space bracket on the main spectrum
      const toRf = (af: number) =>
        rtty.isLsb ? rtty.audioBaseFreqHz - af : rtty.audioBaseFreqHz + af;
      const mRf = toRf(rtty.markHz);
      const sRf = toRf(rtty.spaceHz);
      const mX = ((mRf - startFreq) / sRate) * w;
      const sX = ((sRf - startFreq) / sRate) * w;
      const leftX = Math.min(mX, sX);
      const rightX = Math.max(mX, sX);
      const padX = Math.max(4, rightX - leftX);

      // Subtle shaded passband background
      ctx.fillStyle = rtty.locked ? 'rgba(16, 185, 129, 0.14)' : 'rgba(6, 182, 212, 0.10)';
      ctx.fillRect(leftX - 8, 0, padX + 16, h - 22);

      // Mark & Space vertical lines
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(mX, 16);
      ctx.lineTo(mX, h - 22);
      ctx.stroke();

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(sX, 16);
      ctx.lineTo(sX, h - 22);
      ctx.stroke();

      // Tiny M / S caps
      ctx.font = 'bold 9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#34d399';
      ctx.fillText('M', mX - 3, 12);
      ctx.fillStyle = '#22d3ee';
      ctx.fillText('S', sX - 3, 12);

      // Secondary detected twin-peak ticks
      if (rtty.otherPeaks && rtty.otherPeaks.length > 0) {
        ctx.font = '9px "JetBrains Mono", monospace';
        for (const pHz of rtty.otherPeaks) {
          const pX = ((toRf(pHz) - startFreq) / sRate) * w;
          if (pX < 8 || pX > w - 8) continue;
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(pX, 18);
          ctx.lineTo(pX, h - 22);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    } else if (Math.abs(tuneFreqHz - tFreq) > 50) {
      const dialX = ((tuneFreqHz - startFreq) / sRate) * w;
      if (dialX >= 2 && dialX <= w - 2) {
        ctx.save();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.7)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(dialX, 0);
        ctx.lineTo(dialX, h - 22);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#22d3ee';
        ctx.fillText('VFO', Math.min(w - 28, dialX + 4), 12);
        ctx.restore();
      }
    }

    // 3. Spectrum trace
    const bins = binsData.length;
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const binStart = Math.floor((x / w) * bins);
      const binEnd = Math.max(binStart + 1, Math.floor(((x + 1) / w) * bins));
      let peak = -120;
      for (let b = binStart; b < binEnd && b < bins; b++) {
        if (binsData[b] > peak) peak = binsData[b];
      }
      const norm = Math.max(0, Math.min(1, (peak - DB_MIN) / (DB_MAX - DB_MIN)));
      const y = (1 - norm) * (h - 24);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.lineTo(w, h - 22);
    ctx.lineTo(0, h - 22);
    ctx.closePath();
    if (!specGradRef.current) {
      const grad = ctx.createLinearGradient(0, 0, 0, h - 22);
      grad.addColorStop(0, 'rgba(6, 182, 212, 0.25)');
      grad.addColorStop(1, 'rgba(6, 182, 212, 0.01)');
      specGradRef.current = grad;
    }
    ctx.fillStyle = specGradRef.current;
    ctx.fill();

    // 4. Waterfall update via 1-row upload + native canvas scroll (orders of magnitude lighter on older GPUs)
    if (!scrollWaterfall) return;
    const wfCtx = wfCanvas.getContext('2d', { alpha: false });
    if (wfCtx) {
      const wfW = wfCanvas.width;
      const wfH = wfCanvas.height;
      if (!wfImageRef.current || wfImageRef.current.width !== wfW || wfImageRef.current.height !== 1) {
        wfImageRef.current = wfCtx.createImageData(wfW, 1);
      }

      // Scroll existing waterfall down by 1 pixel inside canvas memory (avoids re-uploading 1+ MB every frame)
      wfCtx.drawImage(wfCanvas, 0, 0, wfW, wfH - 1, 0, 1, wfW, wfH - 1);

      const row = wfImageRef.current;
      const data = row.data;
      const lut = lutRef.current;
      const markerX = Math.round(tuneNorm * wfW);
      const scaleX = bins / wfW;
      for (let x = 0; x < wfW; x++) {
        const binStart = (x * scaleX) | 0;
        let binEnd = ((x + 1) * scaleX) | 0;
        if (binEnd <= binStart) binEnd = binStart + 1;
        let peak = -120;
        for (let b = binStart; b < binEnd && b < bins; b++) {
          const v = binsData[b];
          if (v > peak) peak = v;
        }
        const px = x * 4;
        if (x === markerX) {
          data[px] = 245;
          data[px + 1] = 158;
          data[px + 2] = 11;
          data[px + 3] = 255;
        } else {
          let idx = Math.round(((peak - DB_MIN) / (DB_MAX - DB_MIN)) * 255);
          if (idx < 0) idx = 0;
          else if (idx > 255) idx = 255;
          const l = idx * 4;
          data[px] = lut[l];
          data[px + 1] = lut[l + 1];
          data[px + 2] = lut[l + 2];
          data[px + 3] = 255;
        }
      }
      wfCtx.putImageData(row, 0, 0);
    }
  }, []);

  // Resize canvases crisply on container resize
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(320, Math.floor(rect.width));
      const specCanvas = spectrumCanvasRef.current;
      const wfCanvas = waterfallCanvasRef.current;
      if (specCanvas && specCanvas.width !== width) {
        specCanvas.width = width;
        specCanvas.height = 190;
        specGradRef.current = null;
      }
      if (wfCanvas && wfCanvas.width !== width) {
        wfCanvas.width = width;
        wfCanvas.height = 220;
        const wfCtx = wfCanvas.getContext('2d', { alpha: false });
        if (wfCtx) {
          wfCtx.fillStyle = '#07090E';
          wfCtx.fillRect(0, 0, width, wfCanvas.height);
          wfImageRef.current = wfCtx.createImageData(width, 1);
        }
      }
    };

    resize();
    const obs = new ResizeObserver(resize);
    obs.observe(container);
    return () => obs.disconnect();
  }, []);

  // Direct rAF loop when spectrumLiveRef + spectrumSeqRef are provided (0 React renders per FFT)
  useEffect(() => {
    if (!spectrumLiveRef || !spectrumSeqRef) return;
    let rafId = 0;
    const tick = () => {
      if (!document.hidden) {
        const seq = spectrumSeqRef.current;
        const data = spectrumLiveRef.current;
        if (data && seq !== lastSeqRef.current) {
          lastSeqRef.current = seq;
          drawFrame(data, true);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [spectrumLiveRef, spectrumSeqRef, drawFrame]);

  const otherPeaksKey = rttyOverlay?.otherPeaks?.join(',') ?? '';

  // Immediate marker redraw when user tunes/changes filter without waiting for next FFT
  useEffect(() => {
    const data = spectrumLiveRef?.current ?? spectrumDb;
    if (data && data.length > 0) {
      drawFrame(data, !spectrumLiveRef);
    }
  }, [
    spectrumDb,
    spectrumLiveRef,
    centerFreqHz,
    effectiveMarkerFreqHz,
    sampleRateHz,
    bandwidthHz,
    rttyOverlay?.markHz,
    rttyOverlay?.spaceHz,
    rttyOverlay?.locked,
    otherPeaksKey,
    drawFrame,
  ]);

  const handleCanvasClick = useCallback(
    (clientX: number, target: HTMLCanvasElement) => {
      const rect = target.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const newFreq = Math.round(centerFreqHz - sampleRateHz / 2 + ratio * sampleRateHz);
      if (rttyOverlay && onSelectRttyAudioHz) {
        const audioHz = rttyOverlay.isLsb
          ? Math.round(rttyOverlay.audioBaseFreqHz - newFreq)
          : Math.round(newFreq - rttyOverlay.audioBaseFreqHz);
        if (audioHz >= 320 && audioHz <= 2820) {
          onSelectRttyAudioHz(audioHz);
          return;
        }
      }
      onTuneFreq(newFreq);
    },
    [centerFreqHz, sampleRateHz, onTuneFreq, rttyOverlay, onSelectRttyAudioHz]
  );

  useEffect(() => {
    const area = canvasAreaRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const { tuneFreqHz: cur, vfoStepHz: step, onTuneFreq: tune } = tuningRef.current;
      const next = Math.max(100_000, Math.min(1_766_000_000, cur + dir * step));
      tune(next);
    };
    area.addEventListener('wheel', onWheel, { passive: false });
    return () => area.removeEventListener('wheel', onWheel);
  }, []);

  const handleMouseMove = useCallback(
    (clientX: number, target: HTMLCanvasElement) => {
      const rect = target.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const freqHz = centerFreqHz - sampleRateHz / 2 + ratio * sampleRateHz;
      let db: number | null = null;
      const activeSpec = spectrumLiveRef?.current ?? spectrumDb;
      if (activeSpec && activeSpec.length > 0) {
        const bin = Math.min(activeSpec.length - 1, Math.floor(ratio * activeSpec.length));
        db = Number(activeSpec[bin].toFixed(1));
      }
      setHoverInfo({ freqHz, db, xPct: ratio * 100 });
    },
    [centerFreqHz, sampleRateHz, spectrumDb, spectrumLiveRef]
  );

  return (
    <div
      ref={containerRef}
      className="border border-slate-800/90 rounded-lg bg-[#07090E] overflow-hidden flex flex-col"
    >
      <div className="px-3 py-2 border-b border-slate-800/80 bg-[#0B0E17] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-xs text-slate-400 font-mono tabular-nums">
          <span>
            Bande visible :{' '}
            <strong className="text-slate-200">
              {sampleRateHz >= 1_000_000
                ? `${(sampleRateHz / 1_000_000).toFixed(2)} MHz`
                : sampleRateHz < 20_000
                ? `${(sampleRateHz / 1_000).toFixed(1)} kHz`
                : `${Math.round(sampleRateHz / 1000)} kHz`}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>Cliquez ou molette souris pour syntoniser</span>
          {onCenterFreq && (
            <button
              type="button"
              onClick={onCenterFreq}
              title="Centrer la fréquence d'écoute sur la chute d'eau"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-sans font-medium transition-colors ${
                Math.abs(effectiveMarkerFreqHz - centerFreqHz) > Math.max(50, sampleRateHz * 0.005)
                  ? 'bg-cyan-500/20 border-cyan-500/60 text-cyan-200 hover:bg-cyan-500/30'
                  : 'bg-[#07090E] border-slate-700/80 text-slate-400 hover:text-slate-200 hover:border-slate-500'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              Centrer
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          {canChangeSampleRate && onChangeSampleRate && (
            <label className="flex items-center gap-1.5 text-xs text-slate-400">
              <span>Débit</span>
              <select
                value={sampleRateHz}
                onChange={(e) => onChangeSampleRate(Number(e.target.value))}
                className="bg-[#07090E] border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                <option value={256000}>256 kSPS</option>
                <option value={1024000}>1.02 MSPS</option>
                <option value={2048000}>2.05 MSPS</option>
              </select>
            </label>
          )}

          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            <span>Palette</span>
            <select
              value={colormap}
              onChange={(e) => onChangeColormap(e.target.value as ColormapId)}
              className="bg-[#07090E] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="cyan">Cyan Lab</option>
              <option value="viridis">Viridis</option>
              <option value="thermal">Thermique</option>
              <option value="classic">SDR Classique</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            <span>FFT</span>
            <select
              value={fftSize}
              onChange={(e) => onChangeFftSize(Number(e.target.value))}
              className="bg-[#07090E] border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value={1024}>1024</option>
              <option value={2048}>2048</option>
              <option value={4096}>4096</option>
            </select>
          </label>
        </div>
      </div>

      <div ref={canvasAreaRef} className="relative select-none">
        <canvas
          ref={spectrumCanvasRef}
          onClick={(e) => handleCanvasClick(e.clientX, e.currentTarget)}
          onMouseMove={(e) => handleMouseMove(e.clientX, e.currentTarget)}
          onMouseLeave={() => setHoverInfo(null)}
          className="block w-full h-[190px] cursor-crosshair"
        />

        <div className="border-t border-slate-800/90 relative">
          <canvas
            ref={waterfallCanvasRef}
            onClick={(e) => handleCanvasClick(e.clientX, e.currentTarget)}
            onMouseMove={(e) => handleMouseMove(e.clientX, e.currentTarget)}
            onMouseLeave={() => setHoverInfo(null)}
            className="block w-full h-[220px] cursor-crosshair"
          />

          {/* Aurora-style RTTY floating markers, callsign badge, and live text preview */}
          {rttyOverlay && (() => {
            const wfStart = centerFreqHz - sampleRateHz / 2;
            const toPct = (afHz: number) => {
              const rf = rttyOverlay.isLsb
                ? rttyOverlay.audioBaseFreqHz - afHz
                : rttyOverlay.audioBaseFreqHz + afHz;
              return ((rf - wfStart) / sampleRateHz) * 100;
            };
            const cPct = toPct(rttyOverlay.centerHz);
            const mPct = toPct(rttyOverlay.markHz);
            const sPct = toPct(rttyOverlay.spaceHz);
            const clampedLabelPct = Math.max(12, Math.min(88, cPct));
            const hasActiveSpot = cPct >= -2 && cPct <= 102;
            const shortSnippet = (rttyOverlay.snippet ?? '').trim();

            return (
              <div className="pointer-events-none absolute inset-0 overflow-hidden">
                {/* Mark / Space guide hairlines */}
                {mPct >= 0 && mPct <= 100 && (
                  <div
                    className="absolute top-0 bottom-0 w-px bg-emerald-400/55"
                    style={{ left: `${mPct}%` }}
                  />
                )}
                {sPct >= 0 && sPct <= 100 && (
                  <div
                    className="absolute top-0 bottom-0 w-px bg-cyan-400/55"
                    style={{ left: `${sPct}%` }}
                  />
                )}

                {/* Clickable markers for other detected RTTY twin peaks */}
                {rttyOverlay.otherPeaks?.map((pHz) => {
                  const pPct = toPct(pHz);
                  if (pPct < 3 || pPct > 97) return null;
                  return (
                    <button
                      key={pHz}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectRttyAudioHz?.(pHz);
                      }}
                      title={`Cliquer pour écouter le pic FSK à ${pHz} Hz`}
                      className="pointer-events-auto absolute top-2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-amber-950/90 hover:bg-amber-800/90 border border-amber-400/70 text-[9px] font-mono text-amber-200 shadow-md transition-colors whitespace-nowrap"
                      style={{ left: `${pPct}%` }}
                    >
                      FSK {pHz} Hz
                    </button>
                  );
                })}

                {/* Active channel callsign badge + live scrolling snippet (Aurora style) */}
                {hasActiveSpot && (
                  <div
                    className="absolute top-9 -translate-x-1/2 flex flex-col items-center gap-1 max-w-[260px]"
                    style={{ left: `${clampedLabelPct}%` }}
                  >
                    <div
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-mono font-semibold shadow-lg whitespace-nowrap ${
                        rttyOverlay.callsign
                          ? 'bg-emerald-950/95 border-emerald-400/80 text-emerald-200'
                          : rttyOverlay.locked
                          ? 'bg-cyan-950/95 border-cyan-400/70 text-cyan-200'
                          : 'bg-[#07090E]/95 border-slate-600/80 text-slate-300'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          rttyOverlay.locked ? 'bg-emerald-400' : 'bg-slate-500'
                        }`}
                      />
                      <span>{rttyOverlay.callsign ?? `RTTY ${rttyOverlay.baudRate} bd`}</span>
                      <span className="text-[9px] opacity-75 tabular-nums">
                        {rttyOverlay.centerHz} Hz
                        {rttyOverlay.framingPct > 0 ? ` · ${rttyOverlay.framingPct}%` : ''}
                      </span>
                    </div>
                    {shortSnippet && (
                      <div className="px-2 py-0.5 rounded bg-[#07090E]/95 border border-slate-700/80 text-[10px] font-mono text-emerald-300/95 shadow-lg whitespace-nowrap overflow-hidden text-ellipsis max-w-[250px]">
                        {shortSnippet}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {hoverInfo && (
          <div className="pointer-events-none absolute top-2 right-2 px-2.5 py-1 rounded bg-[#0B0E17]/90 border border-slate-700/80 text-xs font-mono tabular-nums text-slate-200">
            {sampleRateHz <= 25_000 && hoverInfo.freqHz >= 1_000_000
              ? `${formatFrequency(hoverInfo.freqHz).mhzGrouped} MHz (${Math.round(Math.abs(hoverInfo.freqHz - tuneFreqHz))} Hz BF)`
              : formatFrequency(hoverInfo.freqHz).short}
            {hoverInfo.db !== null ? ` · ${hoverInfo.db} dBFS` : ''}
          </div>
        )}
      </div>
    </div>
  );
}
