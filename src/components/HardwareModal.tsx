import { useState } from 'react';
import { X, Usb, Server, FileAudio, Sparkles, Download, Copy, Check, Mic, RefreshCw } from 'lucide-react';
import { RTL_TCP_BRIDGE_SCRIPT } from '../drivers/rtlTcpClient';
import { R828dRfInputMode, R828dXtalMode } from '../drivers/rtlWebUsb';
import { SoundcardDevice } from '../drivers/soundcardInput';
import { SourceStatus } from '../types/sdr';

interface HardwareModalProps {
  open: boolean;
  onClose: () => void;
  sourceStatus: SourceStatus;
  onConnectWebUsb: () => Promise<void>;
  onConnectRtlTcp: (wsUrl: string) => void;
  onLoadIqFile: (file: File) => Promise<void>;
  onUseDemo: () => void;
  soundcardDevices?: SoundcardDevice[];
  selectedSoundcardId?: string;
  onChangeSoundcardId?: (id: string) => void;
  onRefreshSoundcards?: () => Promise<void>;
  onConnectSoundcard?: (deviceId?: string) => Promise<void>;
  r828dXtal?: R828dXtalMode;
  r828dInput?: R828dRfInputMode;
  r828dBiasTee?: boolean;
  onChangeR828d?: (opts: {
    xtalMode?: R828dXtalMode;
    rfInput?: R828dRfInputMode;
    biasTee?: boolean;
  }) => Promise<void>;
}

