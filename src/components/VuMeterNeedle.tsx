import React, { useEffect, useRef } from 'react';

export interface VuLiveSample {
  vuDb: number;
  rawDb: number;
  peakLinear: number;
  seq: number;
}

interface VuMeterNeedleProps {
  vuLiveRef?: React.MutableRefObject<VuLiveSample>;
  signalDb: number;
  squelchOpen: boolean;
  soundcardActive: boolean;
}

const CX = 105;
const CY = 84;
const RADIUS = 65;
const MIN_ANGLE = -46;
const MAX_ANGLE = 46;
const ZERO_VU_RATIO = 1 / Math.pow(10, 3 / 20); // ~0.7079 -> +19.1 deg

const VU_TICKS: { db: number; label: string; major: boolean }[] = [
  { db: -20, label: '-20', major: true },
  { db: -10, label: '-10', major: true },
  { db: -7, label: '-7', major: true },
  { db: -5, label: '-5', major: false },
  { db: -3, label: '-3', major: true },
  { db: 0, label: '0', major: true },
  { db: 1, label: '+1', major: false },
  { db: 2, label: '+2', major: false },
  { db: 3, label: '+3', major: true },
];

function polarPoint(degFromTop: number, r: number): { x: number; y: number } {
  const rad = ((degFromTop - 90) * Math.PI) / 180;
  return {
    x: CX + r * Math.cos(rad),
    y: CY + r * Math.sin(rad),
  };
}

function arcPath(startDeg: number, endDeg: number, r: number): string {
  const p0 = polarPoint(startDeg, r);
  const p1 = polarPoint(endDeg, r);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
}

function vuDbToNorm(vuDb: number): number {
  if (vuDb <= -42) return 0;
  const voltageRatio = Math.pow(10, Math.min(3.5, vuDb) / 20) * ZERO_VU_RATIO;
  return Math.max(0, Math.min(1, voltageRatio));
}

