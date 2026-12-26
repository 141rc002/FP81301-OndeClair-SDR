import { useEffect, useRef, useState } from 'react';
import {
  Plane,
  Radio,
  Ship,
  Thermometer,
  Trash2,
  Terminal,
  Map as MapIcon,
  List,
  Activity,
  Download,
  ShieldAlert,
  Satellite,
  MessageSquare,
  ZoomIn,
  ZoomOut,
  Compass,
} from 'lucide-react';
import {
  AcarsMessage,
  AdsbAircraft,
  AisVessel,
  AprsPacket,
  DemodMode,
  DigitalMessage,
  DigitalVoiceFrame,
  DscMessage,
  OokFrame,
  PagerMessage,
  RadiosondeFrame,
  RttyConfig,
  RttyTelemetry,
  SatelliteDecoderState,
  SignalScopeTelemetry,
  STATION_QTH,
  UtilityFrame,
} from '../types/sdr';
import {
  PagerBaudSetting,
  RasterTriggerState,
  RosBaudSetting,
  RTTY_SPEC_BINS,
  RTTY_SPEC_MIN_HZ,
  RTTY_SPEC_STEP_HZ,
} from '../dsp/decoders';
import { SignalMap } from './SignalMap';
import { formatAcarsReadable } from '../dsp/acarsFormat';
import { WefaxViewer } from './WefaxViewer';
import { RasterZoomViewport } from './RasterZoomViewport';
import {
  ChuState,
  IbpState,
  LoraState,
  MfskFsqState,
  NdbDgpsState,
  RdsState,
} from '../dsp/extraDecoders';
import {
  ChuView,
  IbpView,
  LoraView,
  MfskFsqView,
  NdbView,
  RdsView,
} from './ExtraDecoderViews';
import {
  CtcssState,
  SitorState,
  ThrobState,
  VlfClockProto,
  WwvbState,
} from '../dsp/moreDecoders';
import {
  CtcssView,
  SitorView,
  SynopView,
  ThrobView,
  WwvbView,
} from './MoreDecoderViews';

interface DecoderPanelProps {
  mode: DemodMode;
  tuneFreqHz?: number;
  onSelectMode: (m: DemodMode, suggestedFreqHz?: number) => void;
  aircraft: AdsbAircraft[];
  aprsPackets: AprsPacket[];
  aisVessels: AisVessel[];
  ookFrames: OokFrame[];
  morseText: string;
  morseWpm: number;
  morseToneActive: boolean;
  rttyText: string;
  rttyConfig: RttyConfig;
  rttyTelemetry: RttyTelemetry | null;
  rttyCarrierLocked: boolean;
  rttyAutoNotice?: { matched: boolean; message: string } | null;
  onUpdateRttyConfig: (partial: Partial<RttyConfig>) => void;
  onAutoAlignRtty: () => void;
  onAutoDetectRtty: () => void;
  kbdText: string;
  kbdLockedHz: number;
  kbdSnrDb: number;
  hellColumns: Uint8Array[];
  hellCarrierLocked: boolean;
  sstvLines: Uint8ClampedArray[];
  sstvTotalLines: number;
  sstvToneHz: number;
  sstvState: RasterTriggerState;
  sstvStartLabel: string;
  sstvAutoTrigger: boolean;
  onToggleSstvAutoTrigger: () => void;
  onForceSstvStart: () => void;
  onRearmSstv: () => void;
  aptLines: Uint8ClampedArray[];
  aptTotalLines: number;
  aptState: 'WAIT_START' | 'RECEIVING';
  aptStartLabel: string;
  aptAutoTrigger: boolean;
  onToggleAptAutoTrigger: () => void;
  onForceAptStart: () => void;
  onRearmApt: () => void;
  digitalMessages: DigitalMessage[];
  digitalDecoding?: boolean;
  isDemoSource?: boolean;
  onTestWsprDemo?: () => void;
  subBandDb: Float32Array | null;
  slotProgress: number;
  periodSec: number;
  rosMessages: DigitalMessage[];
  rosBaudSetting: RosBaudSetting;
  rosDetectedBaud: 1 | 4 | 8 | 16;
  rosHopCount: number;
  onChangeRosBaud: (b: RosBaudSetting) => void;
  satState: SatelliteDecoderState | null;
  onToggleSatAutoTrigger: () => void;
  onForceSatStart: () => void;
  onRearmSat: () => void;
  scopeTelemetry: SignalScopeTelemetry | null;
  pocsagBaud: PagerBaudSetting;
  onChangePocsagBaud: (b: PagerBaudSetting) => void;
  acarsMessages: AcarsMessage[];
  showAcarsCrcErrors?: boolean;
  onToggleShowAcarsCrcErrors?: () => void;
  onExportAcarsWav?: () => void;
  sondes: RadiosondeFrame[];
  dscMessages: DscMessage[];
  pagerMessages: PagerMessage[];
  dvFrames: DigitalVoiceFrame[];
  utilityFrames: UtilityFrame[];
  wefaxLines: Uint8ClampedArray[];
  wefaxWidth: number;
  wefaxTotalLines: number;
  wefaxToneHz: number;
  wefaxLpm: 60 | 90 | 120;
  wefaxState: RasterTriggerState;
  wefaxStartLabel: string;
  wefaxAutoTrigger: boolean;
  onToggleWefaxAutoTrigger: () => void;
  onForceWefaxStart: () => void;
  onRearmWefax: () => void;
  onChangeWefaxLpm: (lpm: 60 | 90 | 120) => void;
  onClearDecoder: () => void;
  onOpenSatTracker: () => void;
  chuState?: ChuState | null;
  ibpState?: IbpState | null;
  mfskState?: MfskFsqState | null;
  fsqState?: MfskFsqState | null;
  rdsState?: RdsState | null;
  ndbState?: NdbDgpsState | null;
  loraState?: LoraState | null;
  onChangeMfskCenterHz?: (hz: number) => void;
  onChangeFsqCenterHz?: (hz: number) => void;
  onChangeFsqBaud?: (b: 2 | 3 | 4.5 | 6) => void;
  wwvbState?: WwvbState | null;
  sitorState?: SitorState | null;
  throbState?: ThrobState | null;
  ctcssState?: CtcssState | null;
  onChangeWwvbProto?: (p: VlfClockProto) => void;
  onChangeSitorCenterHz?: (hz: number) => void;
  onToggleSitorReverse?: () => void;
  onChangeThrobCenterHz?: (hz: number) => void;
  onChangeThrobSpeed?: (s: 2 | 4) => void;
}

const QUICK_DECODERS: { id: DemodMode; label: string; freq: number }[] = [
  { id: 'AIS', label: 'AIS', freq: 161_975_000 },
  { id: 'ADSB', label: 'ADS-B', freq: 1_090_000_000 },
  { id: 'WEFAX', label: 'WEFAX', freq: 9_108_100 },
  { id: 'LRPT', label: 'Meteor LRPT', freq: 137_900_000 },
  { id: 'SSTV', label: 'SSTV', freq: 14_230_000 },
  { id: 'APRS', label: 'APRS', freq: 144_390_000 },
  { id: 'FT8', label: 'FT8', freq: 7_074_000 },
  { id: 'FT4', label: 'FT4', freq: 7_047_500 },
  { id: 'WSPR', label: 'WSPR', freq: 14_095_600 },
  { id: 'ROS', label: 'ROS HF', freq: 14_101_000 },
  { id: 'PSK31', label: 'PSK31', freq: 14_070_000 },
  { id: 'RTTY', label: 'RTTY', freq: 7_045_000 },
  { id: 'NAVTEX', label: 'NAVTEX', freq: 516_300 },
  { id: 'HELL', label: 'Feld-Hell', freq: 7_063_000 },
  { id: 'CW', label: 'CW', freq: 7_025_000 },
  { id: 'DMR', label: 'DMR', freq: 433_450_000 },
  { id: 'ACARS', label: 'ACARS', freq: 131_550_000 },
  { id: 'POCSAG', label: 'POCSAG', freq: 152_150_000 },
  { id: 'OOK433', label: '433/TPMS', freq: 433_920_000 },
  { id: 'CHU', label: 'CHU', freq: 7_850_000 },
  { id: 'IBP', label: 'IBP', freq: 14_099_300 },
  { id: 'MFSK32', label: 'MFSK32', freq: 9_265_000 },
  { id: 'FSQ', label: 'FSQ', freq: 7_105_000 },
  { id: 'RDS', label: 'RDS', freq: 99_900_000 },
  { id: 'NDB', label: 'NDB/DGPS', freq: 315_000 },
  { id: 'LORA', label: 'LoRa', freq: 906_875_000 },
  { id: 'WWVB', label: 'WWVB/DCF', freq: 60_000 },
  { id: 'SITOR', label: 'SITOR-B', freq: 8_416_500 },
  { id: 'THROB', label: 'THROB', freq: 14_072_000 },
  { id: 'SYNOP', label: 'SYNOP/METAR', freq: 10_100_800 },
  { id: 'CTCSS', label: 'CTCSS', freq: 146_940_000 },
];

const WEAK_SIGNAL_BAND_CHANNELS: Record<string, { freqHz: number; label: string }[]> = {
  FT8: [
    { freqHz: 3_573_000, label: '80m · 3.573' },
    { freqHz: 7_074_000, label: '40m · 7.074' },
    { freqHz: 10_136_000, label: '30m · 10.136' },
    { freqHz: 14_074_000, label: '20m · 14.074' },
    { freqHz: 18_100_000, label: '17m · 18.100' },
    { freqHz: 21_074_000, label: '15m · 21.074' },
    { freqHz: 24_915_000, label: '12m · 24.915' },
    { freqHz: 28_074_000, label: '10m · 28.074' },
    { freqHz: 50_313_000, label: '6m · 50.313' },
    { freqHz: 144_174_000, label: '2m · 144.174' },
  ],
  FT4: [
    { freqHz: 3_575_500, label: '80m · 3.5755' },
    { freqHz: 7_047_500, label: '40m · 7.0475' },
    { freqHz: 10_140_000, label: '30m · 10.140' },
    { freqHz: 14_080_000, label: '20m · 14.080' },
    { freqHz: 18_104_000, label: '17m · 18.104' },
    { freqHz: 21_140_000, label: '15m · 21.140' },
    { freqHz: 28_180_000, label: '10m · 28.180' },
  ],
  WSPR: [
    { freqHz: 3_568_600, label: '80m · 3.5686' },
    { freqHz: 7_038_600, label: '40m · 7.0386' },
    { freqHz: 10_138_700, label: '30m · 10.1387' },
    { freqHz: 14_095_600, label: '20m · 14.0956' },
    { freqHz: 18_104_600, label: '17m · 18.1046' },
    { freqHz: 21_094_600, label: '15m · 21.0946' },
    { freqHz: 28_124_600, label: '10m · 28.1246' },
    { freqHz: 144_489_000, label: '2m · 144.489' },
  ],
  JS8: [
    { freqHz: 3_578_000, label: '80m · 3.578' },
    { freqHz: 7_078_000, label: '40m · 7.078' },
    { freqHz: 10_130_000, label: '30m · 10.130' },
    { freqHz: 14_078_000, label: '20m · 14.078' },
    { freqHz: 21_078_000, label: '15m · 21.078' },
    { freqHz: 28_078_000, label: '10m · 28.078' },
  ],
};

const ACARS_VHF_CHANNELS: { freqHz: number; label: string; region: string }[] = [
  { freqHz: 131_550_000, label: '131.550', region: 'Primaire NA/Atl.' },
  { freqHz: 131_525_000, label: '131.525', region: 'Atlantique / EU' },
  { freqHz: 131_725_000, label: '131.725', region: 'Europe Primaire' },
  { freqHz: 131_475_000, label: '131.475', region: 'Air Canada / NA' },
  { freqHz: 131_450_000, label: '131.450', region: 'Canada / Pacifique' },
  { freqHz: 130_450_000, label: '130.450', region: 'Amérique Nord' },
  { freqHz: 130_025_000, label: '130.025', region: 'Amérique Nord Sec.' },
  { freqHz: 129_125_000, label: '129.125', region: 'USA / Atlantique' },
  { freqHz: 131_825_000, label: '131.825', region: 'Europe / SITA' },
  { freqHz: 136_750_000, label: '136.750', region: 'USA / ARINC' },
];

const VDL2_VHF_CHANNELS: { freqHz: number; label: string; region: string }[] = [
  { freqHz: 136_975_000, label: '136.975', region: 'CSC Primaire Mondial' },
  { freqHz: 136_925_000, label: '136.925', region: 'ARINC / Amérique Nord' },
  { freqHz: 136_900_000, label: '136.900', region: 'ARINC / SITA Sec.' },
  { freqHz: 136_875_000, label: '136.875', region: 'SITA Europe / Atl.' },
  { freqHz: 136_775_000, label: '136.775', region: 'SITA Europe' },
  { freqHz: 136_725_000, label: '136.725', region: 'SITA / ARINC Sec.' },
];

const DSC_WATCH_CHANNELS: { freqHz: number; label: string; region: string }[] = [
  { freqHz: 156_525_000, label: '156.525 (Ch 70)', region: 'VHF Canal 70 ASN · 1200 Bd' },
  { freqHz: 2_187_500, label: '2187.5 kHz', region: 'HF Détresse MF 2 MHz · 100 Bd' },
  { freqHz: 4_207_500, label: '4207.5 kHz', region: 'HF ASN 4 MHz · 100 Bd' },
  { freqHz: 6_312_000, label: '6312.0 kHz', region: 'HF ASN 6 MHz · 100 Bd' },
  { freqHz: 8_414_500, label: '8414.5 kHz', region: 'HF ASN 8 MHz Primaire · 100 Bd' },
  { freqHz: 12_577_000, label: '12577.0 kHz', region: 'HF ASN 12 MHz · 100 Bd' },
  { freqHz: 16_804_500, label: '16804.5 kHz', region: 'HF ASN 16 MHz · 100 Bd' },
];