export function HardwareModal({
  open,
  onClose,
  sourceStatus,
  onConnectWebUsb,
  onConnectRtlTcp,
  onLoadIqFile,
  onUseDemo,
  soundcardDevices = [],
  selectedSoundcardId = '',
  onChangeSoundcardId,
  onRefreshSoundcards,
  onConnectSoundcard,
  r828dXtal = 'auto',
  r828dInput = 'auto',
  r828dBiasTee = false,
  onChangeR828d,
}: HardwareModalProps) {
  const [wsUrl, setWsUrl] = useState('ws://127.0.0.1:8080');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  if (!open) return null;

  const isR828dConnected =
    sourceStatus.type === 'webusb' &&
    sourceStatus.connected &&
    (sourceStatus.detail?.includes('R828D') ?? false);

  const handleUsb = async () => {
    setLocalError(null);
    setBusy(true);
    try {
      await onConnectWebUsb();
      onClose();
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : 'Accès WebUSB refusé ou bloqué. Essayez le Pont rtl_tcp ou ouvrez l’application dans un onglet Chrome/Edge autonome.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTcp = () => {
    setLocalError(null);
    onConnectRtlTcp(wsUrl);
    onClose();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setLocalError(null);
    setBusy(true);
    try {
      await onLoadIqFile(file);
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Fichier I/Q invalide');
    } finally {
      setBusy(false);
    }
  };

  const downloadBridge = () => {
    const blob = new Blob([RTL_TCP_BRIDGE_SCRIPT], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rtltcp-bridge.mjs';
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyText = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedCmd(id);
    setTimeout(() => setCopiedCmd(null), 1500);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl border border-slate-800 rounded-xl bg-[#0B0E17] overflow-hidden shadow-2xl max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Source Radio & Connexion RTL-SDR
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Source actuelle : <strong className="text-cyan-300">{sourceStatus.label}</strong>
              {sourceStatus.detail ? (
                <span className="text-slate-500"> · {sourceStatus.detail}</span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {(localError || sourceStatus.error) && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 leading-relaxed">
              {localError || sourceStatus.error}
            </div>
          )}

          {/* 1. WebUSB Direct */}
          <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Usb className="w-4 h-4 text-cyan-400" />
                  1. Connexion USB Directe (WebUSB — macOS & Windows 10)
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Branchez votre RTL-SDR dans Chrome ou Edge. Gère automatiquement les prises <strong>UV</strong> et <strong>HF (Direct Sampling Q)</strong>. Sous Windows 10, assurez-vous d&apos;avoir installé le pilote WinUSB via Zadig.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleUsb}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {busy ? 'Connexion…' : 'Choisir clé USB'}
              </button>
            </div>

            {isR828dConnected && onChangeR828d && (
              <div className="pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">Entrée RF R828D :</span>
                  <select
                    value={r828dInput}
                    onChange={(e) => {
                      setLocalError(null);
                      void onChangeR828d({ rfInput: e.target.value as R828dRfInputMode }).catch(
                        (err) =>
                          setLocalError(err instanceof Error ? err.message : 'Erreur réglage R828D')
                      );
                    }}
                    className="bg-[#0B0E17] border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="auto">Auto (Cable1 &lt; 345 MHz / Air-In)</option>
                    <option value="cable1">Cable1 (VHF/FM)</option>
                    <option value="air">Air-In (UHF/Direct)</option>
                    <option value="cable2">Cable2 (Aux/HF)</option>
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">Quartz R828D :</span>
                  <select
                    value={r828dXtal}
                    onChange={(e) => {
                      setLocalError(null);
                      void onChangeR828d({ xtalMode: e.target.value as R828dXtalMode }).catch(
                        (err) =>
                          setLocalError(err instanceof Error ? err.message : 'Erreur quartz R828D')
                      );
                    }}
                    className="bg-[#0B0E17] border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="auto">Auto (16 MHz standard)</option>
                    <option value="16mhz">16 MHz</option>
                    <option value="28.8mhz">28.8 MHz (Blog V4 / Clones)</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={r828dBiasTee}
                    onChange={(e) => {
                      setLocalError(null);
                      void onChangeR828d({ biasTee: e.target.checked }).catch((err) =>
                        setLocalError(err instanceof Error ? err.message : 'Erreur Bias-T GPIO0')
                      );
                    }}
                    className="accent-cyan-500"
                  />
                  <span>Bias-T (GPIO0)</span>
                </label>
              </div>
            )}
          </div>

          {/* 2. Local rtl_tcp Bridge */}
          <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Server className="w-4 h-4 text-amber-400" />
                  2. Pont Réseau Local rtl_tcp (Recommandé si WebUSB est bloqué)
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Fonctionne à 100 % sur MacBook Air et Windows 10 même dans un onglet intégré. Lancez <code className="text-slate-200 font-mono">rtl_tcp</code> puis le petit pont Node.js sans aucune dépendance :
                </p>
              </div>
              <button
                type="button"
                onClick={downloadBridge}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                rtltcp-bridge.mjs
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
              <div className="p-2 rounded bg-[#0B0E17] border border-slate-800 flex items-center justify-between gap-2">
                <span className="truncate text-slate-300">rtl_tcp -a 127.0.0.1 -p 1234</span>
                <button
                  type="button"
                  onClick={() => copyText('rtl_tcp -a 127.0.0.1 -p 1234', 'cmd1')}
                  className="text-slate-400 hover:text-cyan-300 shrink-0"
                >
                  {copiedCmd === 'cmd1' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="p-2 rounded bg-[#0B0E17] border border-slate-800 flex items-center justify-between gap-2">
                <span className="truncate text-slate-300">node rtltcp-bridge.mjs</span>
                <button
                  type="button"
                  onClick={() => copyText('node rtltcp-bridge.mjs', 'cmd2')}
                  className="text-slate-400 hover:text-cyan-300 shrink-0"
                >
                  {copiedCmd === 'cmd2' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                value={wsUrl}
                onChange={(e) => setWsUrl(e.target.value)}
                className="flex-1 bg-[#0B0E17] border border-slate-700 rounded-md px-3 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="button"
                onClick={handleTcp}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 hover:bg-amber-400 whitespace-nowrap"
              >
                Connecter Pont
              </button>
            </div>
          </div>

          {/* 3. Load IQ File */}
          <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <FileAudio className="w-4 h-4 text-emerald-400" />
                3. Importer un enregistrement I/Q (.cu8, .raw, .wav)
              </div>
              <p className="text-xs text-slate-400">
                Chargez une capture réalisée avec <code className="font-mono text-slate-300">rtl_sdr</code>, SDR# ou GQRX pour la rejouer et la décoder ici.
              </p>
            </div>
            <label className="px-4 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-100 hover:bg-slate-700 cursor-pointer whitespace-nowrap shrink-0 text-center">
              Ouvrir fichier
              <input
                type="file"
                accept=".cu8,.raw,.iq,.wav,.bin"
                className="hidden"
                onChange={(e) => void handleFile(e.target.files?.[0])}
              />
            </label>
          </div>

          {/* 4. Built-in Simulator */}
          <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                4. Simulateur RF Intégré (Test immédiat sans antenne)
              </div>
              <p className="text-xs text-slate-400">
                Génère de vrais signaux FM, Aviation AM, trames ADS-B 1090, paquets APRS et balises Morse CW décodés en direct.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onUseDemo();
                onClose();
              }}
              className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-700 text-slate-200 hover:border-cyan-500 whitespace-nowrap shrink-0"
            >
              Activer Démo
            </button>
          </div>

          {/* 5. PC Soundcard Audio Input */}
          {onConnectSoundcard && (
            <div className="p-4 rounded-lg bg-[#07090E] border border-slate-800 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                    <Mic className="w-4 h-4 text-emerald-400" />
                    5. Carte Son PC (Transceiver HF sans CAT sur prise Micro / Casque)
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Branchez la sortie audio de votre poste HF sur la prise Micro / Line-In du PC. Décode directement ROS, FT8, RTTY, PSK31, WEFAX, SSTV, CW sans câble CAT (sans filtre micro ni AGC navigateur).
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setLocalError(null);
                    setBusy(true);
                    try {
                      await onConnectSoundcard(selectedSoundcardId || undefined);
                      onClose();
                    } catch (err) {
                      setLocalError(
                        err instanceof Error ? err.message : 'Erreur entrée carte son'
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  Activer Carte Son
                </button>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <select
                  value={selectedSoundcardId}
                  onChange={(e) => onChangeSoundcardId?.(e.target.value)}
                  className="flex-1 bg-[#0B0E17] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Entrée Micro / Ligne par défaut</option>
                  {soundcardDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
                {onRefreshSoundcards && (
                  <button
                    type="button"
                    onClick={() => void onRefreshSoundcards()}
                    title="Actualiser la liste des cartes son"
                    className="p-2 rounded-md bg-[#0B0E17] border border-slate-700 text-slate-300 hover:text-cyan-300"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
