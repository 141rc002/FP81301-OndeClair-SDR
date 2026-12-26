import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Compass, ExternalLink, GripHorizontal, Minimize2, Radio, RefreshCw, Satellite, X } from 'lucide-react';
import { DemodMode, STATION_QTH } from '../types/sdr';
import {
  computeLiveLookAngle,
  fetchLiveCelesTrakTles,
  isTleCacheFresh,
  loadCachedSatellites,
  predictUpcomingPasses,
  TrackedSatelliteDef,
} from '../dsp/satelliteOrbit';

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  window?: Window | null;
}

function copyDocumentStyles(sourceDoc: Document, targetDoc: Document): void {
  targetDoc.documentElement.className = sourceDoc.documentElement.className;
  targetDoc.body.style.margin = '0';
  targetDoc.body.style.backgroundColor = '#07090E';
  targetDoc.body.style.color = '#f1f5f9';
  targetDoc.body.style.overflow = 'hidden';

  const baseEl = targetDoc.createElement('base');
  baseEl.href = sourceDoc.location.href;
  targetDoc.head.appendChild(baseEl);

  for (const sheet of Array.from(sourceDoc.styleSheets)) {
    try {
      const cssRules = sheet.cssRules;
      if (cssRules && cssRules.length > 0) {
        const style = targetDoc.createElement('style');
        let cssText = '';
        for (let i = 0; i < cssRules.length; i++) {
          cssText += cssRules[i].cssText + '\n';
        }
        style.textContent = cssText;
        targetDoc.head.appendChild(style);
        continue;
      }
    } catch {
      // Cross-origin stylesheet fallback below
    }
    if (sheet.href) {
      const link = targetDoc.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      targetDoc.head.appendChild(link);
    }
  }
}

interface SatellitePassModalProps {
  open: boolean;
  onClose: () => void;
  currentMode: DemodMode;
  onTuneSatellite: (freqHz: number, mode: DemodMode, bandwidthHz: number) => void;
}

