import { useEffect, useState } from 'react';
import {
  Bookmark,
  Trash2,
  Star,
  Radio,
  Pencil,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  Clock,
  Ship,
  CloudRain,
  Plane,
  Satellite,
  Cpu,
  Shield,
  Waves,
  SlidersHorizontal,
} from 'lucide-react';
import {
  formatFrequency,
  HAM_BANDS,
  MODE_LABELS,
  RADIO_PRESETS,
} from '../data/presets';
import {
  AntennaPort,
  Bookmark as BookmarkType,
  DemodMode,
  PresetGroup,
  RadioPreset,
} from '../types/sdr';

interface PresetSidebarProps {
  currentFreqHz: number;
  currentMode: DemodMode;
  activePresetId: string | null;
  onSelectPreset: (preset: RadioPreset) => void;
  onSelectHamBandMode: (freqHz: number, mode: DemodMode) => void;
  bookmarks: BookmarkType[];
  onSaveBookmark: () => void;
  onSelectBookmark: (b: BookmarkType) => void;
  onUpdateBookmark: (
    id: string,
    patch: { label: string; frequencyHz: number; mode: DemodMode }
  ) => void;
  onDeleteBookmark: (id: string) => void;
}

const SIDEBAR_SECTIONS_KEY = 'ondeclair_sidebar_sections_v1';

const GROUP_TABS: { id: 'all' | PresetGroup; label: string }[] = [
  { id: 'all', label: 'Tout' },
  { id: 'time', label: 'Temps / Balises' },
  { id: 'ham', label: 'HAM & 11m' },
  { id: 'maritime', label: 'Maritime' },
  { id: 'wefax', label: 'WEFAX' },
  { id: 'aviation', label: 'Aviation' },
  { id: 'satellites', label: 'Satellites' },
  { id: 'pro', label: 'Pro / Sécu' },
  { id: 'ism', label: 'ISM / LoRa' },
  { id: 'general', label: 'Radio / RDS' },
];

const CATEGORY_ORDER: {
  id: PresetGroup;
  label: string;
  accent: string;
  icon: typeof Radio;
}[] = [
  { id: 'time', label: 'Temps & Balises', accent: 'text-emerald-400', icon: Clock },
  { id: 'maritime', label: 'Maritime & DGPS', accent: 'text-cyan-400', icon: Ship },
  { id: 'wefax', label: 'WEFAX Météo', accent: 'text-sky-400', icon: CloudRain },
  { id: 'aviation', label: 'Aviation & NDB', accent: 'text-indigo-400', icon: Plane },
  { id: 'satellites', label: 'Satellites', accent: 'text-violet-400', icon: Satellite },
  { id: 'ham', label: 'HAM & Modes HF', accent: 'text-amber-400', icon: Waves },
  { id: 'pro', label: 'Pro / Sécurité', accent: 'text-rose-400', icon: Shield },
  { id: 'ism', label: 'ISM, Capteurs & LoRa', accent: 'text-teal-400', icon: Cpu },
  { id: 'general', label: 'Radio FM / RDS & Général', accent: 'text-slate-300', icon: Radio },
];

const DEFAULT_OPEN_SECTIONS: Record<string, boolean> = {
  favorites: true,
  hamMatrix: false,
  'group:time': true,
  'group:maritime': false,
  'group:wefax': false,
  'group:aviation': false,
  'group:satellites': false,
  'group:ham': false,
  'group:pro': false,
  'group:ism': false,
  'group:general': false,
};

function loadOpenSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SIDEBAR_SECTIONS_KEY);
    if (!raw) return DEFAULT_OPEN_SECTIONS;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...DEFAULT_OPEN_SECTIONS, ...parsed };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_OPEN_SECTIONS;
}

