import { CloudSun } from 'lucide-react';
import { ActiveTab, SourceStatus } from '../types/sdr';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  sourceStatus: SourceStatus;
  onOpenConnect: () => void;
  onOpenWeather: () => void;
}

const NAV_ITEMS: { id: ActiveTab; label: string }[] = [
  { id: 'receiver', label: 'Récepteur' },
  { id: 'decoders', label: 'Décodeurs' },
  { id: 'scanner', label: 'Scanner' },
  { id: 'guide', label: 'Guide Matériel' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  sourceStatus,
  onOpenConnect,
  onOpenWeather,
}: TopBarProps) {
  return (
    <header className="h-14 border-b border-slate-800/90 bg-[#07090E] px-4 lg:px-6 flex items-center justify-between gap-8 shrink-0">
      <button
        type="button"
        onClick={() => onSelectTab('receiver')}
        className="text-lg font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0 hover:text-cyan-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 rounded"
      >
        FP81301 OndeClair SDR
      </button>

      <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                active
                  ? 'border-cyan-400 text-slate-100'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenWeather}
          title="Ouvrir la station météo Saint-Pierre (fenêtre 2ᵉ écran)"
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-sky-300 bg-sky-500/10 border border-sky-500/35 hover:bg-sky-500/20 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <CloudSun className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Météo SPM</span>
        </button>
        <button
          type="button"
          onClick={onOpenConnect}
          title={sourceStatus.detail || undefined}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
            sourceStatus.detail?.includes('PLL Non Verrouillé')
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50 hover:bg-amber-500/30'
              : sourceStatus.type === 'webusb' ||
                sourceStatus.type === 'rtltcp' ||
                sourceStatus.type === 'soundcard'
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/25'
              : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
          }`}
        >
          {sourceStatus.type === 'webusb' ||
          sourceStatus.type === 'rtltcp' ||
          sourceStatus.type === 'soundcard'
            ? sourceStatus.detail?.includes('PLL Non Verrouillé')
              ? `⚠ ${sourceStatus.label} · PLL`
              : `● ${sourceStatus.label}`
            : 'Connecter RTL-SDR'}
        </button>
      </div>
    </header>
  );
}
