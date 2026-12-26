import { useCallback, useEffect, useRef, useState } from 'react';
import { TopBar } from './components/TopBar';
import { PresetSidebar } from './components/PresetSidebar';
import { SpectrumWaterfall } from './components/SpectrumWaterfall';
import { TunerBar } from './components/TunerBar';
import { VuLiveSample } from './components/VuMeterNeedle';
import { DecoderPanel } from './components/DecoderPanel';
import { ScannerPanel } from './components/ScannerPanel';
import { HardwareGuide } from './components/HardwareGuide';
import { HardwareModal } from './components/HardwareModal';
import { SatellitePassModal } from './components/SatellitePassModal';
import { WeatherStationModal } from './components/WeatherStationModal';
import {
  DIRECT_SAMPLING_CUTOFF_HZ,
  getRecommendedRtlGainDb,
  MODE_DEFAULT_BANDWIDTH,
  RADIO_PRESETS,
} from './data/presets';
import { SpectrumFFT } from './dsp/fft';
import { IqDemodulator } from './dsp/demodulator';
import {
  AdsbDecoder,
  AisDecoder,
  AprsDecoder,
  AptDecoder,
  AviationTelemetryDecoder,
  computeAnalogAudioScope,
  DigitalModeDecoder,
  DigitalVoiceDecoder,
  HellschreiberDecoder,
  HfKeyboardDecoder,
  MaritimeTelemetryDecoder,
  MorseDecoder,
  Ook433Decoder,
  PagerBaudSetting,
  PagerDecoder,
  RasterTriggerState,
  RosBaudSetting,
  RosDecoder,
  RttyDecoder,
  SatelliteDecoder,
  SstvDecoder,
  UtilityModeDecoder,
  WeakSignalMode,
  WefaxDecoder,
} from './dsp/decoders';
import {
  ChuDecoder,
  ChuState,
  FsqDecoder,
  IbpBeaconMonitor,
  IbpState,
  LoraDetector,
  LoraState,
  Mfsk32Decoder,
  MfskFsqState,
  NdbDgpsDecoder,
  NdbDgpsState,
  RdsDecoder,
  RdsState,
} from './dsp/extraDecoders';
import {
  CtcssDecoder,
  CtcssState,
  SitorBDecoder,
  SitorState,
  ThrobDecoder,
  ThrobState,
  WwvbState,
  WwvbTimeDecoder,
} from './dsp/moreDecoders';
import { IqSimulator, loadIqFile } from './dsp/iqSimulator';
import { R828dRfInputMode, R828dXtalMode, RtlWebUsbDriver } from './drivers/rtlWebUsb';
import { RtlTcpWsClient } from './drivers/rtlTcpClient';
import {
  SOUNDCARD_PASSBAND_CENTER_HZ,
  SoundcardDevice,
  SoundcardInputDriver,
} from './drivers/soundcardInput';
import {
  AcarsMessage,
  ActiveTab,
  AdsbAircraft,
  AisVessel,
  AprsPacket,
  Bookmark,
  ColormapId,
  DemodMode,
  DigitalMessage,
  DigitalVoiceFrame,
  DscMessage,
  OokFrame,
  PagerMessage,
  RadioPreset,
  RadiosondeFrame,
  RttyConfig,
  RttyTelemetry,
  SatelliteDecoderState,
  SignalScopeTelemetry,
  SourceStatus,
  SourceType,
  UtilityFrame,
} from './types/sdr';

const BOOKMARKS_KEY = 'ondeclair_sdr_bookmarks_v1';
const RECOMMENDED_GAIN_KEY = 'ondeclair_rec_gain';