export function DecoderPanel({
  mode,
  tuneFreqHz,
  onSelectMode,
  aircraft,
  aprsPackets,
  aisVessels,
  ookFrames,
  morseText,
  morseWpm,
  morseToneActive,
  rttyText,
  rttyConfig,
  rttyTelemetry,
  rttyCarrierLocked,
  rttyAutoNotice,
  onUpdateRttyConfig,
  onAutoAlignRtty,
  onAutoDetectRtty,
  kbdText,
  kbdLockedHz,
  kbdSnrDb,
  hellColumns,
  hellCarrierLocked,
  sstvLines,
  sstvTotalLines,
  sstvToneHz,
  sstvState,
  sstvStartLabel,
  sstvAutoTrigger,
  onToggleSstvAutoTrigger,
  onForceSstvStart,
  onRearmSstv,
  aptLines,
  aptTotalLines,
  aptState,
  aptStartLabel,
  aptAutoTrigger,
  onToggleAptAutoTrigger,
  onForceAptStart,
  onRearmApt,
  digitalMessages,
  digitalDecoding = false,
  isDemoSource = false,
  onTestWsprDemo,
  subBandDb,
  slotProgress,
  periodSec,
  rosMessages,
  rosBaudSetting,
  rosDetectedBaud,
  rosHopCount,
  onChangeRosBaud,
  satState,
  onToggleSatAutoTrigger,
  onForceSatStart,
  onRearmSat,
  scopeTelemetry,
  pocsagBaud,
  onChangePocsagBaud,
  acarsMessages,
  showAcarsCrcErrors = false,
  onToggleShowAcarsCrcErrors,
  onExportAcarsWav,
  sondes,
  dscMessages,
  pagerMessages,
  dvFrames,
  utilityFrames,
  wefaxLines,
  wefaxWidth,
  wefaxTotalLines,
  wefaxToneHz,
  wefaxLpm,
  wefaxState,
  wefaxStartLabel,
  wefaxAutoTrigger,
  onToggleWefaxAutoTrigger,
  onForceWefaxStart,
  onRearmWefax,
  onChangeWefaxLpm,
  onClearDecoder,
  onOpenSatTracker,
  chuState = null,
  ibpState = null,
  mfskState = null,
  fsqState = null,
  rdsState = null,
  ndbState = null,
  loraState = null,
  onChangeMfskCenterHz,
  onChangeFsqCenterHz,
  onChangeFsqBaud,
  wwvbState = null,
  sitorState = null,
  throbState = null,
  ctcssState = null,
  onChangeWwvbProto,
  onChangeSitorCenterHz,
  onToggleSitorReverse,
  onChangeThrobCenterHz,
  onChangeThrobSpeed,
}: DecoderPanelProps) {
  const [mapLayout, setMapLayout] = useState<'both' | 'map' | 'list'>('both');
  const [focusCoord, setFocusCoord] = useState<{ lat: number; lon: number } | null>(null);

  const isRttyMode = mode === 'RTTY' || mode === 'JTTY';
  const isDigitalSlotMode =
    mode === 'FT8' ||
    mode === 'FT4' ||
    mode === 'FT2' ||
    mode === 'JS8' ||
    mode === 'WSPR' ||
    mode === 'JT65' ||
    mode === 'JT9' ||
    mode === 'FST4' ||
    mode === 'Q65';
  const isKbdHfMode =
    mode === 'PSK31' ||
    mode === 'PSK63' ||
    mode === 'PSK125' ||
    mode === 'OLIVIA' ||
    mode === 'CONTESTIA' ||
    mode === 'DOMINOEX' ||
    mode === 'THOR' ||
    mode === 'MT63';
  const isAviationTextMode = mode === 'ACARS' || mode === 'VDL2' || mode === 'HFDL';
  const isMaritimeDscMode = mode === 'DSC' || mode === 'INMARSAT';
  const isDigitalVoiceMode =
    mode === 'DMR' ||
    mode === 'DSTAR' ||
    mode === 'C4FM' ||
    mode === 'FREEDV' ||
    mode === 'M17' ||
    mode === 'TETRA' ||
    mode === 'P25' ||
    mode === 'NXDN';
  const isPagerMode = mode === 'POCSAG' || mode === 'FLEX';
  const isSatelliteMode = mode === 'LRPT' || mode === 'HRPT' || mode === 'IRIDIUM';
  const isUtilityMode =
    mode === 'VARA' ||
    mode === 'PACTOR' ||
    mode === 'ARDOP' ||
    mode === 'WINMOR' ||
    mode === 'STANAG' ||
    mode === 'ALE' ||
    mode === 'DAB' ||
    mode === 'DRM';
  const isIsmMode = mode === 'OOK433' || mode === 'TPMS' || mode === 'AMR';
  const isAnalogVoice =
    mode === 'WFM' || mode === 'NFM' || mode === 'AM' || mode === 'USB' || mode === 'LSB';
  const supportsMap =
    mode === 'AIS' ||
    mode === 'ADSB' ||
    mode === 'UAT' ||
    mode === 'FLARM' ||
    mode === 'APRS' ||
    mode === 'RADIOSONDE';

  const isQuickListed = QUICK_DECODERS.some((q) => q.id === mode);

  return (
    <section className="border border-slate-800/90 rounded-lg bg-[#0B0E17] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-800/80 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-200">
              Décodeurs
            </span>
            {!isQuickListed && !isAnalogVoice && (
              <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                {mode}
              </span>
            )}
            {isAnalogVoice && (
              <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
                {mode}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {supportsMap && (
              <div className="flex items-center gap-1 p-0.5 rounded bg-[#07090E] border border-slate-800">
                <button
                  type="button"
                  onClick={() => setMapLayout('both')}
                  className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    mapLayout === 'both' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Carte + Liste
                </button>
                <button
                  type="button"
                  onClick={() => setMapLayout('map')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    mapLayout === 'map' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <MapIcon className="w-3 h-3" />
                  Carte
                </button>
                <button
                  type="button"
                  onClick={() => setMapLayout('list')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    mapLayout === 'list' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <List className="w-3 h-3" />
                  Liste
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClearDecoder}
              title="Effacer la fenêtre de réception"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-700 bg-[#07090E] text-xs font-medium text-slate-200 hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-200 transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Effacer
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_DECODERS.map((item) => {
            const isActive = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectMode(item.id, item.freq)}
                className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'bg-[#07090E] text-slate-400 border border-slate-800 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="p-4">
        {mode === 'WEFAX' && (
          <WefaxViewer
            lines={wefaxLines}
            width={wefaxWidth}
            totalLines={wefaxTotalLines}
            toneHz={wefaxToneHz}
            lpm={wefaxLpm}
            state={wefaxState}
            startSignalLabel={wefaxStartLabel}
            autoTrigger={wefaxAutoTrigger}
            onToggleAutoTrigger={onToggleWefaxAutoTrigger}
            onForceStart={onForceWefaxStart}
            onRearm={onRearmWefax}
            onChangeLpm={onChangeWefaxLpm}
            onClear={onClearDecoder}
          />
        )}

        {mode === 'APT' && (
          <MonoRasterViewer
            title="NOAA APT Satellite Météo 137 MHz (Sous-porteuse 2400 Hz)"
            lines={aptLines}
            width={640}
            totalLines={aptTotalLines}
            filename="fp81301-noaa-apt.png"
            state={aptState}
            startSignalLabel={aptStartLabel}
            autoTrigger={aptAutoTrigger}
            onToggleAutoTrigger={onToggleAptAutoTrigger}
            onForceStart={onForceAptStart}
            onRearm={onRearmApt}
            onOpenPassTracker={onOpenSatTracker}
          />
        )}

        {mode === 'SSTV' && (
          <SstvRasterViewer
            lines={sstvLines}
            totalLines={sstvTotalLines}
            toneHz={sstvToneHz}
            state={sstvState}
            startSignalLabel={sstvStartLabel}
            autoTrigger={sstvAutoTrigger}
            onToggleAutoTrigger={onToggleSstvAutoTrigger}
            onForceStart={onForceSstvStart}
            onRearm={onRearmSstv}
          />
        )}

        {mode === 'HELL' && (
          <HellRasterViewer columns={hellColumns} carrierLocked={hellCarrierLocked} />
        )}

        {supportsMap && (
          <div
            className={`grid gap-4 ${
              mapLayout === 'both' ? 'grid-cols-1 xl:grid-cols-12' : 'grid-cols-1'
            }`}
          >
            {mapLayout !== 'list' && (
              <div className={mapLayout === 'both' ? 'xl:col-span-6' : ''}>
                <SignalMap
                  vessels={mode === 'AIS' ? aisVessels : []}
                  aircraft={
                    mode === 'ADSB' || mode === 'UAT' || mode === 'FLARM'
                      ? aircraft
                      : []
                  }
                  aprsPackets={mode === 'APRS' ? aprsPackets : []}
                  sondes={mode === 'RADIOSONDE' ? sondes : []}
                  focusCoord={focusCoord}
                />
              </div>
            )}

            {mapLayout !== 'map' && (
              <div
                className={`${
                  mapLayout === 'both' ? 'xl:col-span-6' : ''
                } max-h-[600px] overflow-y-auto`}
              >
                {mode === 'AIS' && (
                  <>
                    {aisVessels.length === 0 ? (
                      <EmptyDecoder
                        icon={<Ship className="w-5 h-5 text-cyan-400" />}
                        title="En attente de balises maritimes AIS (161.975 / 162.025 MHz)"
                        subtitle="Centré sur Saint-Pierre-et-Miquelon (GN16vs). Cliquez sur un navire pour centrer la carte."
                      />
                    ) : (
                      <table className="w-full text-left text-xs font-mono tabular-nums">
                        <thead className="text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-1.5 pr-3 font-medium">MMSI</th>
                            <th className="py-1.5 pr-3 font-medium">Navire</th>
                            <th className="py-1.5 pr-3 font-medium">Vitesse</th>
                            <th className="py-1.5 pr-3 font-medium">Cap</th>
                            <th className="py-1.5 font-medium">Position</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50 text-slate-200">
                          {aisVessels.map((v) => (
                            <tr
                              key={v.mmsi}
                              onClick={() => setFocusCoord({ lat: v.lat, lon: v.lon })}
                              className="hover:bg-slate-800/40 cursor-pointer"
                            >
                              <td className="py-2 pr-3 text-cyan-300">{v.mmsi}</td>
                              <td className="py-2 pr-3">
                                <div className="font-semibold text-slate-100">{v.name}</div>
                                <div className="text-[11px] font-sans text-slate-400">{v.vesselType}</div>
                              </td>
                              <td className="py-2 pr-3">{v.speedKts} nds</td>
                              <td className="py-2 pr-3">{v.courseDeg}°</td>
                              <td className="py-2 text-slate-400">
                                {v.lat.toFixed(3)}, {v.lon.toFixed(3)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}

                {(mode === 'ADSB' || mode === 'UAT' || mode === 'FLARM') && (
                  <>
                    {aircraft.length === 0 ? (
                      <EmptyDecoder
                        icon={<Plane className="w-5 h-5 text-cyan-400" />}
                        title={`En attente de trames ${mode}`}
                        subtitle="Vérifiez que votre antenne est branchée sur le port UV et placée près d'une fenêtre."
                      />
                    ) : (
                      <table className="w-full text-left text-xs font-mono tabular-nums">
                        <thead className="text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-1.5 pr-3 font-medium">ICAO</th>
                            <th className="py-1.5 pr-3 font-medium">Indicatif</th>
                            <th className="py-1.5 pr-3 font-medium">Altitude</th>
                            <th className="py-1.5 pr-3 font-medium">Position</th>
                            <th className="py-1.5 font-medium text-right">Signal</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50 text-slate-200">
                          {aircraft.map((ac) => (
                            <tr
                              key={ac.icao}
                              onClick={() => {
                                if (ac.lat !== null && ac.lon !== null) {
                                  setFocusCoord({ lat: ac.lat, lon: ac.lon });
                                }
                              }}
                              className="hover:bg-slate-800/40 cursor-pointer"
                            >
                              <td className="py-2 pr-3 text-cyan-300">{ac.icao}</td>
                              <td className="py-2 pr-3 font-semibold text-slate-100">{ac.callsign}</td>
                              <td className="py-2 pr-3">
                                {ac.altitudeFt !== null ? `${ac.altitudeFt.toLocaleString('fr-FR')} ft` : '—'}
                              </td>
                              <td className="py-2 pr-3 text-slate-400">
                                {ac.lat !== null && ac.lon !== null ? `${ac.lat}, ${ac.lon}` : '—'}
                              </td>
                              <td className="py-2 text-right text-amber-300">{ac.rssiDb} dB</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}

                {mode === 'RADIOSONDE' && (
                  <>
                    {sondes.length === 0 ? (
                      <EmptyDecoder
                        icon={<Satellite className="w-5 h-5 text-cyan-400" />}
                        title="En attente de télémétrie Ballon-Sonde (400–406 MHz)"
                        subtitle="Décode les trames GPS, altitude, température et pression des radiosondes météo."
                      />
                    ) : (
                      <table className="w-full text-left text-xs font-mono tabular-nums">
                        <thead className="text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-1.5 pr-3 font-medium">Sonde</th>
                            <th className="py-1.5 pr-3 font-medium">Altitude</th>
                            <th className="py-1.5 pr-3 font-medium">Temp / Press</th>
                            <th className="py-1.5 pr-3 font-medium">Vent</th>
                            <th className="py-1.5 font-medium">GPS</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/50 text-slate-200">
                          {sondes.map((s) => (
                            <tr
                              key={s.sondeId}
                              onClick={() => setFocusCoord({ lat: s.lat, lon: s.lon })}
                              className="hover:bg-slate-800/40 cursor-pointer"
                            >
                              <td className="py-2 pr-3">
                                <div className="text-rose-300 font-semibold">{s.sondeId}</div>
                                <div className="text-[11px] font-sans text-slate-400">{s.type}</div>
                              </td>
                              <td className="py-2 pr-3">{s.altitudeM.toLocaleString('fr-FR')} m</td>
                              <td className="py-2 pr-3">{s.tempC} °C · {s.pressureHpa} hPa</td>
                              <td className="py-2 pr-3">{s.windKts} nds</td>
                              <td className="py-2 text-slate-400">{s.lat}, {s.lon}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}

                {mode === 'APRS' && (
                  <>
                    {aprsPackets.length === 0 ? (
                      <EmptyDecoder
                        icon={<Terminal className="w-5 h-5 text-cyan-400" />}
                        title="En attente de paquets AX.25 AFSK 1200 baud (144.390 / 145.825 MHz)"
                        subtitle="Décode automatiquement les trames Bell 202 radioamateurs & ISS (antenne sur le port UV)."
                      />
                    ) : (
                      <div className="space-y-2">
                        {aprsPackets.map((p) => (
                          <div
                            key={p.id}
                            onClick={() => {
                              if (p.lat !== undefined && p.lon !== undefined) {
                                setFocusCoord({ lat: p.lat, lon: p.lon });
                              }
                            }}
                            className="p-2.5 rounded bg-[#07090E] border border-slate-800/80 text-xs font-mono cursor-pointer hover:border-cyan-500/40"
                          >
                            <div className="flex flex-wrap items-center gap-2 text-slate-400">
                              <span className="text-slate-500">{p.timestamp}</span>
                              <span aria-hidden="true">·</span>
                              <span className="text-cyan-300 font-semibold">{p.source}</span>
                              <span>→</span>
                              <span className="text-slate-200">{p.destination}</span>
                              <span className="ml-auto text-slate-500">{p.rssiDb} dBFS</span>
                            </div>
                            <div className="mt-1 text-slate-200 break-all">{p.payload}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {isRttyMode && (
          <RttyDecoderView
            mode={mode}
            text={rttyText}
            config={rttyConfig}
            telemetry={rttyTelemetry}
            carrierLocked={rttyCarrierLocked}
            autoNotice={rttyAutoNotice ?? null}
            onUpdateConfig={onUpdateRttyConfig}
            onAutoAlign={onAutoAlignRtty}
            onAutoDetect={onAutoDetectRtty}
          />
        )}

        {isKbdHfMode && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-slate-400">
              <MessageSquare className="w-4 h-4 text-cyan-400" />
              <span className="text-slate-200 font-sans font-semibold">
                Mode Clavier HF {mode} (Varicode / MFSK)
              </span>
              <span aria-hidden="true">·</span>
              <span>Porteuse verrouillée : <strong className="text-cyan-300">{kbdLockedHz} Hz</strong></span>
              <span aria-hidden="true">·</span>
              <span>SNR : <strong className="text-amber-300">+{kbdSnrDb} dB</strong></span>
            </div>
            <LiveScopeStrip scope={scopeTelemetry} title={`Constellation & Spectre AF ${mode}`} />
            <div className="p-3 rounded bg-[#07090E] border border-slate-800 font-mono text-sm leading-relaxed text-emerald-300 min-h-[300px] max-h-[560px] overflow-y-auto whitespace-pre-wrap">
              {kbdText || `Synchronisation ${mode} sur sous-porteuse audio en cours…`}
            </div>
          </div>
        )}

        {mode === 'ROS' && (
          <RosDecoderView
            messages={rosMessages}
            baudSetting={rosBaudSetting}
            detectedBaud={rosDetectedBaud}
            hopCount={rosHopCount}
            onChangeBaud={onChangeRosBaud}
            scope={scopeTelemetry}
          />
        )}

        {isSatelliteMode && (
          <SatelliteDecoderView
            mode={mode as 'LRPT' | 'HRPT' | 'IRIDIUM'}
            satState={satState}
            onToggleAutoTrigger={onToggleSatAutoTrigger}
            onForceStart={onForceSatStart}
            onRearm={onRearmSat}
            onOpenPassTracker={onOpenSatTracker}
          />
        )}

        {isDigitalSlotMode && (
          <div className="space-y-4">
            {WEAK_SIGNAL_BAND_CHANNELS[mode] && (
              <div className="flex flex-wrap items-center gap-1.5 bg-[#07090E] border border-slate-800/80 rounded-md p-2">
                <span className="text-[11px] font-medium text-slate-400 mr-1">
                  Fréquences {mode} :
                </span>
                {WEAK_SIGNAL_BAND_CHANNELS[mode].map((ch) => {
                  const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - ch.freqHz) < 1500;
                  return (
                    <button
                      key={ch.freqHz}
                      type="button"
                      onClick={() => onSelectMode(mode, ch.freqHz)}
                      className={`px-2 py-1 rounded text-[11px] font-mono transition-colors border ${
                        active
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 font-semibold'
                          : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200'
                      }`}
                    >
                      {ch.label}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-mono text-slate-300">
                <Activity className="w-4 h-4 text-cyan-400" />
                <span className="font-semibold text-cyan-300">{mode}</span>
                {mode === 'FT8' || mode === 'FT4' || mode === 'WSPR' ? (
                  <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-emerald-500/15 border-emerald-500/40 text-emerald-300">
                    {digitalDecoding ? 'DÉCODAGE EN COURS…' : 'DÉCODEUR NATIF ACTIF'}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-amber-500/10 border-amber-500/35 text-amber-300">
                    MONITEUR SPECTRAL
                  </span>
                )}
                <span aria-hidden="true">·</span>
                <span>Cycle UTC {periodSec}s</span>
                <span aria-hidden="true">·</span>
                <span>Sous-bande audio 200 – 3 000 Hz USB</span>
              </div>
              <div className="flex items-center gap-2.5">
                {mode === 'WSPR' && isDemoSource && onTestWsprDemo && (
                  <button
                    type="button"
                    onClick={onTestWsprDemo}
                    className="px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25 text-[11px] font-medium"
                  >
                    Tester trame WSPR
                  </button>
                )}
                <div className="flex items-center gap-2 w-48">
                  <span className="text-[11px] font-mono tabular-nums text-slate-400 w-10 text-right">
                    {Math.round(slotProgress * 100)}%
                  </span>
                  <div className="flex-1 h-2 rounded bg-[#07090E] border border-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-cyan-400 transition-all duration-100"
                      style={{ width: `${Math.min(100, Math.max(0, slotProgress * 100))}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="p-3 rounded bg-[#07090E] border border-slate-800 space-y-1.5">
              <div className="flex items-end gap-[2px] h-14">
                {Array.from({ length: 60 }, (_, idx) => {
                  const db = subBandDb ? subBandDb[idx] : -95;
                  const pct = Math.max(4, Math.min(100, ((db + 85) / 60) * 100));
                  const hot = db > -56;
                  return (
                    <div
                      key={idx}
                      title={`${200 + idx * 50} Hz : ${db.toFixed(0)} dB`}
                      className={`flex-1 rounded-t-sm transition-all duration-75 ${
                        hot ? 'bg-amber-400' : 'bg-cyan-500/45'
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-slate-500">
                <span>200 Hz</span>
                <span>1000 Hz</span>
                <span>1800 Hz</span>
                <span>2600 Hz</span>
                <span>3200 Hz</span>
              </div>
            </div>

            {digitalMessages.length === 0 ? (
              <EmptyDecoder
                icon={<Radio className="w-5 h-5 text-cyan-400" />}
                title={
                  mode === 'FT8' || mode === 'FT4' || mode === 'WSPR'
                    ? `Décodeur ${mode} natif en écoute (cycle UTC ${periodSec}s)`
                    : `Moniteur spectral ${mode} (cycle UTC ${periodSec}s)`
                }
                subtitle={
                  mode === 'FT8' || mode === 'FT4'
                    ? `Collecte la sous-bande USB 200–3 000 Hz et décode automatiquement toutes les trames ${mode} (Costas + LDPC) à la fin de chaque cycle de ${periodSec}s, sans logiciel externe.`
                    : mode === 'WSPR'
                    ? `Collecte la fenêtre UTC de 2 minutes paires (1400–1600 Hz) et exécute le décodeur séquentiel Fano K=32 (sans logiciel externe). Restant : ~${Math.max(1, Math.round(periodSec * (1 - slotProgress)))}s.`
                    : `Surveille l'activité des porteuses étroites sur 200–3 200 Hz. Le décodage natif complet sans câble virtuel est intégré pour FT8, FT4 et WSPR (${mode} n'a pas encore de codec FEC intégré ici).`
                }
              />
            ) : (
              <div className="min-h-[300px] max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">UTC</th>
                      <th className="py-1.5 pr-3 font-medium">Mode</th>
                      <th className="py-1.5 pr-3 font-medium">SNR</th>
                      <th className="py-1.5 pr-3 font-medium">DT</th>
                      <th className="py-1.5 pr-3 font-medium">Audio</th>
                      <th className="py-1.5 pr-3 font-medium">Message</th>
                      <th className="py-1.5 pr-3 font-medium">Pays</th>
                      <th className="py-1.5 font-medium text-right">Distance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {digitalMessages.map((msg) => (
                      <tr key={msg.id} className="hover:bg-slate-800/35">
                        <td className="py-1.5 pr-3 text-slate-400">{msg.utc}</td>
                        <td className="py-1.5 pr-3 text-cyan-300">{msg.mode}</td>
                        <td className="py-1.5 pr-3 text-amber-300">
                          {msg.snrDb >= 0 ? `+${msg.snrDb}` : msg.snrDb} dB
                        </td>
                        <td className="py-1.5 pr-3 text-slate-400">{msg.dtSec.toFixed(1)}s</td>
                        <td className="py-1.5 pr-3 text-slate-300">{msg.audioFreqHz} Hz</td>
                        <td className="py-1.5 pr-3 font-semibold text-emerald-300">{msg.message}</td>
                        <td className="py-1.5 pr-3 text-slate-200">{msg.country ?? '—'}</td>
                        <td
                          className={`py-1.5 text-right whitespace-nowrap ${
                            msg.distanceKm !== undefined
                              ? msg.distanceExact
                                ? 'text-cyan-300'
                                : 'text-slate-400'
                              : 'text-slate-500'
                          }`}
                          title={
                            msg.distanceKm !== undefined
                              ? msg.distanceExact && msg.dxGrid
                                ? `Distance exacte depuis ${STATION_QTH.locator} vers ${msg.dxGrid}`
                                : 'Distance estimée d’après le préfixe DXCC'
                              : undefined
                          }
                        >
                          {msg.distanceKm !== undefined
                            ? `${msg.distanceExact ? '' : '~'}${msg.distanceKm.toLocaleString('fr-FR')} km`
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isAviationTextMode && (
          <div className="space-y-3">
            {mode === 'ACARS' && (() => {
              const chStatusMap = new Map(
                (scopeTelemetry?.acarsChannels ?? []).map((s) => [s.freqHz, s])
              );
              const activeMultiCount = (scopeTelemetry?.acarsChannels ?? []).filter(
                (s) => s.active
              ).length;
              const hasTelemetry = (scopeTelemetry?.acarsChannels?.length ?? 0) > 0;
              return (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 bg-[#07090E] border border-slate-800/80 rounded-md p-2">
                    <span className="text-[11px] font-medium text-slate-400 mr-1">
                      Canaux ACARS VHF{activeMultiCount > 1 ? ` · ${activeMultiCount} simultanés` : ''} :
                    </span>
                    {ACARS_VHF_CHANNELS.map((ch) => {
                      const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - ch.freqHz) < 2000;
                      const st = chStatusMap.get(ch.freqHz);
                      const isListening = Boolean(st?.active && !active);
                      const outOfBand = hasTelemetry && !active && !isListening;
                      const count = st?.count ?? 0;
                      return (
                        <button
                          key={ch.freqHz}
                          type="button"
                          onClick={() => onSelectMode('ACARS', ch.freqHz)}
                          title={
                            isListening
                              ? `${ch.region} — écoute simultanée active${count > 0 ? ` (${count} trame${count > 1 ? 's' : ''})` : ''}`
                              : outOfBand
                              ? `${ch.region} — hors bande SDR actuelle (cliquez pour vous caler dessus ou utilisez 131.500 / 2.05 MSPS)`
                              : ch.region
                          }
                          className={`px-2 py-1 rounded text-[11px] font-mono transition-colors border inline-flex items-center gap-1.5 ${
                            active
                              ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 font-semibold'
                              : isListening
                              ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200 hover:border-cyan-400'
                              : outOfBand
                              ? 'bg-[#0B0E17] border-slate-800/70 text-slate-500 opacity-60 hover:opacity-100 hover:border-cyan-500/50 hover:text-cyan-200'
                              : 'bg-[#0E131D] border-slate-800 text-slate-400 hover:border-cyan-500/50 hover:text-cyan-200'
                          }`}
                        >
                          {(active || isListening) && (
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                st?.locked
                                  ? 'bg-emerald-400'
                                  : st?.carrierActive && !active
                                  ? 'bg-amber-400 animate-pulse'
                                  : active
                                  ? 'bg-amber-300'
                                  : 'bg-cyan-400'
                              }`}
                            />
                          )}
                          <span>{ch.label}</span>
                          {count > 0 && (
                            <span className="text-[10px] font-semibold text-emerald-300">
                              {count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {hasTelemetry && activeMultiCount === 0 && (
                    <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-1.5">
                      Aucun canal ACARS ne se trouve dans la bande SDR actuelle. Cliquez sur{' '}
                      <strong className="font-mono">131.550</strong> / <strong className="font-mono">131.725</strong>{' '}
                      ou sélectionnez le préréglage <strong className="font-mono">131.500 MHz</strong> (6 canaux dès 1,02 MSPS).
                    </div>
                  )}
                  {(() => {
                    const diag = scopeTelemetry?.acarsDiag;
                    const syncActive = Boolean(diag?.syncActive);
                    const prekeyActive = Boolean(diag?.prekeyActive);
                    const clockLocked = Boolean(diag?.clockLocked);
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#07090E] border border-slate-800/80 rounded-md px-3 py-2 text-[11px] font-mono">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                syncActive
                                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                                  : prekeyActive
                                  ? 'bg-amber-400 animate-pulse'
                                  : 'bg-slate-600'
                              }`}
                            />
                            <span className={syncActive ? 'text-emerald-300 font-semibold' : prekeyActive ? 'text-amber-300' : 'text-slate-400'}>
                              Synchro préambule détectée : {diag?.syncCount ?? 0}
                            </span>
                            {diag?.lastSyncType ? (
                              <span className="text-slate-500">({diag.lastSyncType})</span>
                            ) : null}
                          </span>
                          <span className="text-slate-700">|</span>
                          <span className={prekeyActive ? 'text-amber-300' : 'text-slate-400'}>
                            Pré-clé 2400 Hz : {diag?.prekeyCount ?? 0}
                          </span>
                          <span className="text-slate-700">|</span>
                          <span className={clockLocked ? 'text-cyan-300' : 'text-slate-500'}>
                            Horloge 2400 Hz {clockLocked ? 'LOCK' : 'attente'}
                            {diag && Math.abs(diag.carrierSkewHz) >= 2
                              ? ` (${diag.carrierSkewHz >= 0 ? '+' : ''}${diag.carrierSkewHz} Hz)`
                              : ''}
                          </span>
                          <span className="text-slate-700">|</span>
                          <span className="text-emerald-400">CRC OK : {diag?.crcOkCount ?? 0}</span>
                          <span className={diag && diag.crcErrorCount > 0 ? 'text-rose-400' : 'text-slate-500'}>
                            CRC ERR : {diag?.crcErrorCount ?? 0}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5">
                          {onExportAcarsWav && diag && diag.crcErrorCount > 0 && diag.crcOkCount === 0 && (
                            <button
                              type="button"
                              onClick={onExportAcarsWav}
                              title="Télécharger l'extrait audio (1,2 s) de la dernière trame en erreur CRC"
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 font-sans text-[11px] cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              <span>WAV err.</span>
                            </button>
                          )}
                          {onToggleShowAcarsCrcErrors && (
                            <label className="inline-flex items-center gap-1.5 font-sans text-[11px] text-slate-300 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={showAcarsCrcErrors}
                                onChange={onToggleShowAcarsCrcErrors}
                                className="accent-amber-400 rounded cursor-pointer"
                              />
                              <span>Afficher les trames même avec erreur CRC</span>
                            </label>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })()}
            {mode === 'VDL2' && (() => {
              const chStatusMap = new Map(
                (scopeTelemetry?.acarsChannels ?? []).map((s) => [s.freqHz, s])
              );
              const activeMultiCount = (scopeTelemetry?.acarsChannels ?? []).filter(
                (s) => s.active
              ).length;
              return (
                <div className="flex flex-wrap items-center gap-1.5 bg-[#07090E] border border-slate-800/80 rounded-md p-2">
                  <span className="text-[11px] font-medium text-slate-400 mr-1">
                    Canaux VDL Mode 2{activeMultiCount > 1 ? ` · ${activeMultiCount} simultanés` : ' (25 kHz)'} :
                  </span>
                  {VDL2_VHF_CHANNELS.map((ch) => {
                    const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - ch.freqHz) < 2000;
                    const st = chStatusMap.get(ch.freqHz);
                    const isListening = Boolean(st?.active && !active);
                    const count = st?.count ?? 0;
                    return (
                      <button
                        key={ch.freqHz}
                        type="button"
                        onClick={() => onSelectMode('VDL2', ch.freqHz)}
                        title={
                          isListening
                            ? `${ch.region} — écoute simultanée active${count > 0 ? ` (${count} trame${count > 1 ? 's' : ''})` : ''}`
                            : ch.region
                        }
                        className={`px-2 py-1 rounded text-[11px] font-mono transition-colors border inline-flex items-center gap-1.5 ${
                          active
                            ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 font-semibold'
                            : isListening
                            ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200 hover:border-cyan-400'
                            : 'bg-[#0E131D] border-slate-800 text-slate-400 hover:border-cyan-500/50 hover:text-cyan-200'
                        }`}
                      >
                        {(active || isListening) && (
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              st?.locked
                                ? 'bg-emerald-400'
                                : active
                                ? 'bg-amber-300'
                                : 'bg-cyan-400'
                            }`}
                          />
                        )}
                        <span>{ch.label}</span>
                        {count > 0 && (
                          <span className="text-[10px] font-semibold text-emerald-300">
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })()}
            <LiveScopeStrip
              scope={scopeTelemetry}
              title={`Démodulateur ${mode} (${
                mode === 'ACARS'
                  ? 'MSK 1200/2400 Hz · ARINC 618'
                  : mode === 'VDL2'
                  ? '31.5 kbps D8PSK · RS(255,249) · AVLC / CRC-16'
                  : 'PSK'
              })`}
            />
            {acarsMessages.length === 0 ? (
              <EmptyDecoder
                icon={<Plane className="w-5 h-5 text-cyan-400" />}
                title={`Récepteur ${mode} Aviation en écoute (${tuneFreqHz ? `${(tuneFreqHz / 1e6).toFixed(3)} MHz` : 'VHF'})`}
                subtitle={
                  mode === 'VDL2'
                    ? 'Veille simultanément les 6 canaux ICAO VDL Mode 2 présents dans la bande SDR (136.725–136.975 MHz, 31.5 kbps D8PSK, RS(255,249), CRC-16/X-25) : trames AVLC, XID stations sol et ACARS-over-AVLC.'
                    : 'Décode simultanément tous les canaux ARINC 618 présents dans la bande SDR (2400 bps MSK, validation CRC-16) : immatriculation, vol, météo ATIS et positions.'
                }
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Vol / Immat</th>
                      <th className="py-1.5 pr-3 font-medium">Label</th>
                      <th className="py-1.5 pr-3 font-medium">Canal</th>
                      <th className="py-1.5 pr-3 font-medium">CRC</th>
                      <th className="py-1.5 font-medium">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {acarsMessages.map((m) => {
                      const info = formatAcarsReadable(m);
                      return (
                        <tr key={m.id} className={m.crcOk === false ? 'opacity-80 bg-rose-500/5' : undefined}>
                          <td className="py-1.5 pr-3 text-slate-400 align-top whitespace-nowrap">{m.timestamp}</td>
                          <td className="py-1.5 pr-3 text-cyan-300 font-semibold align-top whitespace-nowrap">{m.flight} ({m.tail})</td>
                          <td className="py-1.5 pr-3 text-amber-300 align-top whitespace-nowrap" title={info.labelName}>
                            {info.labelDisplay}
                          </td>
                          <td className="py-1.5 pr-3 text-slate-400 align-top whitespace-nowrap">{m.freqInfo}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap align-top">
                            {m.crcOk === false ? (
                              <span
                                title={m.crcExpected && m.crcActual ? `Attendu ${m.crcExpected} / Calculé ${m.crcActual}` : 'Erreur CRC-16'}
                                className="text-[10px] font-semibold text-rose-300 bg-rose-500/15 border border-rose-500/35 px-1.5 py-0.5 rounded"
                              >
                                [CRC ERR]
                              </span>
                            ) : m.repaired ? (
                              <span className="text-[10px] font-semibold text-amber-300 bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 rounded">
                                [CRC OK · RÉP]
                              </span>
                            ) : (
                              <span className="text-[10px] font-semibold text-emerald-300">[CRC OK]</span>
                            )}
                          </td>
                          <td className="py-1.5 align-top">
                            {info.summary ? (
                              <div className="space-y-0.5">
                                <div className="text-slate-100 font-sans text-[12px] leading-snug">
                                  {info.tag && (
                                    <span className="mr-1.5 inline-block text-[10px] font-mono font-semibold text-cyan-200 bg-cyan-500/15 border border-cyan-500/35 px-1.5 py-0.5 rounded align-middle">
                                      {info.tag}
                                    </span>
                                  )}
                                  {info.summary}
                                </div>
                                <div className="text-[10px] text-slate-500 font-mono break-all whitespace-pre-wrap">
                                  {m.text}
                                </div>
                              </div>
                            ) : (
                              <div className={`break-all whitespace-pre-wrap ${m.crcOk === false ? 'text-rose-200' : 'text-emerald-300'}`}>
                                {m.text}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isMaritimeDscMode && (
          <div className="space-y-3">
            {mode === 'DSC' && (
              <div className="flex flex-wrap items-center gap-1.5 bg-[#07090E] border border-slate-800/80 rounded-md p-2">
                <span className="text-[11px] font-medium text-slate-400 mr-1">
                  Canaux DSC / ASN :
                </span>
                {DSC_WATCH_CHANNELS.map((ch) => {
                  const active = tuneFreqHz !== undefined && Math.abs(tuneFreqHz - ch.freqHz) < 2000;
                  return (
                    <button
                      key={ch.freqHz}
                      type="button"
                      onClick={() => onSelectMode('DSC', ch.freqHz)}
                      title={ch.region}
                      className={`px-2 py-1 rounded text-[11px] font-mono transition-colors border ${
                        active
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 font-semibold'
                          : 'bg-[#0E131D] border-slate-800 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200'
                      }`}
                    >
                      {ch.label}
                    </button>
                  );
                })}
              </div>
            )}
            <LiveScopeStrip
              scope={scopeTelemetry}
              title={`Démodulateur Maritime ${mode} (${
                mode === 'INMARSAT'
                  ? 'BPSK 1200 bps EGC'
                  : tuneFreqHz !== undefined && tuneFreqHz < 30_000_000
                  ? 'F1B 100 Bd HF ±85 Hz'
                  : 'AFSK 1200 Bd · 1300/2100 Hz ITU-R M.493'
              })`}
            />
            {dscMessages.length === 0 ? (
              <EmptyDecoder
                icon={<Ship className="w-5 h-5 text-cyan-400" />}
                title={`Veille Maritime ${mode === 'INMARSAT' ? 'GMDSS / Inmarsat SafetyNET' : 'DSC / ASN (Canal 70 & HF)'}`}
                subtitle="En attente de rafales ITU-R M.493 valides (1300/2100 Hz VHF ou 100 Bd HF) avec contrôle ECC — les trames sont ponctuelles (quelques appels par heure sur Ch 70)."
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Station / MMSI</th>
                      <th className="py-1.5 pr-3 font-medium">Catégorie</th>
                      <th className="py-1.5 pr-3 font-medium">Format</th>
                      <th className="py-1.5 font-medium">Contenu / Canal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {dscMessages.map((d) => (
                      <tr key={d.id}>
                        <td className="py-1.5 pr-3 text-slate-400">{d.timestamp}</td>
                        <td className="py-1.5 pr-3 text-cyan-300">{d.mmsi}</td>
                        <td className="py-1.5 pr-3 text-amber-300">{d.category}</td>
                        <td className="py-1.5 pr-3 font-sans">{d.format}</td>
                        <td className="py-1.5 text-emerald-300">{d.channelInfo}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isDigitalVoiceMode && (
          <div className="space-y-3">
            {(mode === 'TETRA' || mode === 'P25' || mode === 'NXDN') && (
              <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/30 flex items-center gap-2.5 text-xs text-amber-200">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  L&apos;écoute de réseaux professionnels ou chiffrés est soumise à la législation locale. Seuls les en-têtes de synchronisation en clair sont inspectés.
                </span>
              </div>
            )}
            {mode === 'NXDN' && scopeTelemetry?.nxdnDiag && (() => {
              const d = scopeTelemetry.nxdnDiag;
              const fswActive = d.msSinceLastFsw !== null && d.msSinceLastFsw < 2000;
              return (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 rounded bg-[#07090E] border border-slate-800/80 text-[11px] font-mono tabular-nums">
                  <span className={fswActive ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    {fswActive ? '●' : '○'} Synchro FSW (0xCDF59) : {d.fswCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className={d.lichOkCount > 0 ? 'text-cyan-300' : 'text-slate-400'}>
                    LICH OK : {d.lichOkCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className={d.crcOkCount > 0 ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    CRC OK : {d.crcOkCount}
                  </span>
                  <span className={d.crcErrCount > 0 ? 'text-rose-300' : 'text-slate-500'}>
                    CRC ERR : {d.crcErrCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className="text-amber-300">
                    RAN : {d.lastRan !== null ? d.lastRan : '--'}
                  </span>
                  {d.polarityInverted && (
                    <span className="text-amber-300 bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 rounded text-[10px]">
                      Polarité inversée
                    </span>
                  )}
                  {!fswActive && d.carrierActive && d.fswCount === 0 && (
                    <span className="text-slate-400 font-sans text-[11px]">
                      Porteuse active ({d.signalDb} dB), aucune synchro NXDN48 détectée (peut être analogique FM, DMR, NXDN96 ou décalage de fréquence).
                    </span>
                  )}
                </div>
              );
            })()}
            {mode === 'DMR' && scopeTelemetry?.dmrDiag && (() => {
              const d = scopeTelemetry.dmrDiag;
              const syncActive = d.msSinceLastSync !== null && d.msSinceLastSync < 2000;
              return (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 rounded bg-[#07090E] border border-slate-800/80 text-[11px] font-mono tabular-nums">
                  <span className={syncActive ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    {syncActive ? '●' : '○'} Synchro DMR : {d.syncCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className={d.slotTypeOkCount > 0 ? 'text-cyan-300' : 'text-slate-400'}>
                    Slot Type OK : {d.slotTypeOkCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className={d.lcOkCount > 0 ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    LC / ID OK : {d.lcOkCount}
                  </span>
                  <span className="text-slate-600">|</span>
                  <span className="text-amber-300">
                    CC : {d.lastColorCode !== null ? d.lastColorCode : '--'}
                  </span>
                  {d.polarityInverted && (
                    <span className="text-amber-300 bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 rounded text-[10px]">
                      Polarité inversée
                    </span>
                  )}
                  {!syncActive && d.carrierActive && d.syncCount === 0 && (
                    <span className="text-slate-400 font-sans text-[11px]">
                      Porteuse active ({d.signalDb} dB), aucune synchro DMR détectée (peut être FM analogique, bruit local, C4FM/D-STAR ou décalage de fréquence).
                    </span>
                  )}
                </div>
              );
            })()}
            <LiveScopeStrip scope={scopeTelemetry} title={`Diagramme d'Œil & Porteuse ${mode}`} />
            {dvFrames.length === 0 ? (
              <EmptyDecoder
                icon={<Radio className="w-5 h-5 text-cyan-400" />}
                title={
                  mode === 'NXDN'
                    ? 'Décodeur NXDN48 (6.25 kHz · 2400 sym/s 4-FSK)'
                    : mode === 'DMR'
                    ? 'Décodeur DMR Tier II (12.5 kHz · 4800 sym/s 4-FSK)'
                    : `Analyseur Voix Numérique ${mode}`
                }
                subtitle={
                  mode === 'NXDN'
                    ? 'Recherche de la synchronisation réelle FSW (0xCDF59 / inversée), décodage LICH, PN9, SACCH/FACCH1 (Viterbi + CRC-6/CRC-12), RAN, UID, GID et état clair/chiffré. Aucune fausse ligne sur simple porteuse.'
                    : mode === 'DMR'
                    ? 'Recherche des 6 synchros officielles ETSI TS 102 361 (BS/MS/DMO Voice & Data, polarité normale ou inversée), décodage Golay(20,8) Slot Type (CC + type) et BPTC(196,96) Full LC (DMR ID source & Talkgroup). Aucune fausse ligne sur simple porteuse.'
                    : "Détecte la synchronisation trame, le Talkgroup, l'ID source et le codec utilisé."
                }
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Protocole</th>
                      <th className="py-1.5 pr-3 font-medium">Sync</th>
                      <th className="py-1.5 pr-3 font-medium">ID Source</th>
                      <th className="py-1.5 pr-3 font-medium">Talkgroup</th>
                      <th className="py-1.5 font-medium">Codec / SNR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {dvFrames.map((f) => (
                      <tr key={f.id}>
                        <td className="py-1.5 pr-3 text-slate-400">{f.timestamp}</td>
                        <td className="py-1.5 pr-3 text-cyan-300 font-semibold">{f.protocol}</td>
                        <td className="py-1.5 pr-3 text-emerald-300">{f.syncStatus}</td>
                        <td className="py-1.5 pr-3">{f.sourceId}</td>
                        <td className="py-1.5 pr-3">{f.talkgroup}</td>
                        <td className="py-1.5 text-amber-300">
                          {f.codecInfo} · +{f.snrDb} dB
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isPagerMode && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
              <span className="text-slate-200 font-sans font-semibold">
                Décodeur Bipeurs {mode} (Sync 0x7CD215D8 · CAPCODE 32-bit)
              </span>
              {mode === 'POCSAG' && (
                <div className="flex items-center gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
                  {(['auto', 512, 1200, 2400] as const).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => onChangePocsagBaud(b)}
                      className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                        pocsagBaud === b
                          ? 'bg-cyan-500 text-slate-950 font-semibold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {b === 'auto' ? 'Auto' : `${b} Bd`}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <LiveScopeStrip scope={scopeTelemetry} title={`Slicer FSK ${mode}`} />
            {pagerMessages.length === 0 ? (
              <EmptyDecoder
                icon={<Terminal className="w-5 h-5 text-cyan-400" />}
                title={`Décodeur Bipeurs ${mode}`}
                subtitle="Décode les trames numériques / alphanumériques avec Capcode et débit (512 / 1200 / 2400 / 6400 bps)."
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Protocole</th>
                      <th className="py-1.5 pr-3 font-medium">Capcode</th>
                      <th className="py-1.5 pr-3 font-medium">Fonction</th>
                      <th className="py-1.5 font-medium">Message</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {pagerMessages.map((p) => (
                      <tr key={p.id}>
                        <td className="py-1.5 pr-3 text-slate-400">{p.timestamp}</td>
                        <td className="py-1.5 pr-3 text-cyan-300">{p.protocol} {p.baud}</td>
                        <td className="py-1.5 pr-3 text-amber-300">{p.capcode}</td>
                        <td className="py-1.5 pr-3 text-slate-400">{p.func}</td>
                        <td className="py-1.5 text-emerald-300">{p.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {isUtilityMode && (
          <div className="space-y-3">
            <LiveScopeStrip scope={scopeTelemetry} title={`Analyseur Spectral & Constellation ${mode}`} />
            {utilityFrames.length === 0 ? (
              <EmptyDecoder
                icon={<Activity className="w-5 h-5 text-cyan-400" />}
                title={`Analyseur ${mode}`}
                subtitle="Contrôle en temps réel de la synchronisation porteuse, bande passante, sous-porteuses OFDM/8-FSK et trames décodées."
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Mode</th>
                      <th className="py-1.5 pr-3 font-medium">Synchronisation</th>
                      <th className="py-1.5 pr-3 font-medium">Débit / BW</th>
                      <th className="py-1.5 font-medium">Analyse</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {utilityFrames.map((u) => (
                      <tr key={u.id}>
                        <td className="py-1.5 pr-3 text-slate-400">{u.timestamp}</td>
                        <td className="py-1.5 pr-3 text-cyan-300 font-semibold">{u.mode}</td>
                        <td className="py-1.5 pr-3 text-emerald-300">{u.syncState}</td>
                        <td className="py-1.5 pr-3 text-amber-300">{u.baudOrBw}</td>
                        <td className="py-1.5 text-slate-200">{u.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {mode === 'CW' && (
          <div className="space-y-3">
            <div className="flex items-center gap-4 text-xs text-slate-400 font-mono tabular-nums">
              <span>
                Vitesse estimée : <strong className="text-cyan-300">{morseWpm} MPM</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span className={morseToneActive ? 'text-amber-300' : 'text-slate-500'}>
                {morseToneActive ? '● Porteuse 700 Hz détectée' : '○ Silence'}
              </span>
            </div>
            <div className="p-3 rounded bg-[#07090E] border border-slate-800 font-mono text-sm leading-relaxed text-emerald-300 min-h-[300px] max-h-[560px] overflow-y-auto whitespace-pre-wrap">
              {morseText || 'Écoute de la tonalité Morse à 700 Hz en cours…'}
            </div>
          </div>
        )}

        {isIsmMode && (
          <div>
            {ookFrames.length === 0 ? (
              <EmptyDecoder
                icon={<Thermometer className="w-5 h-5 text-cyan-400" />}
                title={`Analyseur ISM ${mode === 'TPMS' ? 'Pression Pneus TPMS' : mode === 'AMR' ? 'Compteurs Intelligents AMR' : 'Capteurs & Domotique 433 / 868 MHz'}`}
                subtitle="433,92 / 315 MHz — Météo (LaCrosse TX141TH-Bv2/TX/IT+, Acurite, Nexus, Auriol, Prologue, Oregon v2/v3, WH2/WH1080, Bresser, Ambient) · Domotique (Chacon/DiO, EV1527) · TPMS (Schrader/GM/Opel/Jeep/Fiat/Nissan/Suzuki, Toyota/Lexus, Renault/Dacia, Citroën/Peugeot, Ford, Hyundai/Kia/Honda, BMW/Mini/Audi/VW)."
              />
            ) : (
              <div className="max-h-[600px] overflow-y-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Heure</th>
                      <th className="py-1.5 pr-3 font-medium">Protocole</th>
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">Mesure 1</th>
                      <th className="py-1.5 pr-3 font-medium">Mesure 2</th>
                      <th className="py-1.5 font-medium">Lecture en français / Trame</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-200">
                    {ookFrames.map((f) => {
                      const isUnknown = f.protocol.includes('non identifié');
                      const fmtTemp = (t: number) =>
                        `${t > 0 ? '+' : ''}${t.toFixed(1).replace('.', ',')} °C`;
                      const autoParts: string[] = [];
                      if (f.pressureKpa !== undefined) {
                        autoParts.push(
                          `Pression ${f.pressureKpa.toFixed(1).replace('.', ',')} kPa (${(f.pressureKpa * 0.145).toFixed(1).replace('.', ',')} PSI)`
                        );
                      }
                      if (f.temperatureC !== undefined) {
                        autoParts.push(`Temp. ${fmtTemp(f.temperatureC)}`);
                      }
                      if (f.humidityPct !== undefined) {
                        autoParts.push(`Humidité ${f.humidityPct} %`);
                      }
                      if (f.meterValue !== undefined) {
                        autoParts.push(`Index ${f.meterValue}`);
                      }
                      if (f.channel > 0 && !isUnknown) {
                        autoParts.push(`Canal ${f.channel}`);
                      }
                      if (f.batteryOk === true) autoParts.push('Pile OK');
                      if (f.batteryOk === false) autoParts.push('Pile faible');
                      const summaryFr = f.detail ?? (autoParts.length > 0 ? autoParts.join(' · ') : 'Trame brute');

                      return (
                        <tr key={f.id}>
                          <td className="py-1.5 pr-3 text-slate-400 align-top whitespace-nowrap">
                            {f.timestamp}
                          </td>
                          <td
                            className={`py-1.5 pr-3 font-sans align-top whitespace-nowrap ${
                              isUnknown ? 'text-slate-400' : 'text-emerald-300 font-medium'
                            }`}
                          >
                            {f.protocol}
                          </td>
                          <td className="py-1.5 pr-3 text-cyan-300 align-top whitespace-nowrap">
                            {f.deviceId}
                          </td>
                          <td className="py-1.5 pr-3 text-amber-300 align-top whitespace-nowrap">
                            {f.pressureKpa !== undefined
                              ? `${f.pressureKpa.toFixed(1).replace('.', ',')} kPa`
                              : f.meterValue !== undefined
                              ? f.meterValue
                              : f.temperatureC !== undefined
                              ? fmtTemp(f.temperatureC)
                              : isUnknown
                              ? <span className="font-sans text-slate-400">Non reconnu</span>
                              : f.channel > 0 && f.humidityPct === undefined
                              ? `Bouton / code ${f.channel}`
                              : '—'}
                          </td>
                          <td className="py-1.5 pr-3 align-top whitespace-nowrap">
                            {f.humidityPct !== undefined
                              ? `${f.humidityPct} %${f.channel > 0 ? ` · CH ${f.channel}` : ''}`
                              : f.temperatureC !== undefined && f.pressureKpa !== undefined
                              ? fmtTemp(f.temperatureC)
                              : f.channel > 0
                              ? `Canal ${f.channel}`
                              : '—'}
                            {f.batteryOk === false && (
                              <span className="ml-2 text-[10px] font-sans text-rose-400">
                                Pile faible
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 align-top">
                            <div
                              className={`font-sans leading-snug ${
                                isUnknown ? 'text-slate-400' : 'text-slate-100'
                              }`}
                            >
                              {summaryFr}
                            </div>
                            <div className="text-[11px] text-slate-500 break-all mt-0.5">
                              {f.rawHex}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {mode === 'CHU' && (
          <ChuView state={chuState} onSelectMode={onSelectMode} tuneFreqHz={tuneFreqHz} />
        )}

        {mode === 'IBP' && (
          <IbpView state={ibpState} onSelectMode={onSelectMode} tuneFreqHz={tuneFreqHz} />
        )}

        {mode === 'MFSK32' && (
          <MfskFsqView
            mode="MFSK32"
            state={mfskState}
            onChangeCenterHz={(hz) => onChangeMfskCenterHz?.(hz)}
            onChangeFsqBaud={() => {}}
            onSelectMode={onSelectMode}
          />
        )}

        {mode === 'FSQ' && (
          <MfskFsqView
            mode="FSQ"
            state={fsqState}
            onChangeCenterHz={(hz) => onChangeFsqCenterHz?.(hz)}
            onChangeFsqBaud={(b) => onChangeFsqBaud?.(b)}
            onSelectMode={onSelectMode}
          />
        )}

        {mode === 'RDS' && <RdsView state={rdsState} />}

        {mode === 'NDB' && (
          <NdbView state={ndbState} onSelectMode={onSelectMode} tuneFreqHz={tuneFreqHz} />
        )}

        {mode === 'LORA' && (
          <LoraView state={loraState} onSelectMode={onSelectMode} tuneFreqHz={tuneFreqHz} />
        )}

        {mode === 'WWVB' && (
          <WwvbView
            state={wwvbState}
            onChangeProtocol={(p) => onChangeWwvbProto?.(p)}
            onSelectMode={onSelectMode}
            tuneFreqHz={tuneFreqHz}
          />
        )}

        {(mode === 'SITOR' || mode === 'NAVTEX') && (
          <SitorView
            state={sitorState}
            onChangeCenterHz={(hz) => onChangeSitorCenterHz?.(hz)}
            onToggleReverse={() => onToggleSitorReverse?.()}
            onSelectMode={onSelectMode}
            tuneFreqHz={tuneFreqHz}
          />
        )}

        {mode === 'THROB' && (
          <ThrobView
            state={throbState}
            onChangeCenterHz={(hz) => onChangeThrobCenterHz?.(hz)}
            onChangeSpeed={(s) => onChangeThrobSpeed?.(s)}
            onSelectMode={onSelectMode}
            tuneFreqHz={tuneFreqHz}
          />
        )}

        {mode === 'SYNOP' && (
          <SynopView liveRttyText={`${rttyText}\n${sitorState?.decodedText ?? ''}`} />
        )}

        {mode === 'CTCSS' && <CtcssView state={ctcssState} />}

        {isAnalogVoice && (
          <div className="space-y-3">
            <LiveScopeStrip
              scope={scopeTelemetry}
              title={`Oscilloscope & Spectre Audio ${mode} (48 kHz)`}
              waveformMode
            />
          </div>
        )}
      </div>
    </section>
  );
}

function MonoRasterViewer({
  title,
  lines,
  width,
  totalLines,
  filename,
  state,
  startSignalLabel,
  autoTrigger,
  onToggleAutoTrigger,
  onForceStart,
  onRearm,
  onOpenPassTracker,
}: {
  title: string;
  lines: Uint8ClampedArray[];
  width: number;
  totalLines: number;
  filename: string;
  state: 'WAIT_START' | 'RECEIVING';
  startSignalLabel: string;
  autoTrigger: boolean;
  onToggleAutoTrigger: () => void;
  onForceStart: () => void;
  onRearm: () => void;
  onOpenPassTracker?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const height = Math.max(1, lines.length);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || lines.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const img = ctx.createImageData(width, lines.length);
    for (let y = 0; y < lines.length; y++) {
      const row = lines[y];
      for (let x = 0; x < width; x++) {
        const lum = row[x];
        const idx = (y * width + x) * 4;
        img.data[idx] = lum;
        img.data[idx + 1] = lum;
        img.data[idx + 2] = lum;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [lines, width, height]);

  const exportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas || lines.length === 0) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = filename;
    a.click();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              state === 'RECEIVING'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {state === 'RECEIVING' ? 'RÉCEPTION' : 'ATTENTE 2400 Hz'}
          </span>
          <span className="text-slate-300 font-sans font-semibold">
            {title} · <span className="font-mono text-cyan-300">{totalLines} lignes</span>
          </span>
          <span className="font-sans text-slate-400">{startSignalLabel}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenPassTracker && (
            <button
              type="button"
              onClick={onOpenPassTracker}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 hover:bg-cyan-500/30 font-sans text-xs font-semibold"
            >
              <Compass className="w-3.5 h-3.5" />
              Passages &amp; Cible
            </button>
          )}
          <button
            type="button"
            onClick={onToggleAutoTrigger}
            className={`px-2.5 py-1 rounded border text-xs font-sans font-medium ${
              autoTrigger
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400'
            }`}
          >
            Déclenchement {autoTrigger ? 'Auto' : 'Manuel'}
          </button>
          {state !== 'RECEIVING' ? (
            <button
              type="button"
              onClick={onForceStart}
              className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 font-sans font-medium"
            >
              Démarrer
            </button>
          ) : (
            <button
              type="button"
              onClick={onRearm}
              className="px-2.5 py-1 rounded bg-[#07090E] border border-slate-700 text-slate-300 hover:border-cyan-500/50 font-sans"
            >
              Réarmer
            </button>
          )}
          <button
            type="button"
            onClick={exportPng}
            disabled={lines.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            Exporter PNG
          </button>
        </div>
      </div>

      <RasterZoomViewport
        title={`${title} (${width}×${lines.length} px)`}
        nativeWidth={width}
        nativeHeight={height}
        lineCount={lines.length}
        defaultHeightClass="h-[360px]"
        expandedHeightClass="h-[74vh]"
        canvasRef={canvasRef}
        emptyState={
          <div className="flex flex-col items-center justify-center text-center px-4 py-6">
            <Satellite className="w-5 h-5 text-cyan-400 mb-2" />
            <div className="text-sm font-medium text-slate-200">{startSignalLabel}</div>
            <p className="mt-1 text-xs text-slate-400 max-w-md font-sans">
              Le tracé NOAA APT démarre automatiquement dès détection de la sous-porteuse 2400 Hz du satellite.
            </p>
          </div>
        }
      />
    </div>
  );
}

function SstvRasterViewer({
  lines,
  totalLines,
  toneHz,
  state,
  startSignalLabel,
  autoTrigger,
  onToggleAutoTrigger,
  onForceStart,
  onRearm,
}: {
  lines: Uint8ClampedArray[];
  totalLines: number;
  toneHz: number;
  state: RasterTriggerState;
  startSignalLabel: string;
  autoTrigger: boolean;
  onToggleAutoTrigger: () => void;
  onForceStart: () => void;
  onRearm: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const width = 320;
  const height = Math.max(1, lines.length);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || lines.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const img = ctx.createImageData(width, lines.length);
    for (let y = 0; y < lines.length; y++) {
      const row = lines[y];
      for (let x = 0; x < width; x++) {
        const src = x * 3;
        const dst = (y * width + x) * 4;
        img.data[dst] = row[src];
        img.data[dst + 1] = row[src + 1];
        img.data[dst + 2] = row[src + 2];
        img.data[dst + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [lines, height]);

  const exportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas || lines.length === 0) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `fp81301-sstv-${Date.now()}.png`;
    a.click();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              state === 'RECEIVING'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : state === 'PHASING'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {state === 'RECEIVING'
              ? 'RÉCEPTION'
              : state === 'PHASING'
              ? 'LEADER VIS'
              : 'ATTENTE SIGNAL'}
          </span>
          <span className="text-slate-300 font-sans font-semibold">
            Décodeur SSTV ·{' '}
            <span className="font-mono text-cyan-300">{totalLines} lignes</span> ·{' '}
            <span className="font-mono text-amber-300">{toneHz} Hz</span>
          </span>
          <span className="font-sans text-slate-400">{startSignalLabel}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleAutoTrigger}
            className={`px-2.5 py-1 rounded border text-xs font-sans font-medium ${
              autoTrigger
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400'
            }`}
          >
            Déclenchement {autoTrigger ? 'Auto' : 'Manuel'}
          </button>
          {state !== 'RECEIVING' ? (
            <button
              type="button"
              onClick={onForceStart}
              className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 font-sans font-medium"
            >
              Démarrer
            </button>
          ) : (
            <button
              type="button"
              onClick={onRearm}
              className="px-2.5 py-1 rounded bg-[#07090E] border border-slate-700 text-slate-300 hover:border-cyan-500/50 font-sans"
            >
              Réarmer
            </button>
          )}
          <button
            type="button"
            onClick={exportPng}
            disabled={lines.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            PNG
          </button>
        </div>
      </div>

      <RasterZoomViewport
        title={`Image SSTV (${width}×${lines.length} px)`}
        nativeWidth={width}
        nativeHeight={height}
        lineCount={lines.length}
        defaultHeightClass="h-[360px]"
        expandedHeightClass="h-[74vh]"
        canvasRef={canvasRef}
        emptyState={
          <div className="flex flex-col items-center justify-center text-center px-4 py-6">
            <Radio className="w-5 h-5 text-cyan-400 mb-2" />
            <div className="text-sm font-medium text-slate-200">{startSignalLabel}</div>
            <p className="mt-1 text-xs text-slate-400 max-w-sm">
              Le balayage démarre automatiquement au Leader 1900 Hz + VIS 1200 Hz (ou synchro ligne 1200 Hz).
            </p>
          </div>
        }
      />
    </div>
  );
}

function HellRasterViewer({
  columns,
  carrierLocked,
}: {
  columns: Uint8Array[];
  carrierLocked: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rows = 14;
    const scale = 5;
    const w = Math.max(320, columns.length);
    canvas.width = w * 2;
    canvas.height = rows * scale;
    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let x = 0; x < columns.length; x++) {
      const col = columns[x];
      for (let y = 0; y < rows; y++) {
        const val = col[y];
        if (val > 45) {
          ctx.fillStyle = `rgb(52, ${Math.min(255, 160 + val / 3)}, 165)`;
          ctx.fillRect(x * 2, (rows - 1 - y) * scale, 2, scale);
        }
      }
    }

    const sc = scrollRef.current;
    if (sc && columns.length > 0) {
      sc.scrollLeft = sc.scrollWidth;
    }
  }, [columns, zoom]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              carrierLocked
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {carrierLocked ? 'SIGNAL 980 Hz ACTIF' : 'ATTENTE SIGNAL 980 Hz'}
          </span>
          <span>
            <strong className="font-sans text-slate-200">Feld-Hell / Hellschreiber</strong> · Tonalité 980 Hz · 122.5 baud
          </span>
        </div>
        <div className="inline-flex items-center rounded border border-slate-700 bg-[#07090E]">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
            title="Zoom arrière"
            className="px-1.5 py-1 text-slate-300 hover:text-cyan-300"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 text-[11px] text-cyan-300">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
            title="Zoom avant"
            className="px-1.5 py-1 text-slate-300 hover:text-cyan-300"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <div ref={scrollRef} className="p-2 rounded border border-slate-800 bg-[#07090E] overflow-x-auto">
        <canvas
          ref={canvasRef}
          className="block"
          style={{
            height: `${Math.round(70 * zoom)}px`,
            width: 'auto',
            imageRendering: zoom >= 1.5 ? 'pixelated' : 'auto',
          }}
        />
      </div>
    </div>
  );
}

function EmptyDecoder({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center px-4 py-6">
      <div className="mb-2">{icon}</div>
      <div className="text-sm font-medium text-slate-200">{title}</div>
      <p className="mt-1 text-xs text-slate-400 max-w-lg leading-relaxed">{subtitle}</p>
    </div>
  );
}

function LiveScopeStrip({
  scope,
  title,
  waveformMode = false,
}: {
  scope: SignalScopeTelemetry | null;
  title: string;
  waveformMode?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = 136;
    const h = 84;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, w, h);

    // Crosshairs
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!scope) return;
    const pts = scope.constellation;
    if (waveformMode) {
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        const x = ((pts[i] + 1) / 2) * w;
        const y = h / 2 - pts[i + 1] * (h * 0.42);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else {
      for (let i = 0; i < pts.length; i += 2) {
        const px = w / 2 + pts[i] * (w * 0.36);
        const py = h / 2 - pts[i + 1] * (h * 0.36);
        ctx.fillStyle = i > pts.length - 24 ? '#fbbf24' : 'rgba(34, 211, 238, 0.72)';
        ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
    }
  }, [scope, waveformMode]);

  const bins = scope?.subBandDb;

  return (
    <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
      <div className="md:col-span-8 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
          <span className="font-sans font-semibold text-slate-200">{title}</span>
          <div className="flex items-center gap-2 text-slate-400">
            <span className={scope?.carrierLocked ? 'text-emerald-400' : 'text-slate-500'}>
              {scope?.carrierLocked ? '● LOCK' : '○ VEILLE'}
            </span>
            <span>·</span>
            <span className="text-cyan-300">{scope ? `${scope.peakFreqHz} Hz` : '—'}</span>
            <span>·</span>
            <span className="text-amber-300">{scope ? `+${scope.snrDb} dB` : '0 dB'}</span>
            <span>·</span>
            <span className="text-slate-300">{scope?.activeBaudLabel ?? '—'}</span>
          </div>
        </div>
        <div className="flex items-end gap-[2px] h-14">
          {(() => {
            let sumDb = 0;
            for (let i = 0; i < 48; i++) sumDb += bins ? bins[i] : -95;
            const avgDb = sumDb / 48;
            return Array.from({ length: 48 }, (_, idx) => {
              const db = bins ? bins[idx] : -95;
              const pct = Math.max(4, Math.min(100, ((db + 90) / 62) * 100));
              // Highlight tones standing clearly above the ambient noise floor instead of turning broadband AM noise solid amber
              const hot = db > -58 && db > avgDb + 7;
              return (
                <div
                  key={idx}
                  title={`${200 + idx * 50} Hz : ${db.toFixed(0)} dB`}
                  className={`flex-1 rounded-t-sm transition-all duration-75 ${
                    hot ? 'bg-amber-400' : 'bg-cyan-500/45'
                  }`}
                  style={{ height: `${pct}%` }}
                />
              );
            });
          })()}
        </div>
        <div className="flex justify-between text-[10px] font-mono text-slate-500">
          <span>200 Hz</span>
          <span>800 Hz</span>
          <span>1400 Hz</span>
          <span>2000 Hz</span>
          <span>2600 Hz</span>
        </div>
      </div>

      <div className="md:col-span-4 flex flex-col items-center justify-center border-t md:border-t-0 md:border-l border-slate-800/80 pt-2 md:pt-0 md:pl-3">
        <canvas ref={canvasRef} className="rounded border border-slate-800/90" />
        <span className="mt-1 text-[10px] font-mono text-slate-400">
          {waveformMode ? 'Oscilloscope AF' : 'Constellation I/Q & Symboles'}
        </span>
      </div>
    </div>
  );
}

function RosDecoderView({
  messages,
  baudSetting,
  detectedBaud,
  hopCount,
  onChangeBaud,
  scope,
}: {
  messages: DigitalMessage[];
  baudSetting: RosBaudSetting;
  detectedBaud: 1 | 4 | 8 | 16;
  hopCount: number;
  onChangeBaud: (b: RosBaudSetting) => void;
  scope: SignalScopeTelemetry | null;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2 text-slate-400">
          <span className="text-slate-200 font-sans font-semibold">
            Décodeur ROS HF (144 tons MFSK · USB)
          </span>
          <span aria-hidden="true">·</span>
          <span>Débit actif : <strong className="text-cyan-300">ROS-{detectedBaud} ({hopCount} sauts)</strong></span>
        </div>
        <div className="flex items-center gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
          {(['auto', 16, 8, 4, 1] as const).map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => onChangeBaud(b)}
              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                baudSetting === b
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {b === 'auto' ? 'Auto' : `${b} Bd`}
            </button>
          ))}
        </div>
      </div>

      <LiveScopeStrip scope={scope} title="Spectre MFSK 144 tons & Sauts de fréquence ROS" />

      {messages.length === 0 ? (
        <EmptyDecoder
          icon={<Radio className="w-5 h-5 text-cyan-400" />}
          title="Moniteur spectral ROS HF (14.101 / 7.048 / 10.133 / 27.245 MHz)"
          subtitle="Affiche en direct les sauts MFSK 144 tons et le débit (1/4/8/16 baud). Le protocole ROS (EA5HVK) étant propriétaire/fermé sans spécification FEC publiée, aucun logiciel tiers ne peut décoder ses trames texte."
        />
      ) : (
        <div className="min-h-[280px] max-h-[600px] overflow-y-auto">
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="sticky top-0 bg-[#0B0E17] z-10 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-1.5 pr-3 font-medium">UTC</th>
                <th className="py-1.5 pr-3 font-medium">Mode</th>
                <th className="py-1.5 pr-3 font-medium">SNR</th>
                <th className="py-1.5 pr-3 font-medium">Audio</th>
                <th className="py-1.5 font-medium">Message</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 text-slate-200">
              {messages.map((m) => (
                <tr key={m.id}>
                  <td className="py-1.5 pr-3 text-slate-400">{m.utc}</td>
                  <td className="py-1.5 pr-3 text-cyan-300">{m.mode}</td>
                  <td className="py-1.5 pr-3 text-amber-300">{m.snrDb >= 0 ? `+${m.snrDb}` : m.snrDb} dB</td>
                  <td className="py-1.5 pr-3 text-slate-300">{m.audioFreqHz} Hz</td>
                  <td className="py-1.5 text-emerald-300 font-semibold">{m.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SatelliteDecoderView({
  mode,
  satState,
  onToggleAutoTrigger,
  onForceStart,
  onRearm,
  onOpenPassTracker,
}: {
  mode: 'LRPT' | 'HRPT' | 'IRIDIUM';
  satState: SatelliteDecoderState | null;
  onToggleAutoTrigger: () => void;
  onForceStart: () => void;
  onRearm: () => void;
  onOpenPassTracker: () => void;
}) {
  const constCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = constCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = 180;
    if (canvas.width !== size || canvas.height !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    ctx.fillStyle = '#07090E';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();

    // Target QPSK / BPSK constellation quadrants
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.2)';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size * 0.34, 0, Math.PI * 2);
    ctx.stroke();

    if (!satState) return;
    const pts = satState.constellation;
    for (let i = 0; i < pts.length; i += 2) {
      const px = size / 2 + pts[i] * (size * 0.34);
      const py = size / 2 - pts[i + 1] * (size * 0.34);
      ctx.fillStyle = satState.pllLocked ? '#22d3ee' : '#f59e0b';
      ctx.fillRect(px - 2, py - 2, 4, 4);
    }
  }, [satState]);

  useEffect(() => {
    const canvas = imgCanvasRef.current;
    if (!canvas || !satState || mode === 'IRIDIUM' || satState.imageLines.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = satState.imageWidth;
    const h = satState.imageLines.length;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const img = ctx.createImageData(w, satState.imageLines.length);
    for (let y = 0; y < satState.imageLines.length; y++) {
      const row = satState.imageLines[y];
      for (let x = 0; x < w; x++) {
        const s = x * 3;
        const d = (y * w + x) * 4;
        img.data[d] = row[s];
        img.data[d + 1] = row[s + 1];
        img.data[d + 2] = row[s + 2];
        img.data[d + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [satState, mode]);

  const exportSatPng = () => {
    const canvas = imgCanvasRef.current;
    if (!canvas || !satState || satState.imageLines.length === 0) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `fp81301-${mode.toLowerCase()}-satellite.png`;
    a.click();
  };

  const label =
    mode === 'LRPT'
      ? 'Meteor-M N2-3 / N2-4 LRPT (QPSK 72 ksps · 137.900 MHz)'
      : mode === 'HRPT'
      ? 'MetOp HRPT (BPSK 665.4 ksps · 1.7 GHz)'
      : 'Iridium NEXT TDMA (QPSK · 1626 MHz)';
  const captureState = satState?.captureState ?? 'WAIT_PASS';
  const autoTrigger = satState?.autoTrigger ?? true;
  const statusLabel =
    satState?.startSignalLabel ?? 'Attente porteuse QPSK / sync CADU 0x1ACFFC1D…';

  return (
    <div className="space-y-4">
      {/* Telemetry Status Strip */}
      <div className="p-3 rounded-lg bg-[#07090E] border border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2.5">
          <Satellite className="w-4 h-4 text-cyan-400" />
          <span className="font-sans font-semibold text-slate-100">{label}</span>
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
              satState?.pllLocked
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : captureState === 'RECEIVING'
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-cyan-500/10 text-cyan-300 border-cyan-500/35'
            }`}
          >
            {satState?.pllLocked
              ? 'PLL COSTAS LOCK'
              : captureState === 'RECEIVING'
              ? 'RÉCEPTION ACTIVE'
              : 'ATTENTE PASSAGE'}
          </span>
          <span className="font-sans text-slate-400">{statusLabel}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-slate-300 tabular-nums">
          <span>SNR : <strong className="text-cyan-300">+{satState?.snrDb ?? 0} dB</strong></span>
          <span>EVM : <strong className="text-amber-300">{satState?.evmPct ?? 0}%</strong></span>
          <span>CADU Sync : <strong className="text-emerald-300">{satState?.caduSyncCount ?? 0}</strong></span>
          <span>VCDU : <strong className="text-cyan-300">{satState?.vcduCount ?? 0}</strong></span>
          <button
            type="button"
            onClick={onOpenPassTracker}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 hover:bg-cyan-500/30 font-sans text-xs font-semibold"
          >
            <Compass className="w-3.5 h-3.5" />
            Passages &amp; Cible
          </button>
          <button
            type="button"
            onClick={onToggleAutoTrigger}
            className={`px-2.5 py-1 rounded border text-xs font-sans font-medium ${
              autoTrigger
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400'
            }`}
          >
            Déclenchement {autoTrigger ? 'Auto' : 'Manuel'}
          </button>
          {captureState !== 'RECEIVING' ? (
            <button
              type="button"
              onClick={onForceStart}
              className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 font-sans font-medium"
            >
              Démarrer
            </button>
          ) : (
            <button
              type="button"
              onClick={onRearm}
              className="px-2.5 py-1 rounded bg-[#07090E] border border-slate-700 text-slate-300 hover:border-cyan-500/50 font-sans"
            >
              Réarmer
            </button>
          )}
          {mode !== 'IRIDIUM' && (
            <button
              type="button"
              onClick={exportSatPng}
              disabled={!satState || satState.imageLines.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Exporter PNG
            </button>
          )}
        </div>
      </div>

      {/* Constellation + Image / Packet Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-3 p-3 rounded-lg bg-[#07090E] border border-slate-800 flex flex-col items-center justify-center">
          <canvas ref={constCanvasRef} className="rounded border border-slate-800" />
          <div className="mt-2 text-[11px] font-mono text-slate-400 text-center">
            Constellation {mode === 'HRPT' ? 'BPSK' : 'QPSK'} · {satState?.symbolRateKsps ?? 72} ksps
          </div>
        </div>

        <div className="xl:col-span-9 space-y-3">
          {mode !== 'IRIDIUM' ? (
            <RasterZoomViewport
              title="Flux Imagerie Satellite MSU-MR / AVHRR (0x1ACFFC1D)"
              extraControls={
                <span className="text-cyan-300">{satState?.totalLines ?? 0} lignes</span>
              }
              nativeWidth={satState?.imageWidth ?? 256}
              nativeHeight={Math.max(1, satState?.imageLines.length ?? 1)}
              lineCount={satState?.imageLines.length ?? 0}
              defaultHeightClass="h-[320px]"
              expandedHeightClass="h-[72vh]"
              canvasRef={imgCanvasRef}
              emptyState={
                <div className="flex flex-col items-center justify-center text-center px-4 py-6">
                  <Satellite className="w-5 h-5 text-cyan-400 mb-2" />
                  <div className="text-sm font-medium text-slate-200">{statusLabel}</div>
                  <p className="mt-1 text-xs text-slate-400 max-w-md font-sans">
                    Les bandes visibles / infrarouges démarrent et défilent automatiquement au passage du satellite dès verrouillage Costas QPSK/BPSK.
                  </p>
                </div>
              }
            />
          ) : null}

          <div className="max-h-[520px] overflow-y-auto rounded-lg border border-slate-800 bg-[#07090E] p-2">
            {!satState || satState.packets.length === 0 ? (
              <EmptyDecoder
                icon={<Satellite className="w-5 h-5 text-cyan-400" />}
                title={`En attente de trames ${mode}`}
                subtitle="Démarre automatiquement la synchronisation Costas PLL et l'extraction des paquets VCDU / CADU."
              />
            ) : (
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="sticky top-0 bg-[#07090E] z-10 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Heure</th>
                    <th className="py-1.5 pr-3 font-medium">Satellite</th>
                    <th className="py-1.5 pr-3 font-medium">VCDU</th>
                    <th className="py-1.5 pr-3 font-medium">APID / Canal</th>
                    <th className="py-1.5 pr-3 font-medium">Sync</th>
                    <th className="py-1.5 font-medium">Statut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50 text-slate-200">
                  {satState.packets.map((p) => (
                    <tr key={p.id}>
                      <td className="py-1.5 pr-3 text-slate-400">{p.timestamp}</td>
                      <td className="py-1.5 pr-3 text-cyan-300 font-semibold">{p.satellite}</td>
                      <td className="py-1.5 pr-3">#{p.vcduCounter}</td>
                      <td className="py-1.5 pr-3 text-amber-300">{p.apid}</td>
                      <td className="py-1.5 pr-3 text-slate-400">{p.syncWordHex}</td>
                      <td className="py-1.5 text-emerald-300">{p.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const RTTY_BAUD_OPTIONS = [
  { baud: 45, label: '45' },
  { baud: 45.45, label: '45.45' },
  { baud: 50, label: '50' },
  { baud: 75, label: '75' },
  { baud: 100, label: '100' },
  { baud: 110, label: '110' },
];

const RTTY_SHIFT_OPTIONS = [170, 200, 425, 450, 850];

const RTTY_PAIR_PRESETS = [
  { centerHz: 1360, label: '1275/1445 (EU)' },
  { centerHz: 1500, label: '1500 (Centre)' },
  { centerHz: 2210, label: '2125/2295 (US)' },
];

function RttyDecoderView({
  mode,
  text,
  config,
  telemetry,
  carrierLocked,
  autoNotice,
  onUpdateConfig,
  onAutoAlign,
  onAutoDetect,
}: {
  mode: DemodMode;
  text: string;
  config: RttyConfig;
  telemetry: RttyTelemetry | null;
  carrierLocked: boolean;
  autoNotice: { matched: boolean; message: string } | null;
  onUpdateConfig: (partial: Partial<RttyConfig>) => void;
  onAutoAlign: () => void;
  onAutoDetect: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fmCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const afcEnabled = config.afc !== false;
  const effectiveCenterHz = telemetry?.effectiveCenterHz ?? config.centerHz;
  const afcOffsetHz = telemetry?.afcOffsetHz ?? 0;
  const measuredBaud = telemetry?.measuredBaud ?? 0;
  const measuredShiftHz = telemetry?.measuredShiftHz ?? 0;
  const isBimodalFsk = Boolean(telemetry?.isBimodalFsk);
  const audioDropouts = telemetry?.audioDropouts ?? 0;
  const framingPct = telemetry?.framingPct ?? 0;
  const polaritySuspect = Boolean(telemetry?.polaritySuspect);
  const half = config.shiftHz * 0.5;
  const fmSpanHz = Math.max(300, Math.round(config.shiftHz * 0.95));
  const markHz = telemetry?.markHz ?? Math.round(config.reverse ? effectiveCenterHz + half : effectiveCenterHz - half);
  const spaceHz = telemetry?.spaceHz ?? Math.round(config.reverse ? effectiveCenterHz - half : effectiveCenterHz + half);
  const minFreq = RTTY_SPEC_MIN_HZ;
  const maxFreq = RTTY_SPEC_MIN_HZ + (RTTY_SPEC_BINS - 1) * RTTY_SPEC_STEP_HZ; // 2850 Hz
  const spanHz = maxFreq - minFreq;

  const markPct = Math.max(0, Math.min(100, ((markHz - minFreq) / spanHz) * 100));
  const spacePct = Math.max(0, Math.min(100, ((spaceHz - minFreq) / spanHz) * 100));
  const markBarPct = Math.max(0, Math.min(100, (((telemetry?.markDb ?? -90) + 90) / 80) * 100));
  const spaceBarPct = Math.max(0, Math.min(100, (((telemetry?.spaceDb ?? -90) + 90) / 80) * 100));
  const snrDb = Math.round(telemetry?.snrDb ?? 0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    const spec = telemetry?.spectrumDb;
    let minDb = -88;
    let maxDb = -16;
    if (spec && spec.length > 0) {
      const sorted = Array.from(spec).sort((a, b) => a - b);
      const p20 = sorted[Math.floor(sorted.length * 0.2)] ?? -88;
      const pMax = sorted[sorted.length - 1] ?? -20;
      if (pMax > -82) {
        minDb = Math.max(-92, p20 - 4);
        maxDb = Math.max(minDb + 24, pMax + 2);
      }
    }
    const dbSpan = Math.max(24, maxDb - minDb);
    const barGap = 2;
    const barW = (w - barGap * (RTTY_SPEC_BINS - 1)) / RTTY_SPEC_BINS;
    for (let idx = 0; idx < RTTY_SPEC_BINS; idx++) {
      const db = spec ? spec[idx] : minDb;
      const frac = Math.max(0.04, Math.min(1, (db - minDb) / dbSpan));
      const bh = Math.round(frac * (h - 6));
      const f = minFreq + idx * RTTY_SPEC_STEP_HZ;
      ctx.fillStyle =
        Math.abs(f - markHz) <= 45
          ? '#34d399'
          : Math.abs(f - spaceHz) <= 45
          ? '#22d3ee'
          : 'rgba(100,116,139,0.75)';
      ctx.fillRect(idx * (barW + barGap), h - bh, barW, bh);
    }
  }, [telemetry, markHz, spaceHz, minFreq]);

  useEffect(() => {
    const canvas = fmCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    // Center 0 Hz line (valley target) and nominal ±shift/2 dashed guides
    const midX = w * 0.5;
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(midX, 0);
    ctx.lineTo(midX, h);
    ctx.stroke();

    const nomFrac = Math.min(0.46, (config.shiftHz * 0.5) / fmSpanHz);
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = 'rgba(52,211,153,0.35)';
    ctx.beginPath();
    ctx.moveTo(midX - nomFrac * w, 0);
    ctx.lineTo(midX - nomFrac * w, h);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(34,211,238,0.35)';
    ctx.beginPath();
    ctx.moveTo(midX + nomFrac * w, 0);
    ctx.lineTo(midX + nomFrac * w, h);
    ctx.stroke();
    ctx.setLineDash([]);

    const hist = telemetry?.fmHist;
    if (!hist || hist.length === 0) return;
    let peak = 4;
    for (let i = 0; i < hist.length; i++) {
      if (hist[i] > peak) peak = hist[i];
    }
    const n = hist.length;
    const barW = w / n;
    for (let i = 0; i < n; i++) {
      const val = hist[i];
      if (val <= 0.1) continue;
      const frac = Math.min(1, val / peak);
      const bh = Math.max(2, Math.round(frac * (h - 4)));
      const isLeft = i < (n - 1) * 0.5;
      const isMarkSide = config.reverse ? !isLeft : isLeft;
      ctx.fillStyle = isBimodalFsk
        ? isMarkSide
          ? 'rgba(52,211,153,0.9)'
          : 'rgba(34,211,238,0.9)'
        : 'rgba(148,163,184,0.55)';
      ctx.fillRect(i * barW, h - bh, Math.max(1.5, barW - 0.8), bh);
    }
  }, [telemetry, config.shiftHz, config.reverse, fmSpanHz, isBimodalFsk]);

  const handleSpectrumClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const clickedHz = Math.round((minFreq + frac * spanHz) / 10) * 10;
    onUpdateConfig({ centerHz: clickedHz });
  };

  return (
    <div className="space-y-3">
      {/* Status row */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-2 text-slate-400">
          <span
            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
              carrierLocked
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
            }`}
          >
            {carrierLocked ? 'PORTEUSE VERROUILLÉE' : 'ATTENTE PORTEUSE MARK'}
          </span>
          <span className="text-slate-200 font-sans font-semibold">
            {mode === 'NAVTEX' ? 'NAVTEX SITOR-B (490 / 518 kHz)' : `${mode} ITA2 Baudot`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            <strong className="text-emerald-300">M {markHz} Hz</strong>
            {' / '}
            <strong className="text-cyan-300">S {spaceHz} Hz</strong>
            {' · '}
            {config.shiftHz} Hz · {config.baudRate} bd
          </span>
          {(carrierLocked || snrDb !== 0) && (
            <>
              <span aria-hidden="true">·</span>
              <span className={`tabular-nums ${snrDb >= 3 ? 'text-amber-300' : 'text-slate-300'}`}>
                SNR {snrDb >= 0 ? `+${snrDb}` : snrDb} dB
              </span>
            </>
          )}
          {afcEnabled && Math.abs(afcOffsetHz) >= 2 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-cyan-300">
                AFC {afcOffsetHz > 0 ? `+${afcOffsetHz}` : afcOffsetHz} Hz
              </span>
            </>
          )}
          {measuredBaud > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-slate-300" title="Vitesse estimée d'après la durée des impulsions Mark/Space">
                Mesuré ~{measuredBaud} bd
              </span>
            </>
          )}
          {measuredShiftHz > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`tabular-nums ${
                  Math.abs(measuredShiftHz - config.shiftHz) <= 35 ? 'text-emerald-300' : 'text-amber-300'
                }`}
                title="Écart réel mesuré entre les deux pics du discriminateur FM"
              >
                Shift ~{measuredShiftHz} Hz
              </span>
            </>
          )}
          {isBimodalFsk ? (
            <span
              className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-semibold"
              title="Deux pics FSK nets détectés par le discriminateur FM"
            >
              2-FSK
            </span>
          ) : carrierLocked ? (
            <span
              className="px-1.5 py-0.5 rounded bg-slate-800/80 border border-slate-700 text-amber-200 text-[10px]"
              title="Porteuse présente mais sans double pic FSK net (porteuse unique, bruit ou autre modulation)"
            >
              Non-2FSK
            </span>
          ) : null}
          {framingPct > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`tabular-nums font-semibold ${
                  framingPct >= 82
                    ? 'text-emerald-300'
                    : framingPct >= 62
                    ? 'text-amber-300'
                    : 'text-rose-300'
                }`}
                title="Qualité de synchronisation ITA2 (≥ 82 % = signal RTTY bien verrouillé)"
              >
                Synchro {framingPct}%
              </span>
            </>
          )}
          {audioDropouts > 0 && (
            <span
              className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/60 text-amber-200 text-[10px] font-semibold tabular-nums"
              title="Des paquets audio de la carte son ont été perdus (> 95 ms), ce qui casse la synchronisation RTTY. Réduisez les onglets lourds ou vérifiez le périphérique Realtek."
            >
              Coupures audio (×{audioDropouts})
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onUpdateConfig({ reverse: !config.reverse })}
            className={`px-2.5 py-1 rounded border text-[11px] font-semibold transition-colors ${
              polaritySuspect
                ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                : config.reverse
                ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                : 'bg-[#07090E] border-slate-700 text-slate-300 hover:border-cyan-500/50'
            }`}
            title="Inverse les tonalités Mark et Space (utile entre USB et LSB)"
          >
            {polaritySuspect
              ? config.reverse
                ? 'Polarité inversée ? Tester Normale'
                : 'Polarité inversée ? Tester REV'
              : config.reverse
              ? 'Polarité : Inversée (REV)'
              : 'Polarité : Normale'}
          </button>
          <button
            type="button"
            onClick={() => onUpdateConfig({ afc: !afcEnabled })}
            className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
              afcEnabled
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
            title="Suivi automatique fin de fréquence (±60 Hz) autour du centre AF"
          >
            AFC {afcEnabled ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={() => onUpdateConfig({ uos: !config.uos })}
            className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
              config.uos
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#07090E] border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
            title="Unshift On Space : repasse en lettres après un espace"
          >
            UOS {config.uos ? 'ON' : 'OFF'}
          </button>
          <button
            type="button"
            onClick={onAutoAlign}
            className="px-2.5 py-1 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 text-[11px] font-semibold transition-colors"
            title="Centre automatiquement Mark et Space sur les deux pics RTTY les plus nets"
          >
            Auto-Align
          </button>
          <button
            type="button"
            onClick={onAutoDetect}
            className="px-2.5 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 text-[11px] font-semibold transition-colors"
            title="Analyse les 2,5 dernières secondes pour trouver automatiquement la vitesse (45/45.45/50/75/100 bd) et la polarité (Normale/REV)"
          >
            Auto-Détect
          </button>
        </div>
      </div>

      {/* Parameters row: Baud, Shift, Audio Tone Pair */}
      {autoNotice && (
        <div
          className={`px-2.5 py-1.5 rounded border text-[11px] font-mono ${
            autoNotice.matched
              ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
              : 'bg-amber-500/10 border-amber-500/40 text-amber-200'
          }`}
        >
          {autoNotice.message}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <div className="flex items-center gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
          <span className="px-1.5 text-slate-500 font-sans">Vitesse</span>
          {RTTY_BAUD_OPTIONS.map((opt) => (
            <button
              key={opt.baud}
              type="button"
              onClick={() => onUpdateConfig({ baudRate: opt.baud })}
              className={`px-2 py-1 rounded transition-colors ${
                Math.abs(config.baudRate - opt.baud) < 0.1
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <span className="pr-1 text-slate-500">bd</span>
        </div>

        <div className="flex items-center gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
          <span className="px-1.5 text-slate-500 font-sans">Shift</span>
          {RTTY_SHIFT_OPTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onUpdateConfig({ shiftHz: s })}
              className={`px-2 py-1 rounded transition-colors ${
                config.shiftHz === s
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {s}
            </button>
          ))}
          <span className="pr-1 text-slate-500">Hz</span>
        </div>

        <div className="flex items-center gap-1 p-1 rounded bg-[#07090E] border border-slate-800">
          <span className="px-1.5 text-slate-500 font-sans">Tonalités</span>
          {RTTY_PAIR_PRESETS.map((p) => (
            <button
              key={p.centerHz}
              type="button"
              onClick={() => onUpdateConfig({ centerHz: p.centerHz })}
              className={`px-2 py-1 rounded transition-colors ${
                Math.abs(config.centerHz - p.centerHz) <= 15
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Mark/Space Audio Tuning Spectrum + Bimodal FM Scope + Fine Center Slider */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 p-2.5 rounded-lg bg-[#07090E] border border-slate-800">
        <div className="lg:col-span-6 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
            <span>
              <strong className="text-slate-300">1.</strong> Cliquez les 2 pics M/S ·{' '}
              <strong className="text-slate-300">2.</strong> Centrez le creux ·{' '}
              <strong className="text-slate-300">3.</strong> Testez <span className="text-amber-200">REV</span>
            </span>
            <span className="tabular-nums text-slate-300">
              Centre AF : <strong className="text-cyan-300">{effectiveCenterHz} Hz</strong>
              {afcEnabled && Math.abs(afcOffsetHz) >= 2 && (
                <span className="text-slate-500"> ({config.centerHz} {afcOffsetHz > 0 ? `+${afcOffsetHz}` : afcOffsetHz})</span>
              )}
            </span>
          </div>
          <div
            role="button"
            tabIndex={0}
            aria-label="Spectre audio RTTY pour centrer Mark et Space"
            onClick={handleSpectrumClick}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') onUpdateConfig({ centerHz: config.centerHz - 10 });
              if (e.key === 'ArrowRight') onUpdateConfig({ centerHz: config.centerHz + 10 });
            }}
            className="relative h-14 w-full rounded bg-slate-950 border border-slate-800/80 overflow-hidden cursor-crosshair"
          >
            <canvas ref={canvasRef} width={520} height={56} className="w-full h-full block" />
            {/* Mark marker */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-emerald-400"
              style={{ left: `${markPct}%` }}
            >
              <span className="absolute top-0.5 -translate-x-1/2 px-1 rounded-sm bg-emerald-500/90 text-[9px] font-bold text-slate-950">
                M
              </span>
            </div>
            {/* Space marker */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-cyan-400"
              style={{ left: `${spacePct}%` }}
            >
              <span className="absolute top-0.5 -translate-x-1/2 px-1 rounded-sm bg-cyan-400/90 text-[9px] font-bold text-slate-950">
                S
              </span>
            </div>
          </div>
          <div className="flex justify-between text-[9px] font-mono text-slate-500 px-0.5">
            <span>300 Hz</span>
            <span>900 Hz</span>
            <span>1500 Hz</span>
            <span>2100 Hz</span>
            <span>2850 Hz</span>
          </div>
        </div>

        {/* Live FM-discriminator bimodal tuning scope */}
        <div className="lg:col-span-3 space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
            <span>Scope FM (M/S)</span>
            <span className={isBimodalFsk ? 'text-emerald-300 tabular-nums' : 'text-slate-500 tabular-nums'}>
              {measuredShiftHz > 0 ? `Δ ${measuredShiftHz} Hz` : `±${fmSpanHz} Hz`}
            </span>
          </div>
          <div className="relative h-14 w-full rounded bg-slate-950 border border-slate-800/80 overflow-hidden">
            <canvas ref={fmCanvasRef} width={244} height={56} className="w-full h-full block" />
          </div>
          <div className="flex justify-between text-[9px] font-mono text-slate-500 px-0.5">
            <span>−{fmSpanHz}</span>
            <span>0 Hz</span>
            <span>+{fmSpanHz}</span>
          </div>
        </div>

        <div className="lg:col-span-3 flex flex-col justify-between gap-2 text-[11px] font-mono">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="w-10 text-emerald-300 font-semibold">MARK</span>
              <div className="flex-1 h-2 rounded bg-slate-900 overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-emerald-400"
                  style={{ width: `${markBarPct}%` }}
                />
              </div>
              <span className="w-12 text-right text-slate-400 tabular-nums">{markHz}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-10 text-cyan-300 font-semibold">SPACE</span>
              <div className="flex-1 h-2 rounded bg-slate-900 overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-cyan-400"
                  style={{ width: `${spaceBarPct}%` }}
                />
              </div>
              <span className="w-12 text-right text-slate-400 tabular-nums">{spaceHz}</span>
            </div>
          </div>
          <label className="flex flex-col gap-1 text-[10px] text-slate-400">
            <span className="flex justify-between">
              <span>Réglage fin centre AF</span>
              <span className="text-slate-200 tabular-nums">{config.centerHz} Hz</span>
            </span>
            <input
              type="range"
              min={Math.ceil(minFreq + half)}
              max={Math.floor(maxFreq - half)}
              step={10}
              value={config.centerHz}
              onChange={(e) => onUpdateConfig({ centerHz: Number(e.target.value) })}
              className="w-full accent-cyan-400 h-1.5"
            />
          </label>
        </div>
      </div>

      {/* Detected stations (Aurora-style quick list, clickable to retune) */}
      {telemetry?.stations && telemetry.stations.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0B111C] border border-emerald-500/25 text-[11px] font-mono">
          <span className="text-[10px] uppercase tracking-wider text-emerald-300/80 mr-1">
            Stations captées
          </span>
          {telemetry.stations.map((st) => {
            const isCurrent = Math.abs(st.freqHz - effectiveCenterHz) <= 60;
            return (
              <button
                key={st.callsign}
                type="button"
                onClick={() => onUpdateConfig({ centerHz: st.freqHz })}
                title={`Revenir sur ${st.callsign} (${st.freqHz} Hz · ${st.count}×)`}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border transition-colors ${
                  isCurrent
                    ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-200 font-semibold'
                    : 'bg-[#07090E] border-slate-700 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200'
                }`}
              >
                <span>{st.callsign}</span>
                <span className="text-[9px] text-slate-400 tabular-nums">{st.freqHz} Hz</span>
                {st.count > 1 && (
                  <span className="text-[9px] text-emerald-400/80 tabular-nums">×{st.count}</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Decoded text console */}
      <div className="p-3 rounded bg-[#07090E] border border-slate-800 font-mono text-sm leading-relaxed text-emerald-300 min-h-[300px] max-h-[560px] overflow-y-auto whitespace-pre-wrap">
        {text ||
          `En attente de porteuse ${mode} (${config.baudRate} baud · Shift ${config.shiftHz} Hz · Mark ${markHz} Hz / Space ${spaceHz} Hz${config.reverse ? ' · REV' : ''})…`}
      </div>
    </div>
  );
}