export function PresetSidebar({
  currentFreqHz,
  currentMode,
  activePresetId,
  onSelectPreset,
  onSelectHamBandMode,
  bookmarks,
  onSaveBookmark,
  onSelectBookmark,
  onUpdateBookmark,
  onDeleteBookmark,
}: PresetSidebarProps) {
  const [portFilter, setPortFilter] = useState<'ALL' | AntennaPort>('ALL');
  const [groupFilter, setGroupFilter] = useState<'all' | PresetGroup>('all');
  const [selectedBandId, setSelectedBandId] = useState<string>('40m');
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(loadOpenSections);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editFreqMhz, setEditFreqMhz] = useState('');
  const [editMode, setEditMode] = useState<DemodMode>('USB');

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_SECTIONS_KEY, JSON.stringify(openSections));
    } catch {
      // ignore storage errors
    }
  }, [openSections]);

  const toggleSection = (key: string) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSelectGroupTab = (id: 'all' | PresetGroup) => {
    setGroupFilter(id);
    if (id !== 'all') {
      setOpenSections((prev) => ({ ...prev, [`group:${id}`]: true }));
    }
  };

  const startBookmarkEdit = (bm: BookmarkType) => {
    setEditingId(bm.id);
    setEditLabel(bm.label);
    setEditFreqMhz((bm.frequencyHz / 1_000_000).toFixed(4));
    setEditMode(bm.mode);
  };

  const commitBookmarkEdit = (id: string) => {
    const parsedMhz = parseFloat(editFreqMhz.replace(',', '.'));
    if (!Number.isNaN(parsedMhz) && parsedMhz >= 0.1 && parsedMhz <= 1766) {
      onUpdateBookmark(id, {
        label: editLabel.trim() || `${parsedMhz.toFixed(3)} MHz`,
        frequencyHz: Math.round(parsedMhz * 1_000_000),
        mode: editMode,
      });
    }
    setEditingId(null);
  };

  const filteredPresets = RADIO_PRESETS.filter((p) => {
    const matchPort = portFilter === 'ALL' ? true : p.port === portFilter;
    const matchGroup = groupFilter === 'all' ? true : p.group === groupFilter;
    return matchPort && matchGroup;
  });

  const groupedCategories = CATEGORY_ORDER.map((cat) => ({
    ...cat,
    items: filteredPresets.filter((p) => p.group === cat.id),
  })).filter((cat) => cat.items.length > 0);

  const activeBand =
    HAM_BANDS.find((b) => b.id === selectedBandId) ?? HAM_BANDS[3];

  const bandModeEntries: { label: string; mode: DemodMode; freqHz: number }[] = [
    { label: 'FT8', mode: 'FT8', freqHz: activeBand.ft8FreqHz },
    { label: 'FT4', mode: 'FT4', freqHz: activeBand.ft4FreqHz },
    { label: 'FT2', mode: 'FT2', freqHz: activeBand.ft2FreqHz },
    { label: 'JS8', mode: 'JS8', freqHz: activeBand.js8FreqHz },
    { label: 'ROS', mode: 'ROS', freqHz: activeBand.rosFreqHz },
    { label: 'WSPR', mode: 'WSPR', freqHz: activeBand.wsprFreqHz },
    { label: 'PSK31', mode: 'PSK31', freqHz: activeBand.psk31FreqHz },
    { label: 'CW', mode: 'CW', freqHz: activeBand.cwFreqHz },
    { label: 'RTTY', mode: 'RTTY', freqHz: activeBand.rttyFreqHz },
    { label: 'JTTY', mode: 'JTTY', freqHz: activeBand.jttyFreqHz },
    { label: 'SSTV', mode: 'SSTV', freqHz: activeBand.sstvFreqHz },
    {
      label: `Voix ${activeBand.voiceMode}`,
      mode: activeBand.voiceMode,
      freqHz: activeBand.voiceFreqHz,
    },
  ];

  const favoritesOpen = !!openSections.favorites;
  const hamMatrixOpen = !!openSections.hamMatrix;

  return (
    <aside className="w-full lg:w-[340px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800/90 bg-[#0B0E17] flex flex-col max-h-[48vh] lg:max-h-none lg:h-full min-h-0 overflow-hidden">
      <div className="p-4 border-b border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100 tracking-wide">
            Signaux Prêts à Décoder
          </h2>
          <button
            type="button"
            onClick={onSaveBookmark}
            title="Enregistrer la fréquence actuelle"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/25 transition-colors whitespace-nowrap shrink-0"
          >
            <Bookmark className="w-3.5 h-3.5" />
            Mémoriser
          </button>
        </div>

        {/* Group Filter */}
        <div className="flex flex-wrap gap-1 p-1 bg-[#07090E] rounded-lg border border-slate-800/80">
          {GROUP_TABS.map((tab) => {
            const active = groupFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectGroupTab(tab.id)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Port Filter */}
        <div className="grid grid-cols-3 gap-1 p-1 bg-[#07090E] rounded-lg border border-slate-800/80">
          {(['ALL', 'UV', 'HF'] as const).map((tab) => {
            const active = portFilter === tab;
            const label =
              tab === 'ALL' ? 'Tous ports' : tab === 'UV' ? 'Port UV' : 'Port HF';
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setPortFilter(tab)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-800 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
        {/* Mes Favoris — Collapsible Dropdown right on the title */}
        {bookmarks.length > 0 && (
          <div className="bg-[#090C14]">
            <button
              type="button"
              onClick={() => toggleSection('favorites')}
              aria-expanded={favoritesOpen}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-800/40 transition-colors"
            >
              <span className="text-xs font-semibold text-amber-400 flex items-center gap-1.5">
                <Star className="w-3.5 h-3.5 shrink-0" />
                Mes Favoris ({bookmarks.length})
              </span>
              {favoritesOpen ? (
                <ChevronDown className="w-4 h-4 text-amber-400/80 shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              )}
            </button>

            {favoritesOpen && (
              <div className="px-3 pb-3 space-y-1">
                {bookmarks.map((bm) => {
                  const isSelected =
                    Math.abs(bm.frequencyHz - currentFreqHz) < 500 &&
                    bm.mode === currentMode;
                  const isEditing = editingId === bm.id;

                  if (isEditing) {
                    return (
                      <form
                        key={bm.id}
                        onSubmit={(e) => {
                          e.preventDefault();
                          commitBookmarkEdit(bm.id);
                        }}
                        className="p-2 rounded-md bg-[#07090E] border border-cyan-500/50 space-y-1.5"
                      >
                        <input
                          type="text"
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          placeholder="Nom du favori"
                          className="w-full bg-[#0B0E17] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                        />
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editFreqMhz}
                            onChange={(e) => setEditFreqMhz(e.target.value)}
                            title="Fréquence en MHz"
                            className="w-24 bg-[#0B0E17] border border-slate-700 rounded px-2 py-1 text-xs font-mono text-cyan-300 focus:outline-none focus:border-cyan-500"
                          />
                          <span className="text-[10px] font-mono text-slate-500">MHz</span>
                          <select
                            value={editMode}
                            onChange={(e) => setEditMode(e.target.value as DemodMode)}
                            className="flex-1 min-w-0 bg-[#0B0E17] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
                          >
                            {(Object.keys(MODE_LABELS) as DemodMode[]).map((m) => (
                              <option key={m} value={m}>
                                {MODE_LABELS[m].short}
                              </option>
                            ))}
                          </select>
                          <button
                            type="submit"
                            aria-label="Enregistrer"
                            className="p-1 text-emerald-400 hover:text-emerald-300"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label="Annuler"
                            className="p-1 text-slate-400 hover:text-slate-200"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={bm.id}
                      className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-md border transition-colors ${
                        isSelected
                          ? 'bg-amber-500/10 border-amber-500/35'
                          : 'bg-transparent border-transparent hover:bg-slate-800/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectBookmark(bm)}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {bm.label}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-400">
                          {formatFrequency(bm.frequencyHz).short} · {bm.mode}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => startBookmarkEdit(bm)}
                        aria-label="Modifier le favori"
                        title="Modifier cette fréquence mémorisée"
                        className="p-1.5 text-slate-500 hover:text-cyan-300 transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteBookmark(bm.id)}
                        aria-label="Supprimer le favori"
                        title="Supprimer cette fréquence mémorisée"
                        className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Matrice Bandes HAM & 11m — Collapsible Dropdown */}
        {(groupFilter === 'ham' || groupFilter === 'all') && (
          <div className="bg-[#090C14]">
            <button
              type="button"
              onClick={() => toggleSection('hamMatrix')}
              aria-expanded={hamMatrixOpen}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-800/40 transition-colors"
            >
              <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                Matrice Bandes HAM &amp; 11m
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`font-mono text-[10px] ${
                    activeBand.port === 'HF' ? 'text-amber-400' : 'text-cyan-400'
                  }`}
                >
                  {activeBand.id}
                </span>
                {hamMatrixOpen ? (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                )}
              </div>
            </button>

            {hamMatrixOpen && (
              <div className="px-3 pb-3 space-y-2.5">
                <div
                  className={`text-[10px] font-mono ${
                    activeBand.port === 'HF' ? 'text-amber-400' : 'text-cyan-400'
                  }`}
                >
                  {activeBand.rangeLabel} · Port {activeBand.port}
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {HAM_BANDS.map((band) => {
                    const isSelected = band.id === activeBand.id;
                    return (
                      <button
                        key={band.id}
                        type="button"
                        onClick={() => setSelectedBandId(band.id)}
                        className={`px-1 py-1 rounded text-[11px] font-mono font-medium transition-colors truncate ${
                          isSelected
                            ? 'bg-cyan-500 text-slate-950 font-semibold'
                            : 'bg-[#07090E] text-slate-300 border border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        {band.id}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {bandModeEntries.map((entry) => {
                    const isTuned =
                      Math.abs(currentFreqHz - entry.freqHz) < 500 &&
                      currentMode === entry.mode;
                    return (
                      <button
                        key={entry.label}
                        type="button"
                        onClick={() => onSelectHamBandMode(entry.freqHz, entry.mode)}
                        className={`flex items-center justify-between px-2 py-1.5 rounded border text-left transition-colors ${
                          isTuned
                            ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
                            : 'bg-[#07090E] border-slate-800/90 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        <span className="text-[11px] font-semibold">{entry.label}</span>
                        <span className="text-[10px] font-mono tabular-nums text-slate-400">
                          {(entry.freqHz / 1_000_000).toFixed(3)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Collapsible Category Dropdowns for Presets */}
        {groupedCategories.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500">
            Aucun préréglage ne correspond à ce filtre de port et catégorie.
          </div>
        ) : (
          groupedCategories.map((cat) => {
            const key = `group:${cat.id}`;
            const isOpen = groupFilter !== 'all' ? true : !!openSections[key];
            const Icon = cat.icon;
            return (
              <div key={cat.id}>
                <button
                  type="button"
                  onClick={() => toggleSection(key)}
                  aria-expanded={isOpen}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-800/40 transition-colors"
                >
                  <span className={`text-xs font-semibold flex items-center gap-1.5 ${cat.accent}`}>
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {cat.label}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-mono text-slate-400 bg-[#07090E] border border-slate-800 rounded px-1.5 py-0.5 tabular-nums">
                      {cat.items.length}
                    </span>
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="px-2.5 pb-2.5 space-y-1">
                    {cat.items.map((preset) => {
                      const active = activePresetId === preset.id;
                      const fmt = formatFrequency(preset.frequencyHz);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onSelectPreset(preset)}
                          className={`w-full text-left p-2 rounded-lg border transition-colors ${
                            active
                              ? 'bg-cyan-500/10 border-cyan-500/40'
                              : 'bg-transparent border-transparent hover:bg-slate-800/45 hover:border-slate-800'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span
                              className={`text-[13px] font-medium leading-snug ${
                                active ? 'text-cyan-200' : 'text-slate-100'
                              }`}
                            >
                              {preset.name}
                            </span>
                            <Radio
                              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                                active ? 'text-cyan-400' : 'text-slate-600'
                              }`}
                            />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400">
                            <span className={active ? 'text-cyan-300' : 'text-slate-300'}>
                              {fmt.short}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{preset.mode}</span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                preset.port === 'HF' ? 'text-amber-400' : 'text-slate-400'
                              }
                            >
                              Antenne {preset.port}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-400/90 leading-relaxed line-clamp-2">
                            {preset.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