function loadSavedBookmarks(): Bookmark[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadRecommendedGainPref(): boolean {
  try {
    return localStorage.getItem(RECOMMENDED_GAIN_KEY) !== 'false';
  } catch {
    return true;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('receiver');
  const [connectOpen, setConnectOpen] = useState(false);
  const [satTrackerOpen, setSatTrackerOpen] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const [r828dXtal, setR828dXtal] = useState<R828dXtalMode>('auto');
  const [r828dInput, setR828dInput] = useState<R828dRfInputMode>('auto');
  const [r828dBiasTee, setR828dBiasTee] = useState(false);

  // Receiver tuning state
  const [activePresetId, setActivePresetId] = useState<string | null>('fm-broadcast');
  const [centerFreqHz, setCenterFreqHz] = useState<number>(99_900_000);
  const [tuneFreqHz, setTuneFreqHz] = useState<number>(99_900_000);
  const [vfoStepHz, setVfoStepHz] = useState<number>(1_000);
  const [mode, setMode] = useState<DemodMode>('WFM');
  const [bandwidthHz, setBandwidthHz] = useState<number>(180_000);
  const [colormap, setColormap] = useState<ColormapId>('cyan');
  const [fftSize, setFftSize] = useState<number>(2048);

  // Audio & RF parameters
  const [audioActive, setAudioActive] = useState(false);
  const [volume, setVolume] = useState(0.65);
  const [muted, setMuted] = useState(false);
  const [squelchDb, setSquelchDb] = useState(-82);
  const [autoGain, setAutoGain] = useState(true);
  const [gainDb, setGainDb] = useState(28);
  const [useRecommendedGain, setUseRecommendedGain] = useState<boolean>(loadRecommendedGainPref);
  const [signalDb, setSignalDb] = useState(-72);
  const [squelchOpen, setSquelchOpen] = useState(true);
  const [recording, setRecording] = useState(false);
  const [lastRecordingUrl, setLastRecordingUrl] = useState<string | null>(null);

  // Soundcard devices
  const [soundcardDevices, setSoundcardDevices] = useState<SoundcardDevice[]>([]);
  const [selectedSoundcardId, setSelectedSoundcardId] = useState<string>('');

  // Hardware source status
  const [sourceStatus, setSourceStatus] = useState<SourceStatus>({
    type: 'demo',
    connected: true,
    label: 'Simulateur RF',
    detail: 'Signaux de test actifs (FM, Aviation, ADS-B, APRS, Morse)',
    sampleRateHz: 256_000,
    directSampling: false,
  });

  // Spectrum & Decoded telemetry states
  const [spectrumDb, setSpectrumDb] = useState<Float32Array | null>(null);
  const [aircraft, setAircraft] = useState<AdsbAircraft[]>([]);
  const [extraAircraft, setExtraAircraft] = useState<AdsbAircraft[]>([]);
  const [aprsPackets, setAprsPackets] = useState<AprsPacket[]>([]);
  const [aisVessels, setAisVessels] = useState<AisVessel[]>([]);
  const [ookFrames, setOokFrames] = useState<OokFrame[]>([]);
  const [morseText, setMorseText] = useState('');
  const [morseWpm, setMorseWpm] = useState(18);
  const [morseToneActive, setMorseToneActive] = useState(false);
  const [rttyText, setRttyText] = useState('');
  const [rttyConfig, setRttyConfig] = useState<RttyConfig>(() => {
    const defaults: RttyConfig = {
      baudRate: 45.45,
      shiftHz: 170,
      centerHz: 1360,
      reverse: true,
      uos: true,
      afc: true,
    };
    try {
      const raw = localStorage.getItem('ondeclair_rtty_config');
      if (raw) {
        const p = JSON.parse(raw) as Partial<RttyConfig>;
        return {
          baudRate: typeof p.baudRate === 'number' ? p.baudRate : defaults.baudRate,
          shiftHz: typeof p.shiftHz === 'number' ? p.shiftHz : defaults.shiftHz,
          centerHz: typeof p.centerHz === 'number' ? p.centerHz : defaults.centerHz,
          reverse: typeof p.reverse === 'boolean' ? p.reverse : defaults.reverse,
          uos: typeof p.uos === 'boolean' ? p.uos : defaults.uos,
          afc: typeof p.afc === 'boolean' ? p.afc : defaults.afc,
        };
      }
    } catch {
      // Ignore storage errors
    }
    return defaults;
  });
  const [rttyTelemetry, setRttyTelemetry] = useState<RttyTelemetry | null>(null);
  const [rttyCarrierLocked, setRttyCarrierLocked] = useState(false);
  const [rttyAutoNotice, setRttyAutoNotice] = useState<{ matched: boolean; message: string } | null>(null);
  const [kbdText, setKbdText] = useState('');
  const [kbdLockedHz, setKbdLockedHz] = useState(1500);
  const [kbdSnrDb, setKbdSnrDb] = useState(0);
  const [hellColumns, setHellColumns] = useState<Uint8Array[]>([]);
  const [hellCarrierLocked, setHellCarrierLocked] = useState(false);
  const [sstvLines, setSstvLines] = useState<Uint8ClampedArray[]>([]);
  const [sstvTotalLines, setSstvTotalLines] = useState(0);
  const [sstvToneHz, setSstvToneHz] = useState(1900);
  const [sstvState, setSstvState] = useState<RasterTriggerState>('WAIT_START');
  const [sstvStartLabel, setSstvStartLabel] = useState(
    'Attente Leader 1900 Hz + Sync VIS 1200 Hz…'
  );
  const [sstvAutoTrigger, setSstvAutoTrigger] = useState(true);
  const [aptLines, setAptLines] = useState<Uint8ClampedArray[]>([]);
  const [aptTotalLines, setAptTotalLines] = useState(0);
  const [aptState, setAptState] = useState<'WAIT_START' | 'RECEIVING'>('WAIT_START');
  const [aptStartLabel, setAptStartLabel] = useState(
    'Attente sous-porteuse 2400 Hz + synchro NOAA…'
  );
  const [aptAutoTrigger, setAptAutoTrigger] = useState(true);
  const [digitalMessages, setDigitalMessages] = useState<DigitalMessage[]>([]);
  const [digitalDecoding, setDigitalDecoding] = useState(false);
  const [subBandDb, setSubBandDb] = useState<Float32Array | null>(null);
  const [slotProgress, setSlotProgress] = useState(0);
  const [periodSec, setPeriodSec] = useState(15);
  const [rosMessages, setRosMessages] = useState<DigitalMessage[]>([]);
  const [rosBaudSetting, setRosBaudSetting] = useState<RosBaudSetting>('auto');
  const [rosDetectedBaud, setRosDetectedBaud] = useState<1 | 4 | 8 | 16>(8);
  const [rosHopCount, setRosHopCount] = useState(0);
  const [satState, setSatState] = useState<SatelliteDecoderState | null>(null);
  const [scopeTelemetry, setScopeTelemetry] = useState<SignalScopeTelemetry | null>(null);
  const [pocsagBaud, setPocsagBaud] = useState<PagerBaudSetting>('auto');
  const [acarsMessages, setAcarsMessages] = useState<AcarsMessage[]>([]);
  const [showAcarsCrcErrors, setShowAcarsCrcErrors] = useState(false);
  const handleExportAcarsWav = useCallback(() => {
    const blob = aviationRef.current.exportLastAcarsErrWav();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `acars-err-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);
  const [sondes, setSondes] = useState<RadiosondeFrame[]>([]);
  const [dscMessages, setDscMessages] = useState<DscMessage[]>([]);
  const [pagerMessages, setPagerMessages] = useState<PagerMessage[]>([]);
  const [dvFrames, setDvFrames] = useState<DigitalVoiceFrame[]>([]);
  const [utilityFrames, setUtilityFrames] = useState<UtilityFrame[]>([]);
  const [wefaxLines, setWefaxLines] = useState<Uint8ClampedArray[]>([]);
  const [wefaxTotalLines, setWefaxTotalLines] = useState(0);
  const [wefaxToneHz, setWefaxToneHz] = useState(1900);
  const [wefaxLpm, setWefaxLpm] = useState<60 | 90 | 120>(120);
  const [wefaxState, setWefaxState] = useState<RasterTriggerState>('WAIT_START');
  const [wefaxStartLabel, setWefaxStartLabel] = useState(
    'Attente tonalité 300 / 675 Hz ou phasage…'
  );
  const [wefaxAutoTrigger, setWefaxAutoTrigger] = useState(true);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [chuState, setChuState] = useState<ChuState | null>(null);
  const [ibpState, setIbpState] = useState<IbpState | null>(null);
  const [mfskState, setMfskState] = useState<MfskFsqState | null>(null);
  const [fsqState, setFsqState] = useState<MfskFsqState | null>(null);
  const [rdsState, setRdsState] = useState<RdsState | null>(null);
  const [ndbState, setNdbState] = useState<NdbDgpsState | null>(null);
  const [loraState, setLoraState] = useState<LoraState | null>(null);
  const [wwvbState, setWwvbState] = useState<WwvbState | null>(null);
  const [sitorState, setSitorState] = useState<SitorState | null>(null);
  const [throbState, setThrobState] = useState<ThrobState | null>(null);
  const [ctcssState, setCtcssState] = useState<CtcssState | null>(null);

  // Bookmarks
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(loadSavedBookmarks);

  // DSP & Driver refs
  const fftRef = useRef<SpectrumFFT>(new SpectrumFFT(2048));
  const demodRef = useRef<IqDemodulator>(new IqDemodulator());
  const simRef = useRef<IqSimulator>(new IqSimulator());
  const adsbRef = useRef<AdsbDecoder>(new AdsbDecoder());
  const aprsRef = useRef<AprsDecoder>(new AprsDecoder(48000));
  const morseRef = useRef<MorseDecoder>(new MorseDecoder(48000, 700));
  const rttyRef = useRef<RttyDecoder>(new RttyDecoder(48000));
  const digitalRef = useRef<DigitalModeDecoder>(new DigitalModeDecoder(48000));
  const rosRef = useRef<RosDecoder>(new RosDecoder(48000));
  const satRef = useRef<SatelliteDecoder>(new SatelliteDecoder());
  const kbdRef = useRef<HfKeyboardDecoder>(new HfKeyboardDecoder(48000));
  const hellRef = useRef<HellschreiberDecoder>(new HellschreiberDecoder(48000));
  const sstvRef = useRef<SstvDecoder>(new SstvDecoder(48000));
  const aptRef = useRef<AptDecoder>(new AptDecoder(48000));
  const aviationRef = useRef<AviationTelemetryDecoder>(new AviationTelemetryDecoder());
  const maritimeRef = useRef<MaritimeTelemetryDecoder>(new MaritimeTelemetryDecoder());
  const dvRef = useRef<DigitalVoiceDecoder>(new DigitalVoiceDecoder());
  const pagerRef = useRef<PagerDecoder>(new PagerDecoder(48000));
  const utilityRef = useRef<UtilityModeDecoder>(new UtilityModeDecoder());
  const wefaxRef = useRef<WefaxDecoder>(new WefaxDecoder(48000));
  const ookRef = useRef<Ook433Decoder>(new Ook433Decoder());
  const aisRef = useRef<AisDecoder>(new AisDecoder());
  const chuRef = useRef<ChuDecoder>(new ChuDecoder(48000));
  const mfskRef = useRef<Mfsk32Decoder>(new Mfsk32Decoder(48000));
  const fsqRef = useRef<FsqDecoder>(new FsqDecoder(48000));
  const ibpRef = useRef<IbpBeaconMonitor>(new IbpBeaconMonitor(48000));
  const rdsRef = useRef<RdsDecoder>(new RdsDecoder());
  const ndbRef = useRef<NdbDgpsDecoder>(new NdbDgpsDecoder(48000));
  const loraRef = useRef<LoraDetector>(new LoraDetector());
  const wwvbRef = useRef<WwvbTimeDecoder>(new WwvbTimeDecoder(48000));
  const sitorRef = useRef<SitorBDecoder>(new SitorBDecoder(48000));
  const throbRef = useRef<ThrobDecoder>(new ThrobDecoder(48000));
  const ctcssRef = useRef<CtcssDecoder>(new CtcssDecoder(48000));
  const usbRef = useRef<RtlWebUsbDriver>(new RtlWebUsbDriver());
  const tcpRef = useRef<RtlTcpWsClient>(new RtlTcpWsClient());
  const soundcardRef = useRef<SoundcardInputDriver>(new SoundcardInputDriver());
  const iqFileRef = useRef<{ samples: Float32Array; sampleRateHz: number; cursor: number } | null>(null);
  const analogRingRef = useRef<number[]>([]);
  const analogBinsRef = useRef<Float32Array>(new Float32Array(48).fill(-95));
  const analogWaveRef = useRef<Float32Array>(new Float32Array(128));

  // Latest tuning refs for high-speed callbacks
  const stateRef = useRef({
    centerFreqHz,
    tuneFreqHz,
    mode,
    bandwidthHz,
    sampleRateHz: sourceStatus.sampleRateHz,
    sourceType: sourceStatus.type,
    audioActive,
    activeTab,
  });
  stateRef.current = {
    centerFreqHz,
    tuneFreqHz,
    mode,
    bandwidthHz,
    sampleRateHz: sourceStatus.sampleRateHz,
    sourceType: sourceStatus.type,
    audioActive,
    activeTab,
  };

  const spectrumLiveRef = useRef<Float32Array | null>(null);
  const spectrumSeqRef = useRef<number>(0);
  const lastFftSyncRef = useRef<number>(0);
  const vuLiveRef = useRef<VuLiveSample>({ vuDb: -32, rawDb: -72, peakLinear: 0, seq: 0 });
  const soundcardDropoutsRef = useRef(0);
  const recenterTimerRef = useRef<number | null>(null);

  useEffect(() => {
    fftRef.current = new SpectrumFFT(fftSize);
  }, [fftSize]);

  useEffect(() => {
    soundcardRef.current.setSideband(mode === 'LSB');
    if (stateRef.current.sourceType === 'soundcard') {
      const offset = mode === 'LSB' ? -SOUNDCARD_PASSBAND_CENTER_HZ : SOUNDCARD_PASSBAND_CENTER_HZ;
      setCenterFreqHz(stateRef.current.tuneFreqHz + offset);
    }
  }, [mode]);

  useEffect(() => {
    return () => {
      if (recenterTimerRef.current !== null) {
        window.clearTimeout(recenterTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    demodRef.current.squelchDb = squelchDb;
  }, [squelchDb]);

  useEffect(() => {
    digitalRef.current.setOnMessagesUpdated((msgs) => {
      setDigitalMessages(msgs);
      setDigitalDecoding(digitalRef.current.isDecoding());
    });
    return () => digitalRef.current.setOnMessagesUpdated(null);
  }, []);

  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks));
    } catch {
      // Ignore quota errors
    }
  }, [bookmarks]);

  useEffect(() => {
    rttyRef.current.setConfig(rttyConfig);
    try {
      localStorage.setItem('ondeclair_rtty_config', JSON.stringify(rttyConfig));
    } catch {
      // Ignore quota errors
    }
  }, [rttyConfig]);

  // Core audio + protocol decoder pipeline (shared by RF I/Q demodulator & PC Soundcard input)
  const lastUiSyncRef = useRef(0);
  const lastTelemetrySigRef = useRef('');
  const lastWefaxUiRef = useRef({
    totalLines: -1,
    state: '',
    label: '',
    toneHz: 0,
  });
  const lastSignalUiDbRef = useRef(-100);
  const lastSquelchUiRef = useRef(true);

  const runAudioDecoders = useCallback(
    (
      audio: Float32Array,
      curSignalDb: number,
      curSquelchOpen: boolean,
      iqContext?: { iq: Float32Array; rateHz: number; tuneOffset: number }
    ) => {
      const st = stateRef.current;
      const isDemo = st.sourceType === 'demo';

      let digitalRes: ReturnType<DigitalModeDecoder['processAudio']> | null = null;
      let rosRes: ReturnType<RosDecoder['processAudio']> | null = null;
      let kbdRes: ReturnType<HfKeyboardDecoder['processAudio']> | null = null;
      let aviationRes: ReturnType<AviationTelemetryDecoder['process']> | null = null;
      let dscRes: ReturnType<MaritimeTelemetryDecoder['process']> | null = null;
      let dvRes: ReturnType<DigitalVoiceDecoder['process']> | null = null;
      let pagerRes: ReturnType<PagerDecoder['process']> | null = null;
      let utilityRes: ReturnType<UtilityModeDecoder['process']> | null = null;
      let satRes: SatelliteDecoderState | null = null;
      let nextScope: SignalScopeTelemetry | null = null;

      if (st.mode === 'ADSB') {
        if (iqContext) adsbRef.current.processIq(iqContext.iq, iqContext.rateHz);
      } else if (st.mode === 'APRS') {
        aprsRef.current.processAudio(audio, curSignalDb);
      } else if (st.mode === 'CW') {
        morseRef.current.processAudio(audio);
      } else if (st.mode === 'RTTY' || st.mode === 'JTTY') {
        rttyRef.current.processAudio(audio);
      } else if (
        st.mode === 'FT8' ||
        st.mode === 'FT4' ||
        st.mode === 'FT2' ||
        st.mode === 'JS8' ||
        st.mode === 'WSPR' ||
        st.mode === 'JT65' ||
        st.mode === 'JT9' ||
        st.mode === 'FST4' ||
        st.mode === 'Q65'
      ) {
        digitalRes = digitalRef.current.processAudio(
          audio,
          st.mode as WeakSignalMode,
          curSignalDb,
          isDemo
        );
      } else if (st.mode === 'ROS') {
        rosRes = rosRef.current.processAudio(audio, curSignalDb, isDemo);
        nextScope = rosRes.scope;
      } else if (
        st.mode === 'PSK31' ||
        st.mode === 'PSK63' ||
        st.mode === 'PSK125' ||
        st.mode === 'OLIVIA' ||
        st.mode === 'CONTESTIA' ||
        st.mode === 'DOMINOEX' ||
        st.mode === 'THOR' ||
        st.mode === 'MT63'
      ) {
        kbdRes = kbdRef.current.processAudio(audio, st.mode, curSignalDb, isDemo);
        nextScope = kbdRes.scope;
      } else if (st.mode === 'HELL') {
        hellRef.current.processAudio(audio);
      } else if (st.mode === 'SSTV') {
        sstvRef.current.processAudio(audio);
      } else if (st.mode === 'APT') {
        aptRef.current.processAudio(audio);
      } else if (st.mode === 'WEFAX') {
        wefaxRef.current.processAudio(audio);
      } else if (st.mode === 'OOK433' || st.mode === 'TPMS' || st.mode === 'AMR') {
        if (iqContext) ookRef.current.processIq(iqContext.iq, iqContext.rateHz, st.mode);
      } else if (st.mode === 'AIS') {
        if (iqContext) aisRef.current.processIq(iqContext.iq, iqContext.rateHz, st.centerFreqHz);
      } else if (
        st.mode === 'ACARS' ||
        st.mode === 'VDL2' ||
        st.mode === 'HFDL' ||
        st.mode === 'RADIOSONDE' ||
        st.mode === 'UAT' ||
        st.mode === 'FLARM'
      ) {
        aviationRes = aviationRef.current.process(
          st.mode,
          curSignalDb,
          isDemo,
          audio,
          st.tuneFreqHz,
          iqContext
            ? { iq: iqContext.iq, rateHz: iqContext.rateHz, centerFreqHz: st.centerFreqHz }
            : undefined
        );
        nextScope = aviationRes.scope;
      } else if (st.mode === 'DSC' || st.mode === 'INMARSAT') {
        dscRes = maritimeRef.current.process(st.mode, curSignalDb, isDemo, audio, st.tuneFreqHz);
        nextScope = dscRes.scope;
      } else if (
        st.mode === 'DMR' ||
        st.mode === 'DSTAR' ||
        st.mode === 'C4FM' ||
        st.mode === 'FREEDV' ||
        st.mode === 'M17' ||
        st.mode === 'TETRA' ||
        st.mode === 'P25' ||
        st.mode === 'NXDN'
      ) {
        dvRes = dvRef.current.process(st.mode, curSignalDb, isDemo, audio);
        nextScope = dvRes.scope;
      } else if (st.mode === 'POCSAG' || st.mode === 'FLEX') {
        pagerRes = pagerRef.current.process(st.mode, curSignalDb, isDemo, audio);
        nextScope = pagerRes.scope;
      } else if (
        st.mode === 'VARA' ||
        st.mode === 'PACTOR' ||
        st.mode === 'ARDOP' ||
        st.mode === 'WINMOR' ||
        st.mode === 'STANAG' ||
        st.mode === 'ALE' ||
        st.mode === 'DAB' ||
        st.mode === 'DRM'
      ) {
        utilityRes = utilityRef.current.process(st.mode, curSignalDb, isDemo, audio);
        nextScope = utilityRes.scope;
      } else if (st.mode === 'LRPT' || st.mode === 'HRPT' || st.mode === 'IRIDIUM') {
        satRes = iqContext
          ? satRef.current.processIq(
              iqContext.iq,
              iqContext.rateHz,
              iqContext.tuneOffset,
              st.mode,
              curSignalDb,
              isDemo
            )
          : satRef.current.processAudio(audio, st.mode, curSignalDb);
      } else if (st.mode === 'CHU') {
        chuRef.current.processAudio(audio);
      } else if (st.mode === 'MFSK32') {
        mfskRef.current.processAudio(audio);
      } else if (st.mode === 'FSQ') {
        fsqRef.current.processAudio(audio);
      } else if (st.mode === 'IBP') {
        const ibpLevelDb =
          st.sourceType === 'soundcard' ? vuLiveRef.current.rawDb : curSignalDb;
        ibpRef.current.processAudio(audio, st.tuneFreqHz, ibpLevelDb);
      } else if (st.mode === 'RDS') {
        if (iqContext) rdsRef.current.processIq(iqContext.iq, iqContext.rateHz, iqContext.tuneOffset);
      } else if (st.mode === 'NDB') {
        ndbRef.current.processAudio(audio);
      } else if (st.mode === 'LORA') {
        if (iqContext) loraRef.current.processIq(iqContext.iq, iqContext.rateHz);
      } else if (st.mode === 'WWVB') {
        wwvbRef.current.processAudio(audio);
      } else if (st.mode === 'SITOR' || st.mode === 'NAVTEX') {
        sitorRef.current.processAudio(audio);
      } else if (st.mode === 'THROB') {
        throbRef.current.processAudio(audio);
      } else if (st.mode === 'SYNOP') {
        rttyRef.current.processAudio(audio);
      } else if (st.mode === 'CTCSS') {
        ctcssRef.current.processAudio(audio);
      } else {
        nextScope = computeAnalogAudioScope(
          audio,
          curSignalDb,
          st.mode,
          analogRingRef.current,
          analogBinsRef.current,
          analogWaveRef.current
        );
      }

      const now = performance.now();
      if (now - lastUiSyncRef.current >= 120) {
        lastUiSyncRef.current = now;
        if (st.activeTab === 'scanner' && spectrumLiveRef.current) {
          setSpectrumDb(spectrumLiveRef.current);
        }
        if (Math.abs(curSignalDb - lastSignalUiDbRef.current) >= 0.4) {
          lastSignalUiDbRef.current = curSignalDb;
          setSignalDb(curSignalDb);
        }
        if (curSquelchOpen !== lastSquelchUiRef.current) {
          lastSquelchUiRef.current = curSquelchOpen;
          setSquelchOpen(curSquelchOpen);
        }

        if (nextScope) {
          setScopeTelemetry({
            ...nextScope,
            subBandDb: new Float32Array(nextScope.subBandDb),
            constellation: new Float32Array(nextScope.constellation),
          });
        }

        if (st.mode === 'ADSB') {
          const list = adsbRef.current.getAircraftList();
          const sig = `ADSB:${list.length}:${list[0]?.icao ?? ''}:${list[0]?.lastSeen ?? 0}`;
          if (sig !== lastTelemetrySigRef.current) {
            lastTelemetrySigRef.current = sig;
            setAircraft([...list]);
          }
        } else if (st.mode === 'APRS') {
          const list = aprsRef.current.getPackets();
          const sig = `APRS:${list.length}:${list[0]?.id ?? ''}`;
          if (sig !== lastTelemetrySigRef.current) {
            lastTelemetrySigRef.current = sig;
            setAprsPackets([...list]);
          }
        } else if (st.mode === 'CW') {
          setMorseText(morseRef.current.decodedText);
          setMorseWpm(morseRef.current.wpm);
          setMorseToneActive(Math.abs(curSignalDb) < 88 && curSquelchOpen);
        } else if (st.mode === 'RTTY' || st.mode === 'JTTY') {
          const tel = rttyRef.current.getTelemetry();
          if (rttyRef.current.lastAutoLockNotice) {
            setRttyAutoNotice(rttyRef.current.lastAutoLockNotice);
            rttyRef.current.lastAutoLockNotice = null;
            setRttyConfig(rttyRef.current.getConfig());
          }
          setRttyText(rttyRef.current.decodedText);
          setRttyCarrierLocked(rttyRef.current.carrierLocked);
          setRttyTelemetry({
            ...tel,
            spectrumDb: new Float32Array(tel.spectrumDb),
            fmHist: tel.fmHist ? new Float32Array(tel.fmHist) : undefined,
            audioDropouts:
              stateRef.current.sourceType === 'soundcard' ? soundcardDropoutsRef.current : 0,
          });
        } else if (digitalRes) {
          setDigitalMessages([...digitalRes.messages]);
          setDigitalDecoding(digitalRes.decoding);
          setSubBandDb(new Float32Array(digitalRes.subBandDb));
          setSlotProgress(digitalRes.slotProgress);
          setPeriodSec(digitalRes.periodSec);
        } else if (rosRes) {
          setRosMessages([...rosRes.messages]);
          setRosDetectedBaud(rosRes.detectedBaud);
          setRosHopCount(rosRes.hopCount);
        } else if (kbdRes) {
          setKbdText(kbdRes.text);
          setKbdLockedHz(kbdRes.lockedHz);
          setKbdSnrDb(kbdRes.snrDb);
        } else if (st.mode === 'HELL') {
          setHellColumns([...hellRef.current.getColumns()]);
          setHellCarrierLocked(hellRef.current.carrierLocked);
        } else if (st.mode === 'SSTV') {
          setSstvLines([...sstvRef.current.getLines()]);
          setSstvTotalLines(sstvRef.current.totalLines);
          setSstvToneHz(sstvRef.current.detectedToneHz);
          setSstvState(sstvRef.current.state);
          setSstvStartLabel(sstvRef.current.startSignalLabel);
        } else if (st.mode === 'APT') {
          setAptLines([...aptRef.current.getLines()]);
          setAptTotalLines(aptRef.current.totalLines);
          setAptState(aptRef.current.state);
          setAptStartLabel(aptRef.current.startSignalLabel);
        } else if (st.mode === 'WEFAX') {
          const w = wefaxRef.current;
          const prevW = lastWefaxUiRef.current;
          if (w.totalLines !== prevW.totalLines) {
            prevW.totalLines = w.totalLines;
            setWefaxLines([...w.getLines()]);
            setWefaxTotalLines(w.totalLines);
          }
          if (w.state !== prevW.state) {
            prevW.state = w.state;
            setWefaxState(w.state);
          }
          if (w.startSignalLabel !== prevW.label) {
            prevW.label = w.startSignalLabel;
            setWefaxStartLabel(w.startSignalLabel);
          }
          if (Math.abs(w.detectedToneHz - prevW.toneHz) >= 4) {
            prevW.toneHz = w.detectedToneHz;
            setWefaxToneHz(w.detectedToneHz);
          }
        } else if (st.mode === 'OOK433' || st.mode === 'TPMS' || st.mode === 'AMR') {
          const list = ookRef.current.getFrames();
          const sig = `OOK:${list.length}:${list[0]?.id ?? ''}`;
          if (sig !== lastTelemetrySigRef.current) {
            lastTelemetrySigRef.current = sig;
            setOokFrames([...list]);
          }
        } else if (st.mode === 'AIS') {
          const list = aisRef.current.getVessels();
          const sig = `AIS:${list.length}:${list[0]?.mmsi ?? ''}:${list[0]?.lastSeen ?? 0}:${list[0]?.name ?? ''}`;
          if (sig !== lastTelemetrySigRef.current) {
            lastTelemetrySigRef.current = sig;
            setAisVessels([...list]);
          }
        } else if (aviationRes) {
          const ac = aviationRes.acars;
          const sn = aviationRes.sondes;
          const ex = aviationRes.extraAircraft;
          const sig = `AV:${ac.length}:${ac[0]?.id ?? ''}:${sn.length}:${sn[0]?.lastSeen ?? 0}:${ex.length}:${ex[0]?.lastSeen ?? 0}`;
          if (sig !== lastTelemetrySigRef.current) {
            lastTelemetrySigRef.current = sig;
            setAcarsMessages([...ac]);
            setSondes([...sn]);
            setExtraAircraft([...ex]);
          }
        } else if (dscRes) {
          setDscMessages([...dscRes.messages]);
        } else if (dvRes) {
          setDvFrames([...dvRes.frames]);
        } else if (pagerRes) {
          setPagerMessages([...pagerRes.messages]);
        } else if (utilityRes) {
          setUtilityFrames([...utilityRes.frames]);
        } else if (satRes) {
          setSatState({
            ...satRes,
            constellation: new Float32Array(satRes.constellation),
            imageLines: [...satRes.imageLines],
            packets: [...satRes.packets],
          });
        } else if (st.mode === 'CHU') {
          setChuState(chuRef.current.getState());
        } else if (st.mode === 'MFSK32') {
          const ms = mfskRef.current.getState();
          setMfskState({ ...ms, toneBarsDb: new Float32Array(ms.toneBarsDb) });
        } else if (st.mode === 'FSQ') {
          const fs = fsqRef.current.getState();
          setFsqState({ ...fs, toneBarsDb: new Float32Array(fs.toneBarsDb) });
        } else if (st.mode === 'IBP') {
          setIbpState(ibpRef.current.getState(st.tuneFreqHz));
        } else if (st.mode === 'RDS') {
          setRdsState(rdsRef.current.getState());
        } else if (st.mode === 'NDB') {
          setNdbState(ndbRef.current.getState());
        } else if (st.mode === 'LORA') {
          setLoraState(loraRef.current.getState());
        } else if (st.mode === 'WWVB') {
          setWwvbState(wwvbRef.current.getState());
        } else if (st.mode === 'SITOR' || st.mode === 'NAVTEX') {
          setSitorState(sitorRef.current.getState());
        } else if (st.mode === 'THROB') {
          const ts = throbRef.current.getState();
          setThrobState({ ...ts, toneBarsDb: new Float32Array(ts.toneBarsDb) });
        } else if (st.mode === 'SYNOP') {
          setRttyText(rttyRef.current.decodedText);
        } else if (st.mode === 'CTCSS') {
          const cs = ctcssRef.current.getState();
          setCtcssState({ ...cs, spectrumDb: new Float32Array(cs.spectrumDb) });
        }
      }
    },
    []
  );

  const processIqChunk = useCallback(
    (iq: Float32Array, rateHz: number) => {
      const st = stateRef.current;
      const tuneOffset = st.tuneFreqHz - st.centerFreqHz;

      const demod = demodRef.current.processBlock(
        iq,
        rateHz,
        tuneOffset,
        st.mode,
        st.bandwidthHz,
        st.audioActive
      );

      fftRef.current.pushIq(iq);
      const now = performance.now();
      if (!document.hidden && now - lastFftSyncRef.current >= 85) {
        lastFftSyncRef.current = now;
        spectrumLiveRef.current = fftRef.current.computeFromRing(0.58);
        spectrumSeqRef.current++;
      }

      vuLiveRef.current = {
        vuDb: Math.max(-35, Math.min(3.5, (demod.signalDb + 96) * 0.38 - 20)),
        rawDb: demod.signalDb,
        peakLinear: Math.min(1, Math.pow(10, demod.signalDb / 20)),
        seq: vuLiveRef.current.seq + 1,
      };

      runAudioDecoders(demod.audio, demod.signalDb, demod.squelchOpen, {
        iq,
        rateHz,
        tuneOffset,
      });
    },
    [runAudioDecoders]
  );

  // Simulator & I/Q File playback loop
  useEffect(() => {
    if (sourceStatus.type !== 'demo' && sourceStatus.type !== 'iqfile') return;

    const intervalMs = 40;
    const timer = window.setInterval(() => {
      const st = stateRef.current;
      if (st.sourceType === 'demo') {
        const simRate = st.mode === 'ADSB' || st.mode === 'UAT' ? 2_000_000 : 256_000;
        if (simRate !== st.sampleRateHz) {
          setSourceStatus((prev) => ({ ...prev, sampleRateHz: simRate }));
        }
        const numIq = Math.round(simRate * (intervalMs / 1000));
        const iq = simRef.current.generateBlock(numIq, simRate, st.centerFreqHz, st.mode);
        processIqChunk(iq, simRate);
      } else if (st.sourceType === 'iqfile' && iqFileRef.current) {
        const fileData = iqFileRef.current;
        const numIq = Math.min(32768, Math.round(fileData.sampleRateHz * (intervalMs / 1000)));
        const out = new Float32Array(numIq * 2);
        const totalPairs = (fileData.samples.length / 2) | 0;
        if (totalPairs > 0) {
          for (let i = 0; i < numIq; i++) {
            const idx = (fileData.cursor + i) % totalPairs;
            out[i * 2] = fileData.samples[idx * 2];
            out[i * 2 + 1] = fileData.samples[idx * 2 + 1];
          }
          fileData.cursor = (fileData.cursor + numIq) % totalPairs;
          processIqChunk(out, fileData.sampleRateHz);
        }
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [sourceStatus.type, processIqChunk]);

  const computeHardwareLoFreq = useCallback(
    (
      targetFreqHz: number,
      _srcType: SourceType,
      _sampleRateHz: number,
      _bwHz: number
    ): number => {
      return targetFreqHz;
    },
    []
  );

  const applyCenterFrequency = useCallback(
    async (freqHz: number, nextBandwidthHz?: number, modeOverride?: DemodMode) => {
      const srcType = stateRef.current.sourceType;
      if (srcType === 'soundcard') {
        const activeMode = modeOverride ?? stateRef.current.mode;
        const offset =
          activeMode === 'LSB' ? -SOUNDCARD_PASSBAND_CENTER_HZ : SOUNDCARD_PASSBAND_CENTER_HZ;
        setCenterFreqHz(freqHz + offset);
        setSourceStatus((prev) => ({
          ...prev,
          directSampling: freqHz < DIRECT_SAMPLING_CUTOFF_HZ,
        }));
        return;
      }

      const hwFreqHz = computeHardwareLoFreq(
        freqHz,
        srcType,
        stateRef.current.sampleRateHz,
        nextBandwidthHz ?? stateRef.current.bandwidthHz
      );

      setCenterFreqHz(hwFreqHz);
      const isDirect = hwFreqHz < DIRECT_SAMPLING_CUTOFF_HZ;
      setSourceStatus((prev) => ({ ...prev, directSampling: isDirect }));

      if (srcType === 'webusb') {
        try {
          const res = await usbRef.current.setFrequency(hwFreqHz);
          setSourceStatus((prev) => ({
            ...prev,
            directSampling: res.directSampling,
            detail: res.detail,
            error: undefined,
          }));
        } catch (err) {
          setSourceStatus((prev) => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Erreur tuning WebUSB',
          }));
        }
      } else if (srcType === 'rtltcp') {
        tcpRef.current.setFrequency(hwFreqHz);
      }
    },
    [computeHardwareLoFreq]
  );

  const handleTuneFreq = useCallback(
    (nextFreqHz: number, recenter = true) => {
      const clamped = Math.max(100_000, Math.min(1_766_000_000, nextFreqHz));
      const st = stateRef.current;
      if (st.sourceType === 'soundcard') {
        const offset =
          st.mode === 'LSB' ? -SOUNDCARD_PASSBAND_CENTER_HZ : SOUNDCARD_PASSBAND_CENTER_HZ;
        const nextDial = recenter ? clamped : Math.max(100_000, clamped - offset);
        setTuneFreqHz(nextDial);
        setCenterFreqHz(nextDial + offset);
        setSourceStatus((prev) => ({
          ...prev,
          directSampling: nextDial < DIRECT_SAMPLING_CUTOFF_HZ,
        }));
        return;
      }
      setTuneFreqHz(clamped);
      if (recenter) {
        if (st.sourceType === 'webusb' || st.sourceType === 'rtltcp') {
          if (recenterTimerRef.current !== null) {
            window.clearTimeout(recenterTimerRef.current);
          }
          recenterTimerRef.current = window.setTimeout(() => {
            recenterTimerRef.current = null;
            void applyCenterFrequency(clamped);
          }, 75);
        } else {
          void applyCenterFrequency(clamped);
        }
        return;
      }
      const maxOffset = sourceStatus.sampleRateHz * 0.42;
      if (Math.abs(clamped - centerFreqHz) > maxOffset) {
        void applyCenterFrequency(clamped);
      }
    },
    [centerFreqHz, sourceStatus.sampleRateHz, applyCenterFrequency]
  );

  const handleCenterFreq = useCallback(() => {
    if (recenterTimerRef.current !== null) {
      window.clearTimeout(recenterTimerRef.current);
      recenterTimerRef.current = null;
    }
    void applyCenterFrequency(stateRef.current.tuneFreqHz);
  }, [applyCenterFrequency]);

  const handleChangeGain = useCallback((auto: boolean, db: number) => {
    setAutoGain(auto);
    setGainDb(db);
    const stType = stateRef.current.sourceType;
    if (stType === 'webusb') {
      void usbRef.current
        .setGain(auto, db)
        .then(() => {
          setSourceStatus((prev) => ({ ...prev, error: undefined }));
        })
        .catch((err) => {
          setSourceStatus((prev) => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Erreur réglage gain WebUSB',
          }));
        });
    } else if (stType === 'rtltcp') {
      tcpRef.current.setGain(auto, db);
    } else if (stType === 'soundcard') {
      soundcardRef.current.setGain(auto, db);
    }
  }, []);

  const handleToggleRecommendedGain = useCallback(() => {
    const next = !useRecommendedGain;
    setUseRecommendedGain(next);
    try {
      localStorage.setItem(RECOMMENDED_GAIN_KEY, String(next));
    } catch {
      // Ignore storage quota / private mode errors
    }
    if (next && stateRef.current.sourceType !== 'soundcard') {
      const recDb = getRecommendedRtlGainDb({
        frequencyHz: stateRef.current.tuneFreqHz,
        mode: stateRef.current.mode,
        port: stateRef.current.tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ ? 'HF' : 'UV',
      });
      handleChangeGain(false, recDb);
    }
  }, [handleChangeGain, useRecommendedGain]);

  const handleChangeSampleRate = useCallback(async (nextRateHz: number) => {
    const stType = stateRef.current.sourceType;
    if (stType !== 'webusb' && stType !== 'rtltcp') return;
    try {
      demodRef.current.resetAudioBuffer();
      fftRef.current.resetHistory();
      setCenterFreqHz(stateRef.current.tuneFreqHz);
      if (stType === 'rtltcp') {
        tcpRef.current.setSampleRate(nextRateHz);
        setSourceStatus((prev) => ({
          ...prev,
          sampleRateHz: nextRateHz,
          error: undefined,
        }));
        return;
      }
      await usbRef.current.setSampleRate(nextRateHz);
      setSourceStatus((prev) => ({
        ...prev,
        sampleRateHz: nextRateHz,
        detail: usbRef.current.getDiagnosticDetail(),
        error: undefined,
      }));
    } catch (err) {
      setSourceStatus((prev) => ({
        ...prev,
        error: err instanceof Error ? err.message : 'Erreur changement débit WebUSB',
      }));
    }
  }, []);

  const handleSelectPreset = useCallback(
    (preset: RadioPreset) => {
      setActivePresetId(preset.id);
      setMode(preset.mode);
      setBandwidthHz(preset.bandwidthHz);
      setTuneFreqHz(preset.frequencyHz);
      if (preset.mode === 'LRPT' || preset.mode === 'HRPT' || preset.mode === 'IRIDIUM') {
        satRef.current.reset(preset.mode);
        setSatState(satRef.current.getState());
      }
      if (useRecommendedGain && stateRef.current.sourceType !== 'soundcard') {
        handleChangeGain(false, getRecommendedRtlGainDb(preset));
      }
      if (
        stateRef.current.sourceType === 'webusb' &&
        preset.mode === 'ACARS' &&
        preset.frequencyHz === 129_790_000 &&
        stateRef.current.sampleRateHz < 2_000_000
      ) {
        void handleChangeSampleRate(2_048_000);
      }
      void applyCenterFrequency(preset.frequencyHz, preset.bandwidthHz);
      fftRef.current.resetHistory();
    },
    [applyCenterFrequency, handleChangeGain, handleChangeSampleRate, useRecommendedGain]
  );

  const handleChangeMode = useCallback(
    (nextMode: DemodMode, suggestedFreqHz?: number) => {
      const nextBw =
        nextMode === 'DSC' && suggestedFreqHz !== undefined && suggestedFreqHz < 30_000_000
          ? 1_500
          : MODE_DEFAULT_BANDWIDTH[nextMode] ?? 12_500;
      setMode(nextMode);
      setBandwidthHz(nextBw);
      setActivePresetId(null);
      if (nextMode === 'LRPT' || nextMode === 'HRPT' || nextMode === 'IRIDIUM') {
        satRef.current.reset(nextMode);
        setSatState(satRef.current.getState());
      }
      if (nextMode === 'RTTY') {
        rttyRef.current.setConfig({ baudRate: 45.45, shiftHz: 170 });
        setRttyConfig(rttyRef.current.getConfig());
      } else if (nextMode === 'JTTY') {
        rttyRef.current.setConfig({ baudRate: 50, shiftHz: 170 });
        setRttyConfig(rttyRef.current.getConfig());
      } else if (nextMode === 'NAVTEX' || nextMode === 'SITOR') {
        setSitorState(sitorRef.current.getState());
      }
      if (
        stateRef.current.sourceType === 'webusb' &&
        (nextMode === 'ADSB' || nextMode === 'UAT') &&
        stateRef.current.sampleRateHz < 2_000_000
      ) {
        void handleChangeSampleRate(2_048_000);
      }
      if (suggestedFreqHz !== undefined) {
        setTuneFreqHz(suggestedFreqHz);
        void applyCenterFrequency(suggestedFreqHz, nextBw, nextMode);
      } else {
        void applyCenterFrequency(stateRef.current.tuneFreqHz, nextBw, nextMode);
      }
    },
    [applyCenterFrequency, handleChangeSampleRate]
  );

  const handleSelectHamBandMode = useCallback(
    (freqHz: number, nextMode: DemodMode) => {
      handleChangeMode(nextMode, freqHz);
      fftRef.current.resetHistory();
      if (activeTab === 'guide') setActiveTab('receiver');
    },
    [handleChangeMode, activeTab]
  );

  const handleToggleAudio = async () => {
    if (!audioActive) {
      demodRef.current.resetAudioBuffer();
      await demodRef.current.ensureAudioStarted();
      demodRef.current.setVolume(volume, muted);
      setAudioActive(true);
    } else {
      setAudioActive(false);
    }
  };

  const handleChangeVolume = (vol: number, isMuted: boolean) => {
    setVolume(vol);
    setMuted(isMuted);
    demodRef.current.setVolume(vol, isMuted);
  };


  const handleToggleRecord = async () => {
    if (!recording) {
      if (!audioActive) {
        demodRef.current.resetAudioBuffer();
        await demodRef.current.ensureAudioStarted();
        setAudioActive(true);
      }
      if (lastRecordingUrl) {
        URL.revokeObjectURL(lastRecordingUrl);
        setLastRecordingUrl(null);
      }
      demodRef.current.startRecording();
      setRecording(true);
    } else {
      setRecording(false);
      const blob = demodRef.current.stopRecordingAndBuildWav();
      if (blob) {
        setLastRecordingUrl(URL.createObjectURL(blob));
      }
    }
  };

  // Hardware connection handlers
  const refreshSoundcards = useCallback(async () => {
    const list = await SoundcardInputDriver.listInputDevices();
    setSoundcardDevices(list);
  }, []);

  useEffect(() => {
    void refreshSoundcards();
    return () => {
      void soundcardRef.current.stop();
    };
  }, [refreshSoundcards]);

  const handleConnectWebUsb = async () => {
    await soundcardRef.current.stop();
    tcpRef.current.disconnect();
    iqFileRef.current = null;
    demodRef.current.resetAudioBuffer();
    const rate = mode === 'ADSB' || mode === 'UAT' ? 2_048_000 : 1_024_000;
    const hwCenter = computeHardwareLoFreq(tuneFreqHz, 'webusb', rate, bandwidthHz);
    setCenterFreqHz(hwCenter);
    const info = await usbRef.current.connect(
      rate,
      hwCenter,
      (iq) => processIqChunk(iq, usbRef.current.getSampleRate()),
      (errMsg) => {
        setSourceStatus((prev) => ({
          ...prev,
          connected: false,
          error: errMsg,
        }));
      },
      autoGain,
      gainDb
    );
    const opts = usbRef.current.getR828dOptions();
    setR828dXtal(opts.xtalMode);
    setR828dInput(opts.rfInput);
    setR828dBiasTee(opts.biasTee);
    setSourceStatus({
      type: 'webusb',
      connected: true,
      label: info.productName,
      detail: info.detail,
      sampleRateHz: rate,
      directSampling: info.directSampling,
      error: undefined,
    });
  };

  const handleChangeR828d = async (opts: {
    xtalMode?: R828dXtalMode;
    rfInput?: R828dRfInputMode;
    biasTee?: boolean;
  }) => {
    if (opts.xtalMode) setR828dXtal(opts.xtalMode);
    if (opts.rfInput) setR828dInput(opts.rfInput);
    if (opts.biasTee !== undefined) setR828dBiasTee(opts.biasTee);
    const res = await usbRef.current.setR828dOptions(opts);
    setSourceStatus((prev) => ({
      ...prev,
      directSampling: res.directSampling,
      detail: res.detail,
      error: undefined,
    }));
  };

  const handleConnectRtlTcp = (wsUrl: string) => {
    void soundcardRef.current.stop();
    void usbRef.current.disconnect();
    iqFileRef.current = null;
    demodRef.current.resetAudioBuffer();
    const rate = 2_048_000;
    const hwCenter = computeHardwareLoFreq(tuneFreqHz, 'rtltcp', rate, bandwidthHz);
    setCenterFreqHz(hwCenter);
    setSourceStatus((prev) => ({ ...prev, error: undefined }));
    tcpRef.current.connect(
      wsUrl,
      hwCenter,
      rate,
      (iq) => processIqChunk(iq, rate),
      (detail) => {
        setSourceStatus({
          type: 'rtltcp',
          connected: true,
          label: 'RTL-SDR (rtl_tcp)',
          detail,
          sampleRateHz: rate,
          directSampling: tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ,
          error: undefined,
        });
      },
      (errMsg) => {
        setSourceStatus((prev) => ({
          ...prev,
          connected: false,
          error: errMsg,
        }));
      }
    );
  };

  const handleLoadIqFile = async (file: File) => {
    await soundcardRef.current.stop();
    void usbRef.current.disconnect();
    tcpRef.current.disconnect();
    demodRef.current.resetAudioBuffer();
    setCenterFreqHz(tuneFreqHz);
    const loaded = await loadIqFile(file);
    iqFileRef.current = { ...loaded, cursor: 0 };
    setSourceStatus({
      type: 'iqfile',
      connected: true,
      label: file.name,
      detail: `Fichier I/Q (${(loaded.sampleRateHz / 1_000_000).toFixed(2)} MSPS)`,
      sampleRateHz: loaded.sampleRateHz,
      directSampling: tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ,
      error: undefined,
    });
  };

  const handleUseDemo = () => {
    void soundcardRef.current.stop();
    void usbRef.current.disconnect();
    tcpRef.current.disconnect();
    demodRef.current.resetAudioBuffer();
    iqFileRef.current = null;
    soundcardDropoutsRef.current = 0;
    setCenterFreqHz(tuneFreqHz);
    setSourceStatus({
      type: 'demo',
      connected: true,
      label: 'Simulateur RF',
      detail: 'Signaux de test actifs',
      sampleRateHz: mode === 'ADSB' || mode === 'UAT' ? 2_000_000 : 256_000,
      directSampling: tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ,
      error: undefined,
    });
  };

  const handleConnectSoundcard = async (deviceId?: string) => {
    void usbRef.current.disconnect();
    tcpRef.current.disconnect();
    iqFileRef.current = null;
    soundcardDropoutsRef.current = 0;
    demodRef.current.resetAudioBuffer();
    fftRef.current.resetHistory();

    const targetId = deviceId ?? (selectedSoundcardId || undefined);
    soundcardRef.current.setGain(autoGain, gainDb);
    const started = await soundcardRef.current.start(
      targetId,
      (samples48k, passbandIq12k, soundDb, vuTelemetry) => {
        const st = stateRef.current;
        demodRef.current.pushExternalAudio(samples48k, st.audioActive);
        soundcardDropoutsRef.current = vuTelemetry.dropouts;

        vuLiveRef.current = {
          vuDb: vuTelemetry.vuDb,
          rawDb: vuTelemetry.rawDb,
          peakLinear: vuTelemetry.rawPeak,
          seq: vuLiveRef.current.seq + 1,
        };

        fftRef.current.pushIq(passbandIq12k);
        const now = performance.now();
        if (now - lastFftSyncRef.current >= 45) {
          lastFftSyncRef.current = now;
          spectrumLiveRef.current = fftRef.current.computeFromRing(0.58);
          spectrumSeqRef.current++;
        }

        runAudioDecoders(samples48k, soundDb, soundDb >= demodRef.current.squelchDb);
      },
      (errMsg) => {
        setSourceStatus((prev) => ({
          ...prev,
          connected: false,
          error: errMsg,
        }));
      }
    );

    if (targetId) setSelectedSoundcardId(targetId);
    const isLsb = stateRef.current.mode === 'LSB';
    soundcardRef.current.setSideband(isLsb);
    setCenterFreqHz(
      tuneFreqHz + (isLsb ? -SOUNDCARD_PASSBAND_CENTER_HZ : SOUNDCARD_PASSBAND_CENTER_HZ)
    );
    setSourceStatus({
      type: 'soundcard',
      connected: true,
      label: `Carte Son · ${started.deviceLabel}`,
      detail: 'Entrée Audio PC (Transceiver HF sans CAT · 48 kHz)',
      sampleRateHz: started.sampleRateHz,
      directSampling: tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ,
      error: undefined,
    });
    void refreshSoundcards();
  };

  const handleToggleSoundcard = () => {
    if (sourceStatus.type === 'soundcard' && sourceStatus.connected) {
      handleUseDemo();
    } else {
      void handleConnectSoundcard(selectedSoundcardId || undefined).catch((err) => {
        setSourceStatus((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'Erreur accès carte son PC',
        }));
      });
    }
  };

  const handleSaveBookmark = () => {
    const presetMatch = RADIO_PRESETS.find((p) => p.id === activePresetId);
    const label = presetMatch
      ? `${presetMatch.name.split('(')[0].trim()}`
      : `Fréquence ${(tuneFreqHz / 1_000_000).toFixed(3)} MHz`;
    const bm: Bookmark = {
      id: `${Date.now()}`,
      label,
      frequencyHz: tuneFreqHz,
      mode,
      bandwidthHz,
      createdAt: Date.now(),
    };
    setBookmarks((prev) => [bm, ...prev].slice(0, 25));
  };

  const handleUpdateBookmark = (
    id: string,
    patch: { label: string; frequencyHz: number; mode: DemodMode }
  ) => {
    setBookmarks((prev) =>
      prev.map((bm) =>
        bm.id === id
          ? {
              ...bm,
              label: patch.label.trim() || bm.label,
              frequencyHz: patch.frequencyHz,
              mode: patch.mode,
              bandwidthHz: MODE_DEFAULT_BANDWIDTH[patch.mode] ?? bm.bandwidthHz,
            }
          : bm
      )
    );
  };

  const handleClearDecoder = () => {
    adsbRef.current.reset();
    aprsRef.current.reset();
    morseRef.current.reset();
    rttyRef.current.reset();
    digitalRef.current.reset();
    rosRef.current.reset();
    satRef.current.reset();
    kbdRef.current.reset();
    hellRef.current.reset();
    sstvRef.current.reset();
    aptRef.current.reset();
    aviationRef.current.reset();
    maritimeRef.current.reset();
    dvRef.current.reset();
    pagerRef.current.reset();
    utilityRef.current.reset();
    wefaxRef.current.reset();
    lastWefaxUiRef.current = { totalLines: -1, state: '', label: '', toneHz: 0 };
    ookRef.current.reset();
    aisRef.current.reset();
    chuRef.current.reset();
    mfskRef.current.reset();
    fsqRef.current.reset();
    ibpRef.current.reset();
    rdsRef.current.reset();
    ndbRef.current.reset();
    loraRef.current.reset();
    wwvbRef.current.reset();
    sitorRef.current.reset();
    throbRef.current.reset();
    ctcssRef.current.reset();
    analogRingRef.current = [];
    analogBinsRef.current.fill(-95);
    analogWaveRef.current.fill(0);
    setAircraft([]);
    setExtraAircraft([]);
    setAprsPackets([]);
    setMorseText('');
    setRttyText('');
    setKbdText('');
    setHellColumns([]);
    setSstvLines([]);
    setSstvTotalLines(0);
    setAptLines([]);
    setAptTotalLines(0);
    setDigitalMessages([]);
    setRosMessages([]);
    setRosHopCount(0);
    setSatState(null);
    setScopeTelemetry(null);
    setAcarsMessages([]);
    setSondes([]);
    setDscMessages([]);
    setPagerMessages([]);
    setDvFrames([]);
    setUtilityFrames([]);
    setWefaxLines([]);
    setWefaxTotalLines(0);
    setOokFrames([]);
    setAisVessels([]);
    setChuState(chuRef.current.getState());
    setIbpState(ibpRef.current.getState(stateRef.current.tuneFreqHz));
    setMfskState(mfskRef.current.getState());
    setFsqState(fsqRef.current.getState());
    setRdsState(rdsRef.current.getState());
    setNdbState(ndbRef.current.getState());
    setLoraState(loraRef.current.getState());
    setWwvbState(wwvbRef.current.getState());
    setSitorState(sitorRef.current.getState());
    setThrobState(throbRef.current.getState());
    setCtcssState(ctcssRef.current.getState());
    setRttyCarrierLocked(false);
    setRttyAutoNotice(null);
    setRttyTelemetry(rttyRef.current.getTelemetry());
    setHellCarrierLocked(false);
    setWefaxState(wefaxRef.current.state);
    setWefaxStartLabel(wefaxRef.current.startSignalLabel);
    setSstvState(sstvRef.current.state);
    setSstvStartLabel(sstvRef.current.startSignalLabel);
    setAptState(aptRef.current.state);
    setAptStartLabel(aptRef.current.startSignalLabel);
  };

  const handleUpdateRttyConfig = (partial: Partial<RttyConfig>) => {
    rttyRef.current.setConfig(partial);
    setRttyConfig(rttyRef.current.getConfig());
    setRttyAutoNotice(null);
    const tel = rttyRef.current.getTelemetry();
    setRttyTelemetry({
      ...tel,
      spectrumDb: new Float32Array(tel.spectrumDb),
      fmHist: tel.fmHist ? new Float32Array(tel.fmHist) : undefined,
      audioDropouts:
        stateRef.current.sourceType === 'soundcard' ? soundcardDropoutsRef.current : 0,
    });
  };

  const handleAutoAlignRtty = () => {
    const found = rttyRef.current.autoAlignCenterHz();
    if (found !== null) {
      setRttyConfig(rttyRef.current.getConfig());
      setRttyAutoNotice(null);
      const tel = rttyRef.current.getTelemetry();
      setRttyTelemetry({
        ...tel,
        spectrumDb: new Float32Array(tel.spectrumDb),
        fmHist: tel.fmHist ? new Float32Array(tel.fmHist) : undefined,
        audioDropouts:
          stateRef.current.sourceType === 'soundcard' ? soundcardDropoutsRef.current : 0,
      });
    }
  };

  const handleAutoDetectRtty = () => {
    const res = rttyRef.current.autoDetectParams();
    if (res) {
      setRttyAutoNotice({ matched: res.matched, message: res.message });
      if (res.matched) {
        setRttyConfig(rttyRef.current.getConfig());
        setRttyText(rttyRef.current.decodedText);
      }
      const tel = rttyRef.current.getTelemetry();
      setRttyTelemetry({
        ...tel,
        spectrumDb: new Float32Array(tel.spectrumDb),
        fmHist: tel.fmHist ? new Float32Array(tel.fmHist) : undefined,
        audioDropouts:
          stateRef.current.sourceType === 'soundcard' ? soundcardDropoutsRef.current : 0,
      });
    }
  };

  const handleChangeRosBaud = (baud: RosBaudSetting) => {
    setRosBaudSetting(baud);
    rosRef.current.setBaudSetting(baud);
  };

  const handleChangePocsagBaud = (baud: PagerBaudSetting) => {
    setPocsagBaud(baud);
    pagerRef.current.setBaudSetting(baud);
  };

  const handleChangeWefaxLpm = (lpm: 60 | 90 | 120) => {
    setWefaxLpm(lpm);
    wefaxRef.current.setLpm(lpm);
  };

  const handleToggleWefaxAutoTrigger = () => {
    const next = !wefaxAutoTrigger;
    setWefaxAutoTrigger(next);
    wefaxRef.current.setAutoTrigger(next);
    setWefaxState(wefaxRef.current.state);
    setWefaxStartLabel(wefaxRef.current.startSignalLabel);
  };

  const handleForceWefaxStart = () => {
    wefaxRef.current.forceStart();
    setWefaxState(wefaxRef.current.state);
    setWefaxStartLabel(wefaxRef.current.startSignalLabel);
  };

  const handleRearmWefax = () => {
    wefaxRef.current.rearm();
    setWefaxState(wefaxRef.current.state);
    setWefaxStartLabel(wefaxRef.current.startSignalLabel);
  };

  const handleToggleSstvAutoTrigger = () => {
    const next = !sstvAutoTrigger;
    setSstvAutoTrigger(next);
    sstvRef.current.setAutoTrigger(next);
    setSstvState(sstvRef.current.state);
    setSstvStartLabel(sstvRef.current.startSignalLabel);
  };

  const handleForceSstvStart = () => {
    sstvRef.current.forceStart();
    setSstvState(sstvRef.current.state);
    setSstvStartLabel(sstvRef.current.startSignalLabel);
  };

  const handleRearmSstv = () => {
    sstvRef.current.rearm();
    setSstvState(sstvRef.current.state);
    setSstvStartLabel(sstvRef.current.startSignalLabel);
  };

  const handleToggleAptAutoTrigger = () => {
    const next = !aptAutoTrigger;
    setAptAutoTrigger(next);
    aptRef.current.setAutoTrigger(next);
    setAptState(aptRef.current.state);
    setAptStartLabel(aptRef.current.startSignalLabel);
  };

  const handleForceAptStart = () => {
    aptRef.current.forceStart();
    setAptState(aptRef.current.state);
    setAptStartLabel(aptRef.current.startSignalLabel);
  };

  const handleRearmApt = () => {
    aptRef.current.rearm();
    setAptState(aptRef.current.state);
    setAptStartLabel(aptRef.current.startSignalLabel);
  };

  const syncSatUi = () => {
    const cur = satRef.current.getState();
    setSatState({
      ...cur,
      constellation: new Float32Array(cur.constellation),
      imageLines: [...cur.imageLines],
      packets: [...cur.packets],
    });
  };

  const handleToggleSatAutoTrigger = () => {
    satRef.current.setAutoTrigger(!satRef.current.autoTrigger);
    syncSatUi();
  };

  const handleForceSatStart = () => {
    satRef.current.forceStart();
    syncSatUi();
  };

  const handleRearmSat = () => {
    satRef.current.rearm();
    syncSatUi();
  };

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[#07090E] text-slate-100 flex flex-col">
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        sourceStatus={sourceStatus}
        onOpenConnect={() => {
          void refreshSoundcards();
          setConnectOpen(true);
        }}
        onOpenWeather={() => setWeatherOpen(true)}
      />

      {/* Mobile tab strip */}
      <div className="flex md:hidden border-b border-slate-800 bg-[#0B0E17] px-3 py-2 gap-2 overflow-x-auto">
        {(
          [
            { id: 'receiver', label: 'Récepteur' },
            { id: 'decoders', label: 'Décodeurs' },
            { id: 'scanner', label: 'Scanner' },
            { id: 'guide', label: 'Guide Matériel' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap ${
              activeTab === item.id
                ? 'bg-cyan-500 text-slate-950 font-semibold'
                : 'text-slate-400 bg-[#07090E]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex-1 flex flex-col lg:flex-row min-h-0 lg:overflow-hidden">
        <PresetSidebar
          currentFreqHz={tuneFreqHz}
          currentMode={mode}
          activePresetId={activePresetId}
          onSelectPreset={(p) => {
            handleSelectPreset(p);
            if (activeTab === 'guide') setActiveTab('receiver');
          }}
          onSelectHamBandMode={handleSelectHamBandMode}
          bookmarks={bookmarks}
          onSaveBookmark={handleSaveBookmark}
          onSelectBookmark={(bm) => {
            setActivePresetId(null);
            setMode(bm.mode);
            setBandwidthHz(bm.bandwidthHz);
            setTuneFreqHz(bm.frequencyHz);
            void applyCenterFrequency(bm.frequencyHz, bm.bandwidthHz);
            if (activeTab === 'guide') setActiveTab('receiver');
          }}
          onUpdateBookmark={handleUpdateBookmark}
          onDeleteBookmark={(id) =>
            setBookmarks((prev) => prev.filter((b) => b.id !== id))
          }
        />

        <main className="flex-1 min-w-0 min-h-0 p-4 lg:p-5 space-y-4 overflow-y-auto">
          {activeTab !== 'guide' && (
            <TunerBar
              tuneFreqHz={tuneFreqHz}
              onTuneFreq={handleTuneFreq}
              vfoStepHz={vfoStepHz}
              onChangeVfoStep={setVfoStepHz}
              mode={mode}
              onChangeMode={(m) => handleChangeMode(m)}
              bandwidthHz={bandwidthHz}
              onChangeBandwidth={setBandwidthHz}
              signalDb={signalDb}
              vuLiveRef={vuLiveRef}
              squelchOpen={squelchOpen}
              audioActive={audioActive}
              onToggleAudio={() => void handleToggleAudio()}
              soundcardActive={sourceStatus.type === 'soundcard' && sourceStatus.connected}
              onToggleSoundcard={handleToggleSoundcard}
              volume={volume}
              muted={muted}
              onChangeVolume={handleChangeVolume}
              squelchDb={squelchDb}
              onChangeSquelch={setSquelchDb}
              autoGain={autoGain}
              gainDb={gainDb}
              onChangeGain={handleChangeGain}
              useRecommendedGain={useRecommendedGain}
              onToggleRecommendedGain={handleToggleRecommendedGain}
              recommendedGainDb={getRecommendedRtlGainDb({
                frequencyHz: tuneFreqHz,
                mode,
                port: tuneFreqHz < DIRECT_SAMPLING_CUTOFF_HZ ? 'HF' : 'UV',
              })}
              recording={recording}
              onToggleRecord={() => void handleToggleRecord()}
              lastRecordingUrl={lastRecordingUrl}
            />
          )}

          {activeTab === 'receiver' && (
            <>
              <SpectrumWaterfall
                spectrumDb={spectrumDb}
                spectrumLiveRef={spectrumLiveRef}
                spectrumSeqRef={spectrumSeqRef}
                centerFreqHz={centerFreqHz}
                tuneFreqHz={tuneFreqHz}
                markerFreqHz={
                  sourceStatus.type === 'soundcard'
                    ? mode === 'IBP'
                      ? tuneFreqHz + 700
                      : centerFreqHz
                    : tuneFreqHz
                }
                sampleRateHz={sourceStatus.sampleRateHz}
                bandwidthHz={sourceStatus.type === 'soundcard' && mode === 'IBP' ? 700 : bandwidthHz}
                colormap={colormap}
                onChangeColormap={setColormap}
                fftSize={fftSize}
                onChangeFftSize={setFftSize}
                onTuneFreq={(freq) => handleTuneFreq(freq, false)}
                onCenterFreq={handleCenterFreq}
                vfoStepHz={vfoStepHz}
                canChangeSampleRate={
                  (sourceStatus.type === 'webusb' || sourceStatus.type === 'rtltcp') &&
                  sourceStatus.connected
                }
                onChangeSampleRate={(r) => void handleChangeSampleRate(r)}
                rttyOverlay={
                  sourceStatus.type === 'soundcard' &&
                  (mode === 'RTTY' || mode === 'JTTY') &&
                  rttyTelemetry
                    ? {
                        centerHz: rttyTelemetry.effectiveCenterHz ?? rttyConfig.centerHz,
                        markHz: rttyTelemetry.markHz,
                        spaceHz: rttyTelemetry.spaceHz,
                        shiftHz: rttyConfig.shiftHz,
                        baudRate: rttyConfig.baudRate,
                        reverse: rttyConfig.reverse,
                        snrDb: rttyTelemetry.snrDb,
                        framingPct: rttyTelemetry.framingPct ?? 0,
                        locked: rttyCarrierLocked,
                        callsign: rttyTelemetry.callsign,
                        snippet: rttyTelemetry.snippet,
                        otherPeaks: rttyTelemetry.otherPeaks,
                        audioBaseFreqHz: tuneFreqHz,
                        isLsb: false,
                      }
                    : null
                }
                onSelectRttyAudioHz={(audioHz) => handleUpdateRttyConfig({ centerHz: audioHz })}
              />

              <DecoderPanel
                mode={mode}
                tuneFreqHz={tuneFreqHz}
                onSelectMode={(m, freq) => handleChangeMode(m, freq)}
                aircraft={mode === 'UAT' || mode === 'FLARM' ? extraAircraft : aircraft}
                aprsPackets={aprsPackets}
                aisVessels={aisVessels}
                ookFrames={ookFrames}
                morseText={morseText}
                morseWpm={morseWpm}
                morseToneActive={morseToneActive}
                rttyText={rttyText}
                rttyConfig={rttyConfig}
                rttyTelemetry={rttyTelemetry}
                rttyCarrierLocked={rttyCarrierLocked}
                rttyAutoNotice={rttyAutoNotice}
                onUpdateRttyConfig={handleUpdateRttyConfig}
                onAutoAlignRtty={handleAutoAlignRtty}
                onAutoDetectRtty={handleAutoDetectRtty}
                kbdText={kbdText}
                kbdLockedHz={kbdLockedHz}
                kbdSnrDb={kbdSnrDb}
                hellColumns={hellColumns}
                hellCarrierLocked={hellCarrierLocked}
                sstvLines={sstvLines}
                sstvTotalLines={sstvTotalLines}
                sstvToneHz={sstvToneHz}
                sstvState={sstvState}
                sstvStartLabel={sstvStartLabel}
                sstvAutoTrigger={sstvAutoTrigger}
                onToggleSstvAutoTrigger={handleToggleSstvAutoTrigger}
                onForceSstvStart={handleForceSstvStart}
                onRearmSstv={handleRearmSstv}
                aptLines={aptLines}
                aptTotalLines={aptTotalLines}
                aptState={aptState}
                aptStartLabel={aptStartLabel}
                aptAutoTrigger={aptAutoTrigger}
                onToggleAptAutoTrigger={handleToggleAptAutoTrigger}
                onForceAptStart={handleForceAptStart}
                onRearmApt={handleRearmApt}
                digitalMessages={digitalMessages}
                digitalDecoding={digitalDecoding}
                isDemoSource={sourceStatus.type === 'demo'}
                onTestWsprDemo={() => {
                  digitalRef.current.triggerDemoWsprTest();
                  setDigitalDecoding(digitalRef.current.isDecoding());
                }}
                subBandDb={subBandDb}
                slotProgress={slotProgress}
                periodSec={periodSec}
                rosMessages={rosMessages}
                rosBaudSetting={rosBaudSetting}
                rosDetectedBaud={rosDetectedBaud}
                rosHopCount={rosHopCount}
                onChangeRosBaud={handleChangeRosBaud}
                satState={satState}
                onToggleSatAutoTrigger={handleToggleSatAutoTrigger}
                onForceSatStart={handleForceSatStart}
                onRearmSat={handleRearmSat}
                scopeTelemetry={scopeTelemetry}
                pocsagBaud={pocsagBaud}
                onChangePocsagBaud={handleChangePocsagBaud}
                acarsMessages={acarsMessages}
                showAcarsCrcErrors={showAcarsCrcErrors}
                onToggleShowAcarsCrcErrors={() => {
                  setShowAcarsCrcErrors((prev) => {
                    const next = !prev;
                    aviationRef.current.setShowAcarsCrcErrors(next);
                    return next;
                  });
                }}
                onExportAcarsWav={handleExportAcarsWav}
                sondes={sondes}
                dscMessages={dscMessages}
                pagerMessages={pagerMessages}
                dvFrames={dvFrames}
                utilityFrames={utilityFrames}
                wefaxLines={wefaxLines}
                wefaxWidth={wefaxRef.current.width}
                wefaxTotalLines={wefaxTotalLines}
                wefaxToneHz={wefaxToneHz}
                wefaxLpm={wefaxLpm}
                wefaxState={wefaxState}
                wefaxStartLabel={wefaxStartLabel}
                wefaxAutoTrigger={wefaxAutoTrigger}
                onToggleWefaxAutoTrigger={handleToggleWefaxAutoTrigger}
                onForceWefaxStart={handleForceWefaxStart}
                onRearmWefax={handleRearmWefax}
                onChangeWefaxLpm={handleChangeWefaxLpm}
                onClearDecoder={handleClearDecoder}
                onOpenSatTracker={() => setSatTrackerOpen(true)}
                chuState={chuState}
                ibpState={ibpState}
                mfskState={mfskState}
                fsqState={fsqState}
                rdsState={rdsState}
                ndbState={ndbState}
                loraState={loraState}
                onChangeMfskCenterHz={(hz) => {
                  mfskRef.current.setCenterHz(hz);
                  const ms = mfskRef.current.getState();
                  setMfskState({ ...ms, toneBarsDb: new Float32Array(ms.toneBarsDb) });
                }}
                onChangeFsqCenterHz={(hz) => {
                  fsqRef.current.setCenterHz(hz);
                  const fs = fsqRef.current.getState();
                  setFsqState({ ...fs, toneBarsDb: new Float32Array(fs.toneBarsDb) });
                }}
                onChangeFsqBaud={(b) => {
                  fsqRef.current.setBaudRate(b);
                  const fs = fsqRef.current.getState();
                  setFsqState({ ...fs, toneBarsDb: new Float32Array(fs.toneBarsDb) });
                }}
                wwvbState={wwvbState}
                sitorState={sitorState}
                throbState={throbState}
                ctcssState={ctcssState}
                onChangeWwvbProto={(p) => {
                  wwvbRef.current.setProtocol(p);
                  setWwvbState(wwvbRef.current.getState());
                }}
                onChangeSitorCenterHz={(hz) => {
                  sitorRef.current.setCenterHz(hz);
                  setSitorState(sitorRef.current.getState());
                }}
                onToggleSitorReverse={() => {
                  sitorRef.current.setReverse(!sitorRef.current.getState().reverse);
                  setSitorState(sitorRef.current.getState());
                }}
                onChangeThrobCenterHz={(hz) => {
                  throbRef.current.setCenterHz(hz);
                  const ts = throbRef.current.getState();
                  setThrobState({ ...ts, toneBarsDb: new Float32Array(ts.toneBarsDb) });
                }}
                onChangeThrobSpeed={(s) => {
                  throbRef.current.setSpeed(s);
                  const ts = throbRef.current.getState();
                  setThrobState({ ...ts, toneBarsDb: new Float32Array(ts.toneBarsDb) });
                }}
              />
            </>
          )}

          {activeTab === 'decoders' && (
            <DecoderPanel
              mode={mode}
              tuneFreqHz={tuneFreqHz}
              onSelectMode={(m, freq) => handleChangeMode(m, freq)}
              aircraft={mode === 'UAT' || mode === 'FLARM' ? extraAircraft : aircraft}
              aprsPackets={aprsPackets}
              aisVessels={aisVessels}
              ookFrames={ookFrames}
              morseText={morseText}
              morseWpm={morseWpm}
              morseToneActive={morseToneActive}
              rttyText={rttyText}
              rttyConfig={rttyConfig}
              rttyTelemetry={rttyTelemetry}
              rttyCarrierLocked={rttyCarrierLocked}
              rttyAutoNotice={rttyAutoNotice}
              onUpdateRttyConfig={handleUpdateRttyConfig}
              onAutoAlignRtty={handleAutoAlignRtty}
              onAutoDetectRtty={handleAutoDetectRtty}
              kbdText={kbdText}
              kbdLockedHz={kbdLockedHz}
              kbdSnrDb={kbdSnrDb}
              hellColumns={hellColumns}
              hellCarrierLocked={hellCarrierLocked}
              sstvLines={sstvLines}
              sstvTotalLines={sstvTotalLines}
              sstvToneHz={sstvToneHz}
              sstvState={sstvState}
              sstvStartLabel={sstvStartLabel}
              sstvAutoTrigger={sstvAutoTrigger}
              onToggleSstvAutoTrigger={handleToggleSstvAutoTrigger}
              onForceSstvStart={handleForceSstvStart}
              onRearmSstv={handleRearmSstv}
              aptLines={aptLines}
              aptTotalLines={aptTotalLines}
              aptState={aptState}
              aptStartLabel={aptStartLabel}
              aptAutoTrigger={aptAutoTrigger}
              onToggleAptAutoTrigger={handleToggleAptAutoTrigger}
              onForceAptStart={handleForceAptStart}
              onRearmApt={handleRearmApt}
              digitalMessages={digitalMessages}
              digitalDecoding={digitalDecoding}
              isDemoSource={sourceStatus.type === 'demo'}
              onTestWsprDemo={() => {
                digitalRef.current.triggerDemoWsprTest();
                setDigitalDecoding(digitalRef.current.isDecoding());
              }}
              subBandDb={subBandDb}
              slotProgress={slotProgress}
              periodSec={periodSec}
              rosMessages={rosMessages}
              rosBaudSetting={rosBaudSetting}
              rosDetectedBaud={rosDetectedBaud}
              rosHopCount={rosHopCount}
              onChangeRosBaud={handleChangeRosBaud}
              satState={satState}
              onToggleSatAutoTrigger={handleToggleSatAutoTrigger}
              onForceSatStart={handleForceSatStart}
              onRearmSat={handleRearmSat}
              scopeTelemetry={scopeTelemetry}
              pocsagBaud={pocsagBaud}
              onChangePocsagBaud={handleChangePocsagBaud}
              acarsMessages={acarsMessages}
              showAcarsCrcErrors={showAcarsCrcErrors}
              onToggleShowAcarsCrcErrors={() => {
                setShowAcarsCrcErrors((prev) => {
                  const next = !prev;
                  aviationRef.current.setShowAcarsCrcErrors(next);
                  return next;
                });
              }}
              onExportAcarsWav={handleExportAcarsWav}
              sondes={sondes}
              dscMessages={dscMessages}
              pagerMessages={pagerMessages}
              dvFrames={dvFrames}
              utilityFrames={utilityFrames}
              wefaxLines={wefaxLines}
              wefaxWidth={wefaxRef.current.width}
              wefaxTotalLines={wefaxTotalLines}
              wefaxToneHz={wefaxToneHz}
              wefaxLpm={wefaxLpm}
              wefaxState={wefaxState}
              wefaxStartLabel={wefaxStartLabel}
              wefaxAutoTrigger={wefaxAutoTrigger}
              onToggleWefaxAutoTrigger={handleToggleWefaxAutoTrigger}
              onForceWefaxStart={handleForceWefaxStart}
              onRearmWefax={handleRearmWefax}
              onChangeWefaxLpm={handleChangeWefaxLpm}
              onClearDecoder={handleClearDecoder}
              onOpenSatTracker={() => setSatTrackerOpen(true)}
              chuState={chuState}
              ibpState={ibpState}
              mfskState={mfskState}
              fsqState={fsqState}
              rdsState={rdsState}
              ndbState={ndbState}
              loraState={loraState}
              onChangeMfskCenterHz={(hz) => {
                mfskRef.current.setCenterHz(hz);
                const ms = mfskRef.current.getState();
                setMfskState({ ...ms, toneBarsDb: new Float32Array(ms.toneBarsDb) });
              }}
              onChangeFsqCenterHz={(hz) => {
                fsqRef.current.setCenterHz(hz);
                const fs = fsqRef.current.getState();
                setFsqState({ ...fs, toneBarsDb: new Float32Array(fs.toneBarsDb) });
              }}
              onChangeFsqBaud={(b) => {
                fsqRef.current.setBaudRate(b);
                const fs = fsqRef.current.getState();
                setFsqState({ ...fs, toneBarsDb: new Float32Array(fs.toneBarsDb) });
              }}
              wwvbState={wwvbState}
              sitorState={sitorState}
              throbState={throbState}
              ctcssState={ctcssState}
              onChangeWwvbProto={(p) => {
                wwvbRef.current.setProtocol(p);
                setWwvbState(wwvbRef.current.getState());
              }}
              onChangeSitorCenterHz={(hz) => {
                sitorRef.current.setCenterHz(hz);
                setSitorState(sitorRef.current.getState());
              }}
              onToggleSitorReverse={() => {
                sitorRef.current.setReverse(!sitorRef.current.getState().reverse);
                setSitorState(sitorRef.current.getState());
              }}
              onChangeThrobCenterHz={(hz) => {
                throbRef.current.setCenterHz(hz);
                const ts = throbRef.current.getState();
                setThrobState({ ...ts, toneBarsDb: new Float32Array(ts.toneBarsDb) });
              }}
              onChangeThrobSpeed={(s) => {
                throbRef.current.setSpeed(s);
                const ts = throbRef.current.getState();
                setThrobState({ ...ts, toneBarsDb: new Float32Array(ts.toneBarsDb) });
              }}
            />
          )}

          {activeTab === 'scanner' && (
            <ScannerPanel
              spectrumDb={spectrumDb}
              centerFreqHz={centerFreqHz}
              sampleRateHz={sourceStatus.sampleRateHz}
              onTuneAndListen={(freq, suggested) => {
                handleChangeMode(suggested, freq);
                setActiveTab('receiver');
              }}
            />
          )}

          {activeTab === 'guide' && (
            <HardwareGuide onOpenConnect={() => setConnectOpen(true)} />
          )}
        </main>
      </div>

      <HardwareModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        sourceStatus={sourceStatus}
        onConnectWebUsb={handleConnectWebUsb}
        onConnectRtlTcp={handleConnectRtlTcp}
        onLoadIqFile={handleLoadIqFile}
        onUseDemo={handleUseDemo}
        soundcardDevices={soundcardDevices}
        selectedSoundcardId={selectedSoundcardId}
        onChangeSoundcardId={setSelectedSoundcardId}
        onRefreshSoundcards={refreshSoundcards}
        onConnectSoundcard={handleConnectSoundcard}
        r828dXtal={r828dXtal}
        r828dInput={r828dInput}
        r828dBiasTee={r828dBiasTee}
        onChangeR828d={handleChangeR828d}
      />

      <SatellitePassModal
        open={satTrackerOpen}
        onClose={() => setSatTrackerOpen(false)}
        currentMode={mode}
        onTuneSatellite={(freqHz, satMode, bwHz) => {
          setActivePresetId(null);
          setMode(satMode);
          setBandwidthHz(bwHz);
          setTuneFreqHz(freqHz);
          void applyCenterFrequency(freqHz, bwHz);
          fftRef.current.resetHistory();
        }}
      />

      <WeatherStationModal
        open={weatherOpen}
        onClose={() => setWeatherOpen(false)}
      />
    </div>
  );
}
