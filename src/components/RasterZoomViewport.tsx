import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Maximize2,
  Minimize2,
  MoveVertical,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';

export type RasterZoomSetting = 'fit' | number;

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

interface RasterZoomViewportProps {
  title?: string;
  nativeWidth: number;
  nativeHeight: number;
  lineCount: number;
  defaultHeightClass?: string;
  expandedHeightClass?: string;
  emptyState: ReactNode;
  extraControls?: ReactNode;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  className?: string;
}

export function RasterZoomViewport({
  title,
  nativeWidth,
  nativeHeight,
  lineCount,
  defaultHeightClass = 'h-[400px]',
  expandedHeightClass = 'h-[74vh]',
  emptyState,
  extraControls,
  canvasRef,
  className = '',
}: RasterZoomViewportProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const programmaticScrollRef = useRef(false);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const [zoom, setZoom] = useState<RasterZoomSetting>('fit');
  const [autoFollow, setAutoFollow] = useState(true);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const getEffectiveZoom = useCallback((): number => {
    if (typeof zoom === 'number') return zoom;
    const el = scrollRef.current;
    if (!el || nativeWidth <= 0) return 1;
    return Math.max(0.25, el.clientWidth / nativeWidth);
  }, [zoom, nativeWidth]);

  const stepZoom = (direction: 1 | -1) => {
    const cur = getEffectiveZoom();
    if (direction > 0) {
      const next = ZOOM_STEPS.find((z) => z > cur + 0.04) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      setZoom(next);
    } else {
      const reversed = [...ZOOM_STEPS].reverse();
      const prev = reversed.find((z) => z < cur - 0.04) ?? ZOOM_STEPS[0];
      setZoom(prev);
    }
  };

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  // Keep view pinned to newly arriving lines while autoFollow is active
  useLayoutEffect(() => {
    if (!autoFollow || lineCount === 0) return;
    scrollToBottom();
  }, [lineCount, zoom, isExpanded, isFullscreen, autoFollow, scrollToBottom]);

  // Escape key closes fullscreen overlay cleanly
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const handleScroll = () => {
    if (programmaticScrollRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom > 36) {
      if (autoFollow) setAutoFollow(false);
    } else if (!autoFollow && el.scrollHeight > el.clientHeight + 8) {
      setAutoFollow(true);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1 : -1);
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || lineCount === 0) return;
    const el = scrollRef.current;
    if (!el) return;
    const canPan =
      el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2;
    if (!canPan) return;

    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag.active) return;
    const el = scrollRef.current;
    if (!el) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    el.scrollLeft = drag.scrollLeft - dx;
    el.scrollTop = drag.scrollTop - dy;
  };

  const stopDragging = () => {
    if (dragStateRef.current.active) {
      dragStateRef.current.active = false;
      setIsDragging(false);
    }
  };

  const handleResumeAutoFollow = () => {
    setAutoFollow(true);
    scrollToBottom();
  };

  const zoomLabel = zoom === 'fit' ? 'Ajuster' : `${Math.round(zoom * 100)}%`;

  const containerStyleClass = isFullscreen
    ? 'fixed inset-0 z-50 bg-[#07090E]/95 backdrop-blur-sm p-4 flex flex-col gap-3'
    : `rounded-lg border border-slate-800 bg-[#07090E] flex flex-col overflow-hidden ${className}`;

  const viewportHeightClass = isFullscreen
    ? 'flex-1 min-h-0'
    : `${isExpanded ? expandedHeightClass : defaultHeightClass} min-h-[200px] max-h-[90vh] resize-y`;

  return (
    <div className={containerStyleClass}>
      {/* Compact Zoom, Auto-Follow & Expand Bar */}
      <div className="px-3 py-1.5 border-b border-slate-800/90 bg-[#0B0E17] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-slate-400 font-mono">
          {title && <span className="font-sans font-medium text-slate-300">{title}</span>}
          {extraControls}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Zoom controls */}
          <div className="inline-flex items-center rounded border border-slate-700 bg-[#07090E]">
            <button
              type="button"
              onClick={() => stepZoom(-1)}
              title="Zoom arrière (Ctrl + molette)"
              className="px-1.5 py-1 text-slate-300 hover:text-cyan-300 hover:bg-slate-800/70 transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <select
              aria-label="Niveau de zoom"
              value={zoom === 'fit' ? 'fit' : String(zoom)}
              onChange={(e) => {
                const v = e.target.value;
                setZoom(v === 'fit' ? 'fit' : Number(v));
              }}
              className="bg-transparent px-1.5 py-1 font-mono text-[11px] text-cyan-300 focus:outline-none cursor-pointer"
              title={`Zoom actuel : ${zoomLabel} (Ctrl + molette pour ajuster)`}
            >
              <option value="fit" className="bg-[#0B0E17] text-slate-200">
                Ajuster
              </option>
              {ZOOM_STEPS.map((z) => (
                <option key={z} value={String(z)} className="bg-[#0B0E17] text-slate-200">
                  {Math.round(z * 100)}%
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => stepZoom(1)}
              title="Zoom avant (Ctrl + molette)"
              className="px-1.5 py-1 text-slate-300 hover:text-cyan-300 hover:bg-slate-800/70 transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          {zoom !== 'fit' && (
            <button
              type="button"
              onClick={() => setZoom('fit')}
              title="Réajuster à la largeur de la fenêtre"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#07090E] text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 text-[11px]"
            >
              <RotateCcw className="w-3 h-3" />
              Ajuster
            </button>
          )}

          {/* Auto-follow live lines toggle */}
          <button
            type="button"
            onClick={() => {
              if (autoFollow) {
                setAutoFollow(false);
              } else {
                handleResumeAutoFollow();
              }
            }}
            title="Défilement automatique vers les nouvelles lignes reçues"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
              autoFollow
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
            }`}
          >
            <ArrowDownToLine className="w-3 h-3" />
            {autoFollow ? 'Suivi auto' : 'Aller en bas'}
          </button>

          {/* Height expand toggle (when inline) */}
          {!isFullscreen && (
            <button
              type="button"
              onClick={() => setIsExpanded((v) => !v)}
              title={isExpanded ? 'Hauteur standard' : 'Agrandir la fenêtre de décodage'}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
                isExpanded
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-[#07090E] border-slate-700 text-slate-300 hover:border-cyan-500/50'
              }`}
            >
              <MoveVertical className="w-3 h-3" />
              {isExpanded ? 'Réduire' : 'Agrandir'}
            </button>
          )}

          {/* Fullscreen toggle */}
          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Quitter le plein écran (Échap)' : 'Afficher en plein écran'}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors ${
              isFullscreen
                ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-semibold'
                : 'bg-[#07090E] border-slate-700 text-slate-300 hover:border-cyan-500/50'
            }`}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3 h-3" />
                Fermer
              </>
            ) : (
              <>
                <Maximize2 className="w-3 h-3" />
                Plein écran
              </>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable + Zoomable Canvas Viewport */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={stopDragging}
          onMouseLeave={stopDragging}
          className={`overflow-auto bg-[#07090E] ${viewportHeightClass} ${
            lineCount > 0 ? (isDragging ? 'cursor-grabbing select-none' : 'cursor-grab') : ''
          }`}
        >
          {lineCount === 0 ? (
            <div className="h-full min-h-[180px] flex items-center justify-center">
              {emptyState}
            </div>
          ) : (
            <div
              className={
                zoom === 'fit'
                  ? 'w-full overflow-hidden'
                  : 'inline-block min-w-full overflow-hidden'
              }
              style={
                zoom === 'fit'
                  ? { aspectRatio: `${nativeWidth} / ${Math.max(1, nativeHeight)}` }
                  : {
                      width: `${Math.max(1, Math.round(nativeWidth * zoom))}px`,
                      height: `${Math.max(1, Math.round(nativeHeight * zoom))}px`,
                    }
              }
            >
              <canvas
                ref={canvasRef}
                className="block"
                style={
                  zoom === 'fit'
                    ? { width: '100%', height: 'auto', imageRendering: 'auto' }
                    : {
                        width: `${Math.max(1, Math.round(nativeWidth * zoom))}px`,
                        height: 'auto',
                        imageRendering: zoom >= 2 ? 'pixelated' : 'auto',
                      }
                }
              />
            </div>
          )}
        </div>

        {/* Floating quick-jump button if user paused auto-follow */}
        {!autoFollow && lineCount > 0 && (
          <button
            type="button"
            onClick={handleResumeAutoFollow}
            className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500 text-slate-950 font-semibold text-[11px] shadow-lg hover:bg-cyan-400 transition-colors"
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
            Suivre le direct
          </button>
        )}
      </div>
    </div>
  );
}
