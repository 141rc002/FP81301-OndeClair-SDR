import { Antenna, Laptop, Monitor, AlertTriangle } from 'lucide-react';

interface HardwareGuideProps {
  onOpenConnect: () => void;
}

export function HardwareGuide({ onOpenConnect }: HardwareGuideProps) {
  return (
    <div className="space-y-6">
      <div className="border border-slate-800/90 rounded-lg bg-[#0B0E17] p-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-5 rounded-lg overflow-hidden border border-slate-800 bg-[#07090E] flex items-center justify-center">
            <img
              src="/assets/aistudio/image_080c786b.jpg"
              alt="Récepteur RTL-SDR double entrée UV et HF"
              referrerPolicy="no-referrer"
              className="w-full h-full max-h-[380px] object-cover"
            />
          </div>

          <div className="lg:col-span-7 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-100">
                Votre boîtier RTL-SDR Double Entrée (UV / HF)
              </h2>
              <p className="text-sm text-slate-300 leading-relaxed">
                Votre récepteur possède deux prises d&apos;antenne distinctes en haut du boîtier. Choisir la bonne prise selon la fréquence est indispensable pour capter les signaux.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div className="p-4 rounded-lg bg-[#07090E] border border-cyan-500/35 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-cyan-300">
                    <Antenna className="w-4 h-4" />
                    Prise UV (à gauche)
                  </div>
                  <div className="text-xs font-mono text-slate-400">24 MHz – 1 766 MHz</div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Pour la Radio FM, l&apos;Aviation (118–137 MHz), le Radar Avions ADS-B (1090 MHz), les Talkies PMR446, l&apos;APRS, l&apos;AIS maritime et les capteurs 433 MHz.
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#07090E] border border-amber-500/35 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-300">
                    <Antenna className="w-4 h-4" />
                    Prise HF (à droite)
                  </div>
                  <div className="text-xs font-mono text-slate-400">100 kHz – 24 MHz</div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Pour les ondes courtes internationales, la bande 40m / 20m radioamateur et le Morse CW. FP81301 OndeClair SDR active automatiquement le mode <strong>Direct Sampling Q</strong> dès que vous passez sous 24 MHz.
                  </p>
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-start gap-3 text-xs text-amber-200 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <strong>Observation sur votre photo :</strong> le câble coaxial est actuellement branché sur la prise <strong>HF</strong> (à droite) et le capuchon rouge protège la prise <strong>UV</strong> (à gauche). Pour capter la FM, l&apos;aviation ou les avions ADS-B, vissez votre antenne télescopique sur la prise <strong>UV</strong>.
                </div>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={onOpenConnect}
                className="px-4 py-2.5 rounded-lg text-xs font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400 transition-colors"
              >
                Configurer la connexion USB ou Pont Local
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="border border-slate-800/90 rounded-lg bg-[#0B0E17] p-5 space-y-3">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-100">
            <Laptop className="w-4 h-4 text-cyan-400" />
            Utilisation sur MacBook Air (macOS)
          </div>
          <ol className="space-y-2 text-xs text-slate-300 list-decimal list-inside leading-relaxed">
            <li>Branchez le RTL-SDR sur un port USB-C via votre adaptateur.</li>
            <li>Ouvrez FP81301 OndeClair SDR dans <strong>Google Chrome</strong> ou <strong>Microsoft Edge</strong>.</li>
            <li>Cliquez sur <strong>Connecter RTL-SDR → WebUSB Direct</strong> : aucun pilote supplémentaire n&apos;est requis sur macOS.</li>
            <li>Si le navigateur bloque WebUSB (mode intégré), utilisez l&apos;onglet <strong>Pont rtl_tcp</strong> avec <code className="text-cyan-300 font-mono">brew install librtlsdr</code>.</li>
          </ol>
        </div>

        <div className="border border-slate-800/90 rounded-lg bg-[#0B0E17] p-5 space-y-3">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-100">
            <Monitor className="w-4 h-4 text-cyan-400" />
            Utilisation sur PC Windows 10
          </div>
          <ol className="space-y-2 text-xs text-slate-300 list-decimal list-inside leading-relaxed">
            <li>Branchez le RTL-SDR en USB. Windows installe souvent un pilote TV DVB-T par défaut.</li>
            <li>Téléchargez <strong>Zadig</strong> (outil gratuit standard RTL-SDR), sélectionnez <em>Bulk-In, Interface (Interface 0)</em> et installez le pilote <strong>WinUSB</strong> (une seule fois).</li>
            <li>Connectez directement le RTL-SDR en <strong>WebUSB</strong> dans Chrome/Edge, ou lancez <code className="text-cyan-300 font-mono">rtl_tcp.exe</code> + le pont Node.js fourni.</li>
          </ol>
        </div>
      </div>
    </div>
  );
}