export function VuMeterNeedle({
  vuLiveRef,
  signalDb,
  squelchOpen,
  soundcardActive,
}: VuMeterNeedleProps) {
  const needleGroupRef = useRef<SVGGElement | null>(null);
  const peakTickRef = useRef<SVGLineElement | null>(null);
  const readoutRef = useRef<HTMLSpanElement | null>(null);
  const clipBadgeRef = useRef<HTMLSpanElement | null>(null);

  const propsRef = useRef({ signalDb, soundcardActive });
  propsRef.current = { signalDb, soundcardActive };

  useEffect(() => {
    let rafId = 0;
    let needleNorm = 0.08;
    let peakNorm = 0.08;
    let peakHoldFrames = 0;
    let clipHoldFrames = 0;
    let lastFrameMs = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.08, Math.max(0.004, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const { signalDb: curSignalDb, soundcardActive: isSc } = propsRef.current;
      const live = vuLiveRef?.current;

      let targetNorm: number;
      let displayText: string;
      let isClipping = false;

      if (isSc && live) {
        targetNorm = vuDbToNorm(live.vuDb);
        const clampedVu = Math.max(-40, Math.min(3.5, live.vuDb));
        const vuText = clampedVu <= -35 ? '<-30 VU' : `${clampedVu >= 0 ? '+' : ''}${clampedVu.toFixed(1)} VU`;
        displayText = `${vuText} · ${live.rawDb.toFixed(0)} dBFS`;
        isClipping = live.peakLinear >= 0.96 || live.vuDb > 3.1;
      } else {
        const refDb = live && live.seq > 0 ? live.rawDb : curSignalDb;
        targetNorm = Math.max(0, Math.min(1, (refDb + 90) / 80));
        displayText = `${curSignalDb.toFixed(1)} dBFS`;
      }

      // IEC 60268-17 mechanical VU meter damping (~250ms rise / ~320ms decay)
      const tau = targetNorm > needleNorm ? 0.14 : 0.24;
      const alpha = 1 - Math.exp(-dt / tau);
      needleNorm += (targetNorm - needleNorm) * alpha;

      if (needleNorm >= peakNorm) {
        peakNorm = needleNorm;
        peakHoldFrames = 45;
      } else if (peakHoldFrames > 0) {
        peakHoldFrames--;
      } else {
        peakNorm = Math.max(needleNorm, peakNorm - dt * 0.45);
      }

      if (isClipping) {
        clipHoldFrames = 30;
      } else if (clipHoldFrames > 0) {
        clipHoldFrames--;
      }

      const angle = MIN_ANGLE + needleNorm * (MAX_ANGLE - MIN_ANGLE);
      const peakAngle = MIN_ANGLE + peakNorm * (MAX_ANGLE - MIN_ANGLE);

      if (needleGroupRef.current) {
        needleGroupRef.current.setAttribute('transform', `rotate(${angle.toFixed(2)} ${CX} ${CY})`);
      }

      if (peakTickRef.current) {
        const pIn = polarPoint(peakAngle, RADIUS - 5);
        const pOut = polarPoint(peakAngle, RADIUS + 4);
        peakTickRef.current.setAttribute('x1', pIn.x.toFixed(2));
        peakTickRef.current.setAttribute('y1', pIn.y.toFixed(2));
        peakTickRef.current.setAttribute('x2', pOut.x.toFixed(2));
        peakTickRef.current.setAttribute('y2', pOut.y.toFixed(2));
        peakTickRef.current.setAttribute(
          'stroke',
          peakAngle >= MIN_ANGLE + ZERO_VU_RATIO * (MAX_ANGLE - MIN_ANGLE)
            ? '#f43f5e'
            : '#22d3ee'
        );
      }

      if (readoutRef.current) {
        readoutRef.current.textContent = displayText;
      }

      if (clipBadgeRef.current) {
        clipBadgeRef.current.style.opacity = clipHoldFrames > 0 ? '1' : '0.22';
        clipBadgeRef.current.className =
          clipHoldFrames > 0
            ? 'text-[9px] font-mono font-bold tracking-wider text-rose-400 transition-opacity'
            : 'text-[9px] font-mono font-semibold tracking-wider text-slate-600 transition-opacity';
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [vuLiveRef]);

  const zeroAngle = MIN_ANGLE + ZERO_VU_RATIO * (MAX_ANGLE - MIN_ANGLE);

  return (
    <div
      title={
        soundcardActive
          ? 'VU-mètre analogique calibré pour l’entrée Carte Son (-18 dBFS = 0 VU)'
          : 'VU-mètre / S-mètre analogique du signal reçu'
      }
      className={`rounded-lg bg-[#07090E] border px-2.5 py-1.5 w-[214px] shrink-0 transition-colors ${
        soundcardActive
          ? 'border-emerald-500/45'
          : squelchOpen
          ? 'border-cyan-500/35'
          : 'border-slate-800'
      }`}
    >
      <div className="flex items-center justify-between text-[10px] font-mono leading-none mb-0.5">
        <span className={soundcardActive ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
          {soundcardActive ? 'VU · CARTE SON' : 'VU · SIGNAL'}
        </span>
        <span ref={clipBadgeRef} className="text-[9px] font-mono font-semibold tracking-wider text-slate-600">
          {soundcardActive ? 'PEAK CLIP' : squelchOpen ? 'RX ACTIF' : 'VEILLE'}
        </span>
      </div>

      <svg
        viewBox="0 0 210 86"
        className="w-full h-[64px] block overflow-visible select-none"
        aria-label="VU-mètre à aiguille"
      >
        <defs>
          <linearGradient id="vuFaceGlow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#131a29" />
            <stop offset="100%" stopColor="#080b12" />
          </linearGradient>
        </defs>

        {/* Meter backing window */}
        <path
          d={`M 14 78 A 94 94 0 0 1 196 78 L 178 84 L 32 84 Z`}
          fill="url(#vuFaceGlow)"
          stroke="#1e293b"
          strokeWidth="1"
        />

        {/* Safe range arc (-20 to 0 VU) */}
        <path
          d={arcPath(MIN_ANGLE, zeroAngle, RADIUS)}
          fill="none"
          stroke={soundcardActive ? '#10b981' : '#06b6d4'}
          strokeWidth="2.4"
          strokeLinecap="round"
          opacity="0.72"
        />

        {/* Overload red arc (0 to +3 VU) */}
        <path
          d={arcPath(zeroAngle, MAX_ANGLE, RADIUS)}
          fill="none"
          stroke="#f43f5e"
          strokeWidth="3"
          strokeLinecap="round"
          opacity="0.88"
        />

        {/* Calibrated ticks & labels */}
        {VU_TICKS.map((tk) => {
          const norm = vuDbToNorm(tk.db);
          const deg = MIN_ANGLE + norm * (MAX_ANGLE - MIN_ANGLE);
          const isRed = tk.db > 0;
          const pIn = polarPoint(deg, tk.major ? RADIUS - 6 : RADIUS - 3.5);
          const pOut = polarPoint(deg, RADIUS + 2.5);
          const pLbl = polarPoint(deg, RADIUS - 13.5);
          return (
            <g key={tk.db}>
              <line
                x1={pIn.x}
                y1={pIn.y}
                x2={pOut.x}
                y2={pOut.y}
                stroke={isRed ? '#fb7185' : tk.db === 0 ? '#f59e0b' : '#94a3b8'}
                strokeWidth={tk.major ? 1.4 : 0.9}
              />
              {tk.major && (
                <text
                  x={pLbl.x}
                  y={pLbl.y + 2.5}
                  textAnchor="middle"
                  fontSize="7.2"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight={tk.db >= 0 ? '700' : '500'}
                  fill={isRed ? '#fb7185' : tk.db === 0 ? '#fbbf24' : '#94a3b8'}
                >
                  {tk.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Center subtle VU watermark inside dial scale */}
        <text
          x={CX}
          y={58}
          textAnchor="middle"
          fontSize="8"
          fontFamily="JetBrains Mono, monospace"
          fontWeight="600"
          letterSpacing="1.5"
          fill="#475569"
        >
          VU
        </text>

        {/* Peak-hold floating marker */}
        <line
          ref={peakTickRef}
          x1={CX}
          y1={CY - RADIUS + 5}
          x2={CX}
          y2={CY - RADIUS - 4}
          stroke="#22d3ee"
          strokeWidth="1.8"
          strokeLinecap="round"
        />

        {/* Animated mechanical needle */}
        <g ref={needleGroupRef} transform={`rotate(${MIN_ANGLE} ${CX} ${CY})`}>
          <line
            x1={CX}
            y1={CY - 3}
            x2={CX}
            y2={CY - RADIUS - 5}
            stroke="#f59e0b"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx={CX} cy={CY - RADIUS + 4} r="1.3" fill="#fde68a" />
        </g>

        {/* Pivot cap */}
        <circle cx={CX} cy={CY} r="5.5" fill="#1e293b" stroke="#475569" strokeWidth="1" />
        <circle cx={CX} cy={CY} r="2.2" fill="#f59e0b" />
      </svg>

      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums leading-none mt-0.5 pt-0.5 border-t border-slate-800/70">
        <span ref={readoutRef} className="text-slate-300">
          {signalDb.toFixed(1)} dBFS
        </span>
        <span className="text-slate-500">
          {soundcardActive ? '0dB=-18' : 'S-MÈTRE'}
        </span>
      </div>
    </div>
  );
}