function polarToSvg(azDeg: number, elDeg: number, center: number, radius: number): { x: number; y: number } {
  // North (0 deg) is up (-y), East (90 deg) is right (+x); el=90 is center, el=0 is outer ring
  const r = Math.max(0, Math.min(1, (90 - Math.max(0, elDeg)) / 90)) * radius;
  const rad = ((azDeg - 90) * Math.PI) / 180;
  return {
    x: center + r * Math.cos(rad),
    y: center + r * Math.sin(rad),
  };
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatShortTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${s.toString().padStart(2, '0')}s`;
}

function formatCountdown(targetMs: number, nowMs: number): string {
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return 'Maintenant';
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  if (h > 0) return `dans ${h}h${m.toString().padStart(2, '0')}`;
  if (m > 0) return `dans ${m} min`;
  return `dans ${diffSec}s`;
}

export function SatellitePassModal({
  open,
  onClose,
  currentMode,
  onTuneSatellite,
}: SatellitePassModalProps) {
  const initialCache = useMemo(() => loadCachedSatellites(), []);
  const [satDefs, setSatDefs] = useState<TrackedSatelliteDef[]>(initialCache.sats);
  const [tleSource, setTleSource] = useState<string>(initialCache.source);
  const [tleUpdatedAt, setTleUpdatedAt] = useState<number | null>(initialCache.updatedAt);
  const [refreshing, setRefreshing] = useState(false);
  const [tleError, setTleError] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [filterGroup, setFilterGroup] = useState<'ALL' | 'LRPT' | 'OTHER'>('ALL');
  const [minElDeg, setMinElDeg] = useState<number>(10);
  const [selectedPassId, setSelectedPassId] = useState<string | null>(null);
  const [previewProgress, setPreviewProgress] = useState<number | null>(null);
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [detachNotice, setDetachNotice] = useState<string | null>(null);
  const reattachingRef = useRef(false);
  const pipWindowRef = useRef<Window | null>(null);

  // Floating window position (draggable)
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 40, y: 76 };
    return {
      x: Math.max(16, Math.round(window.innerWidth - Math.min(820, window.innerWidth - 32) - 24)),
      y: 72,
    };
  });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const handleRefreshTles = async () => {
    setRefreshing(true);
    setTleError(null);
    try {
      const res = await fetchLiveCelesTrakTles();
      setSatDefs(res.sats);
      setTleUpdatedAt(res.updatedAt);
      setTleSource(res.source);
    } catch (err) {
      setTleError(err instanceof Error ? err.message : 'Erreur CelesTrak');
    } finally {
      setRefreshing(false);
    }
  };

  // Auto-sync live TLEs from CelesTrak once when opened if cache is missing/stale
  useEffect(() => {
    if (!open) return;
    if (!isTleCacheFresh(tleUpdatedAt)) {
      void handleRefreshTles();
    }
  }, [open]);

  // Default filter hint matching active satellite mode
  useEffect(() => {
    if (!open) return;
    if (currentMode === 'LRPT') setFilterGroup('ALL');
  }, [open, currentMode]);

  // 1 Hz live clock for tracking dot & countdowns while window is open
  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Drag listeners
  useEffect(() => {
    if (!open) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const maxX = Math.max(0, window.innerWidth - 280);
      const maxY = Math.max(0, window.innerHeight - 120);
      setPos({
        x: Math.max(8, Math.min(maxX, d.origX + (e.clientX - d.startX))),
        y: Math.max(8, Math.min(maxY, d.origY + (e.clientY - d.startY))),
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

  // Close detached OS window when modal closes or unmounts
  useEffect(() => {
    if (!open && pipWindowRef.current) {
      reattachingRef.current = true;
      pipWindowRef.current.close();
      pipWindowRef.current = null;
      setPipWindow(null);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (pipWindowRef.current) {
        reattachingRef.current = true;
        pipWindowRef.current.close();
        pipWindowRef.current = null;
      }
    };
  }, []);

  const handleDetachToSecondScreen = async () => {
    setDetachNotice(null);
    const docPip = (
      window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi }
    ).documentPictureInPicture;

    if (!docPip || typeof docPip.requestWindow !== 'function') {
      setDetachNotice(
        'Le détachement hors-écran nécessite Google Chrome ou Microsoft Edge (version 116+) en fenêtre autonome.'
      );
      return;
    }

    try {
      const win = await docPip.requestWindow({ width: 860, height: 575 });
      win.document.title = `Suivi & Passages Satellites · ${STATION_QTH.callsign}`;
      copyDocumentStyles(document, win.document);

      reattachingRef.current = false;
      pipWindowRef.current = win;
      setPipWindow(win);

      win.addEventListener('pagehide', () => {
        const wasReattach = reattachingRef.current;
        reattachingRef.current = false;
        pipWindowRef.current = null;
        setPipWindow(null);
        if (!wasReattach) {
          onClose();
        }
      });
    } catch {
      setDetachNotice(
        window.self !== window.top
          ? 'Impossible de sortir une fenêtre depuis un aperçu intégré : ouvrez l’application dans un onglet ou une fenêtre Chrome/Edge dédiée pour la glisser sur le 2ᵉ écran.'
          : 'Autorisation refusée pour la fenêtre détachée dans ce navigateur.'
      );
    }
  };

  const handleReattachWindow = () => {
    if (pipWindowRef.current) {
      reattachingRef.current = true;
      pipWindowRef.current.close();
      pipWindowRef.current = null;
      setPipWindow(null);
    }
  };

  // Compute 24h passes (recompute when satDefs or minElDeg changes, or every 60s bucket)
  const calcEpochMinute = Math.floor(nowMs / 60_000);
  const allPasses = useMemo(
    () => predictUpcomingPasses(satDefs, calcEpochMinute * 60_000, 24, minElDeg),
    [satDefs, minElDeg, calcEpochMinute]
  );

  const passes = useMemo(() => {
    return allPasses.filter((p) => {
      if (filterGroup === 'LRPT') return !p.inactive && p.mode === 'LRPT';
      if (filterGroup === 'OTHER') return !p.inactive && (p.mode === 'HRPT' || p.mode === 'SSTV');
      return !p.inactive;
    });
  }, [allPasses, filterGroup]);

  const activeOrFirstPass = useMemo(() => {
    if (passes.length === 0) return null;
    if (selectedPassId) {
      const found = passes.find((p) => p.id === selectedPassId);
      if (found) return found;
    }
    const live = passes.find((p) => nowMs >= p.aosMs && nowMs <= p.losMs);
    return live ?? passes[0];
  }, [passes, selectedPassId, nowMs]);

  const selectedSat = useMemo(
    () => (activeOrFirstPass ? satDefs.find((s) => s.noradId === activeOrFirstPass.noradId) ?? null : null),
    [satDefs, activeOrFirstPass]
  );

  const isSelectedPassLive = Boolean(
    activeOrFirstPass && nowMs >= activeOrFirstPass.aosMs && nowMs <= activeOrFirstPass.losMs
  );

  const trackerLook = useMemo(() => {
    if (!activeOrFirstPass || !selectedSat) return null;
    const evalTimeMs =
      previewProgress !== null
        ? Math.round(
            activeOrFirstPass.aosMs +
              (activeOrFirstPass.losMs - activeOrFirstPass.aosMs) * previewProgress
          )
        : isSelectedPassLive
        ? nowMs
        : activeOrFirstPass.aosMs;
    return {
      look: computeLiveLookAngle(selectedSat, evalTimeMs),
      evalTimeMs,
      isSimulatedPreview: previewProgress !== null,
    };
  }, [activeOrFirstPass, selectedSat, isSelectedPassLive, nowMs, previewProgress]);

  if (!open) return null;

  const svgSize = 256;
  const center = svgSize / 2;
  const radius = 104;

  const pathD = activeOrFirstPass
    ? activeOrFirstPass.points
        .map((pt, idx) => {
          const { x, y } = polarToSvg(pt.azDeg, pt.elDeg, center, radius);
          return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(' ')
    : '';

  const aosSvg = activeOrFirstPass
    ? polarToSvg(activeOrFirstPass.aosAzDeg, 0, center, radius)
    : null;
  const losSvg = activeOrFirstPass
    ? polarToSvg(activeOrFirstPass.losAzDeg, 0, center, radius)
    : null;
  const tcaSvg = activeOrFirstPass
    ? polarToSvg(activeOrFirstPass.tcaAzDeg, activeOrFirstPass.maxElDeg, center, radius)
    : null;
  const markerSvg =
    trackerLook?.look && activeOrFirstPass
      ? polarToSvg(trackerLook.look.azDeg, Math.max(0, trackerLook.look.elDeg), center, radius)
      : aosSvg;

  const isDetached = pipWindow !== null;

  const modalCard = (
    <div
      style={isDetached ? undefined : { left: `${pos.x}px`, top: `${pos.y}px` }}
      className={
        isDetached
          ? 'w-full h-screen flex flex-col bg-[#0B0E17] text-slate-100'
          : 'fixed z-50 w-[min(820px,calc(100vw-16px))] max-h-[calc(100vh-24px)] flex flex-col rounded-xl border border-cyan-500/45 bg-[#0B0E17]/95 backdrop-blur-md shadow-2xl shadow-black/80 text-slate-100'
      }
    >
      {/* Header (draggable inside main screen, or detach/reattach controls for 2nd monitor) */}
      <div
        onPointerDown={(e) => {
          if (isDetached || (e.target as HTMLElement).closest('button')) return;
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pos.x,
            origY: pos.y,
          };
        }}
        className={`px-3.5 py-2.5 border-b border-slate-800 bg-[#0F1523] flex items-center justify-between gap-3 select-none ${
          isDetached ? '' : 'rounded-t-xl cursor-grab active:cursor-grabbing'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {!isDetached && <GripHorizontal className="w-4 h-4 text-slate-500 shrink-0" />}
          <Compass className="w-4 h-4 text-cyan-400 shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-slate-100 truncate">
            Suivi &amp; Passages Satellites · {STATION_QTH.callsign} ({STATION_QTH.locator})
          </span>
          <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-slate-800/90 border border-slate-700 text-[10px] font-mono text-slate-300">
            {tleSource}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isDetached ? (
            <button
              type="button"
              onClick={handleReattachWindow}
              title="Revenir dans la fenêtre principale"
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/25"
            >
              <Minimize2 className="w-3 h-3" />
              Rattacher
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleDetachToSecondScreen()}
              title="Ouvrir dans une fenêtre libre à glisser sur votre 2ᵉ écran"
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/25"
            >
              <ExternalLink className="w-3 h-3" />
              2ᵉ écran
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRefreshTles()}
            disabled={refreshing}
            title="Télécharger les TLE CelesTrak à jour"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#07090E] border border-slate-700 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
            TLE
          </button>
          <button
            type="button"
            onClick={() => {
              handleReattachWindow();
              onClose();
            }}
            title="Fermer la fenêtre flottante"
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {detachNotice && (
        <div className="px-3.5 py-2 bg-cyan-500/10 border-b border-cyan-500/30 text-[11px] text-cyan-200 flex items-center justify-between gap-2">
          <span>{detachNotice}</span>
          <button
            type="button"
            onClick={() => setDetachNotice(null)}
            className="text-cyan-300 hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {tleError && (
        <div className="px-3.5 py-1.5 bg-amber-500/10 border-b border-amber-500/30 text-[11px] text-amber-200">
          Actualisation réseau impossible ({tleError}) — utilisation des TLE locaux.
        </div>
      )}

      {/* Main Content: Polar Target Left + Upcoming Passes Table Right */}
      <div className="p-3.5 grid grid-cols-1 md:grid-cols-12 gap-4 flex-1 overflow-y-auto min-h-0">
        {/* Polar Radar Target */}
        <div className="md:col-span-5 flex flex-col items-center bg-[#07090E] border border-slate-800 rounded-lg p-3 space-y-2.5">
          <div className="w-full flex items-center justify-between text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-cyan-300 truncate">
              <Satellite className="w-3.5 h-3.5 shrink-0" />
              <span>{activeOrFirstPass?.name ?? 'Aucun passage'}</span>
            </div>
            {isSelectedPassLive ? (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px] font-mono font-semibold text-emerald-300">
                PASSAGE EN COURS
              </span>
            ) : activeOrFirstPass ? (
              <span className="text-[11px] font-mono text-amber-300">
                {formatCountdown(activeOrFirstPass.aosMs, nowMs)}
              </span>
            ) : null}
          </div>

          <svg
            viewBox={`0 0 ${svgSize} ${svgSize}`}
            className="w-[240px] h-[240px] sm:w-[256px] sm:h-[256px] shrink-0"
          >
            {/* Background & elevation rings (0°, 30°, 60°) */}
            <circle cx={center} cy={center} r={radius} fill="#090D16" stroke="#1e293b" strokeWidth="1.5" />
            <circle cx={center} cy={center} r={(radius * 2) / 3} fill="none" stroke="#1e293b" strokeDasharray="3 3" strokeWidth="1" />
            <circle cx={center} cy={center} r={radius / 3} fill="none" stroke="#1e293b" strokeDasharray="3 3" strokeWidth="1" />

            {/* Crosshairs & 45° diagonals */}
            <line x1={center} y1={center - radius} x2={center} y2={center + radius} stroke="#1e293b" strokeWidth="1" />
            <line x1={center - radius} y1={center} x2={center + radius} y2={center} stroke="#1e293b" strokeWidth="1" />
            <line
              x1={center - radius * 0.707}
              y1={center - radius * 0.707}
              x2={center + radius * 0.707}
              y2={center + radius * 0.707}
              stroke="#0f172a"
              strokeWidth="1"
            />
            <line
              x1={center + radius * 0.707}
              y1={center - radius * 0.707}
              x2={center - radius * 0.707}
              y2={center + radius * 0.707}
              stroke="#0f172a"
              strokeWidth="1"
            />

            {/* Elevation ring labels */}
            <text x={center + 3} y={center - radius / 3 - 2} fill="#475569" fontSize="9" fontFamily="monospace">60°</text>
            <text x={center + 3} y={center - (radius * 2) / 3 - 2} fill="#475569" fontSize="9" fontFamily="monospace">30°</text>

            {/* Cardinal compass labels */}
            <text x={center} y={center - radius - 7} textAnchor="middle" fill="#22d3ee" fontSize="11" fontWeight="bold" fontFamily="monospace">N</text>
            <text x={center} y={center + radius + 15} textAnchor="middle" fill="#64748b" fontSize="11" fontWeight="bold" fontFamily="monospace">S</text>
            <text x={center + radius + 11} y={center + 4} textAnchor="middle" fill="#64748b" fontSize="11" fontWeight="bold" fontFamily="monospace">E</text>
            <text x={center - radius - 11} y={center + 4} textAnchor="middle" fill="#64748b" fontSize="11" fontWeight="bold" fontFamily="monospace">O</text>

            {/* Satellite Pass Trajectory */}
            {pathD && (
              <>
                <path
                  d={pathD}
                  fill="none"
                  stroke="#06b6d4"
                  strokeOpacity={0.3}
                  strokeWidth="5"
                  strokeLinecap="round"
                />
                <path
                  d={pathD}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            )}

            {/* AOS / TCA / LOS Markers */}
            {aosSvg && (
              <g>
                <circle cx={aosSvg.x} cy={aosSvg.y} r="3.5" fill="#10b981" />
                <text
                  x={aosSvg.x + (aosSvg.x >= center ? 6 : -24)}
                  y={aosSvg.y + (aosSvg.y >= center ? 10 : -4)}
                  fill="#10b981"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  AOS
                </text>
              </g>
            )}
            {losSvg && (
              <g>
                <circle cx={losSvg.x} cy={losSvg.y} r="3.5" fill="#f59e0b" />
                <text
                  x={losSvg.x + (losSvg.x >= center ? 6 : -24)}
                  y={losSvg.y + (losSvg.y >= center ? 10 : -4)}
                  fill="#f59e0b"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  LOS
                </text>
              </g>
            )}
            {tcaSvg && activeOrFirstPass && (
              <circle cx={tcaSvg.x} cy={tcaSvg.y} r="2.5" fill="#e2e8f0" opacity={0.85} />
            )}

            {/* Tracking Marker (small red dot on path) */}
            {markerSvg && (
              <g>
                <circle
                  cx={markerSvg.x}
                  cy={markerSvg.y}
                  r="9"
                  fill="#ef4444"
                  fillOpacity={0.28}
                >
                  {isSelectedPassLive && (
                    <animate
                      attributeName="r"
                      values="6;11;6"
                      dur="1.6s"
                      repeatCount="indefinite"
                    />
                  )}
                </circle>
                <circle
                  cx={markerSvg.x}
                  cy={markerSvg.y}
                  r="4.5"
                  fill="#ef4444"
                  stroke="#ffffff"
                  strokeWidth="1.5"
                />
              </g>
            )}
          </svg>

          {/* Scrub slider to inspect red tracking dot along trajectory */}
          {activeOrFirstPass && (
            <div className="w-full space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                <span>AOS {formatShortTime(activeOrFirstPass.aosMs)}</span>
                <span className="text-red-400 font-semibold">
                  {previewProgress !== null
                    ? `Aperçu ${formatClock(trackerLook?.evalTimeMs ?? activeOrFirstPass.aosMs)}`
                    : isSelectedPassLive
                    ? `Suivi direct ${formatClock(nowMs)}`
                    : `Début AOS (${formatShortTime(activeOrFirstPass.aosMs)})`}
                </span>
                <span>LOS {formatShortTime(activeOrFirstPass.losMs)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={
                  previewProgress !== null
                    ? Math.round(previewProgress * 100)
                    : isSelectedPassLive
                    ? Math.round(
                        ((nowMs - activeOrFirstPass.aosMs) /
                          Math.max(1, activeOrFirstPass.losMs - activeOrFirstPass.aosMs)) *
                          100
                      )
                    : 0
                }
                onChange={(e) => setPreviewProgress(Number(e.target.value) / 100)}
                title="Glisser pour simuler la position du point rouge sur le tracé"
                className="w-full accent-red-500 h-1.5 cursor-pointer"
              />
              {previewProgress !== null && (
                <button
                  type="button"
                  onClick={() => setPreviewProgress(null)}
                  className="w-full text-[10px] text-cyan-400 hover:text-cyan-300 underline"
                >
                  Revenir au suivi temps réel
                </button>
              )}
            </div>
          )}

          {/* Live Az/El/Doppler & Tune Action */}
          {activeOrFirstPass && trackerLook?.look && (
            <div className="w-full pt-1.5 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[11px] font-mono">
              <div className="text-slate-300 space-y-0.5 tabular-nums">
                <div>
                  Az <strong className="text-cyan-300">{trackerLook.look.azDeg.toFixed(0)}°</strong> · Él{' '}
                  <strong className="text-emerald-300">{Math.max(0, trackerLook.look.elDeg).toFixed(1)}°</strong>
                </div>
                <div className="text-[10px] text-slate-400">
                  Dist {trackerLook.look.rangeKm} km · Doppler{' '}
                  {trackerLook.look.dopplerHz >= 0
                    ? `+${trackerLook.look.dopplerHz}`
                    : trackerLook.look.dopplerHz}{' '}
                  Hz
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  onTuneSatellite(
                    activeOrFirstPass.downlinkFreqHz,
                    activeOrFirstPass.mode,
                    activeOrFirstPass.bandwidthHz
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25 font-sans text-xs font-medium shrink-0"
              >
                <Radio className="w-3.5 h-3.5" />
                Syntoniser
              </button>
            </div>
          )}
        </div>

        {/* Upcoming Passes List */}
        <div className="md:col-span-7 flex flex-col min-h-0 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
              {(
                [
                  { id: 'ALL', label: 'Actifs (24h)' },
                  { id: 'LRPT', label: 'Meteor LRPT' },
                  { id: 'OTHER', label: 'HRPT / ISS' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilterGroup(tab.id);
                    setPreviewProgress(null);
                  }}
                  className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    filterGroup === tab.id
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/35'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 text-[11px] font-mono">
              <span className="text-slate-400 font-sans">Élév. min :</span>
              {[10, 25, 40].map((el) => (
                <button
                  key={el}
                  type="button"
                  onClick={() => setMinElDeg(el)}
                  className={`px-1.5 py-0.5 rounded border ${
                    minElDeg === el
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-[#07090E] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {el}°
                </button>
              ))}
            </div>
          </div>

          <div
            className={`flex-1 min-h-0 overflow-y-auto rounded-lg border border-slate-800 bg-[#07090E] ${
              isDetached ? '' : 'max-h-[340px]'
            }`}
          >
            {passes.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Aucun passage ≥ {minElDeg}° dans les prochaines 24 heures pour ce filtre.
              </div>
            ) : (
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="sticky top-0 bg-[#0D1320] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2 px-2.5 font-medium">Satellite</th>
                    <th className="py-2 px-2 font-medium">AOS → LOS</th>
                    <th className="py-2 px-2 font-medium">Max</th>
                    <th className="py-2 px-2 font-medium">Durée</th>
                    <th className="py-2 px-2.5 font-medium">Trajet</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {passes.map((p) => {
                    const isSelected = activeOrFirstPass?.id === p.id;
                    const isLive = nowMs >= p.aosMs && nowMs <= p.losMs;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => {
                          setSelectedPassId(p.id);
                          setPreviewProgress(null);
                        }}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-cyan-500/15 text-slate-100'
                            : 'hover:bg-slate-800/40 text-slate-300'
                        }`}
                      >
                        <td className="py-2 px-2.5">
                          <div className="flex items-center gap-1.5">
                            {isLive && (
                              <span
                                className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0"
                                title="Passage en cours"
                              />
                            )}
                            <span className={`font-semibold ${p.inactive ? 'text-slate-400' : 'text-cyan-300'}`}>
                              {p.name}
                            </span>
                            {p.inactive && (
                              <span className="px-1 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[9px] text-amber-300">
                                HS
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {p.retiredNote ?? p.signalLabel}
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <div>
                            {formatShortTime(p.aosMs)} → {formatShortTime(p.losMs)}
                          </div>
                          <div
                            className={`text-[10px] ${
                              isLive ? 'text-emerald-400 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            {isLive ? 'En cours' : formatCountdown(p.aosMs, nowMs)}
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <span
                            className={`font-semibold ${
                              p.maxElDeg >= 50
                                ? 'text-emerald-400'
                                : p.maxElDeg >= 25
                                ? 'text-cyan-300'
                                : 'text-slate-400'
                            }`}
                          >
                            {p.maxElDeg.toFixed(0)}°
                          </span>
                        </td>
                        <td className="py-2 px-2 text-slate-400">
                          {formatDuration(p.losMs - p.aosMs)}
                        </td>
                        <td className="py-2 px-2.5 text-slate-400">{p.direction}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (pipWindow) {
    return createPortal(modalCard, pipWindow.document.body);
  }

  return modalCard;
}
