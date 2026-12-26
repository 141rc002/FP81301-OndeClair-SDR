export type DemodMode =
  // 1. Analogiques de base
  | 'WFM'
  | 'NFM'
  | 'AM'
  | 'USB'
  | 'LSB'
  | 'CW'
  // 2. Numériques Radioamateurs - Signaux faibles & balises
  | 'FT8'
  | 'FT4'
  | 'FT2'
  | 'JS8'
  | 'ROS'
  | 'WSPR'
  | 'JT65'
  | 'JT9'
  | 'FST4'
  | 'Q65'
  // 2. Numériques Radioamateurs - Modes conversationnels clavier
  | 'RTTY'
  | 'JTTY'
  | 'PSK31'
  | 'PSK63'
  | 'PSK125'
  | 'OLIVIA'
  | 'CONTESTIA'
  | 'DOMINOEX'
  | 'THOR'
  | 'MT63'
  | 'HELL'
  // 2. Numériques Radioamateurs - Voix numérique
  | 'DMR'
  | 'DSTAR'
  | 'C4FM'
  | 'FREEDV'
  | 'M17'
  // 2. Numériques Radioamateurs - Images & Données
  | 'SSTV'
  | 'APRS'
  | 'VARA'
  | 'PACTOR'
  | 'ARDOP'
  | 'WINMOR'
  // 3. Aviation & Aérospatiale
  | 'ADSB'
  | 'UAT'
  | 'ACARS'
  | 'VDL2'
  | 'HFDL'
  | 'FLARM'
  | 'RADIOSONDE'
  // 4. Maritime
  | 'AIS'
  | 'NAVTEX'
  | 'WEFAX'
  | 'DSC'
  | 'INMARSAT'
  // 5. Réseaux professionnels, Sécurité & Utilitaires
  | 'TETRA'
  | 'P25'
  | 'NXDN'
  | 'POCSAG'
  | 'FLEX'
  | 'STANAG'
  | 'ALE'
  // 6. Satellites & Météo
  | 'APT'
  | 'LRPT'
  | 'HRPT'
  | 'IRIDIUM'
  // 7. Domotique, Capteurs & Broadcast numérique
  | 'OOK433'
  | 'TPMS'
  | 'AMR'
  | 'DAB'
  | 'DRM'
  // 8. Temps, Balises & Modes avancés
  | 'CHU'
  | 'MFSK32'
  | 'FSQ'
  | 'IBP'
  | 'RDS'
  | 'NDB'
  | 'LORA'
  | 'WWVB'
  | 'SITOR'
  | 'THROB'
  | 'SYNOP'
  | 'CTCSS';

export type AntennaPort = 'UV' | 'HF';

export type PresetGroup =
  | 'general'
  | 'time'
  | 'ham'
  | 'wefax'
  | 'satellites'
  | 'aviation'
  | 'maritime'
  | 'pro'
  | 'ism';

export type SourceType = 'demo' | 'webusb' | 'rtltcp' | 'soundcard' | 'iqfile';

export type ColormapId = 'cyan' | 'viridis' | 'thermal' | 'classic';

export type ActiveTab = 'receiver' | 'decoders' | 'scanner' | 'guide';

export const STATION_QTH = {
  callsign: 'FP81301',
  locator: 'GN16vs',
  name: 'Saint-Pierre-et-Miquelon',
  lat: 46.775,
  lon: -56.178,
} as const;

export interface RadioPreset {
  id: string;
  name: string;
  category: string;
  group: PresetGroup;
  frequencyHz: number;
  mode: DemodMode;
  bandwidthHz: number;
  port: AntennaPort;
  description: string;
  scanRangeHz?: [number, number];
}

export interface HamBandEntry {
  id: string;
  label: string;
  rangeLabel: string;
  port: AntennaPort;
  voiceFreqHz: number;
  voiceMode: 'LSB' | 'USB' | 'AM';
  cwFreqHz: number;
  rttyFreqHz: number;
  jttyFreqHz: number;
  ft8FreqHz: number;
  ft4FreqHz: number;
  ft2FreqHz: number;
  js8FreqHz: number;
  rosFreqHz: number;
  wsprFreqHz: number;
  psk31FreqHz: number;
  sstvFreqHz: number;
}

export interface DigitalMessage {
  id: string;
  utc: string;
  mode: string;
  snrDb: number;
  dtSec: number;
  audioFreqHz: number;
  message: string;
  country?: string;
  distanceKm?: number;
  distanceExact?: boolean;
  dxGrid?: string;
}

export interface Bookmark {
  id: string;
  label: string;
  frequencyHz: number;
  mode: DemodMode;
  bandwidthHz: number;
  createdAt: number;
}

export interface AdsbAircraft {
  icao: string;
  callsign: string;
  altitudeFt: number | null;
  speedKts: number | null;
  headingDeg: number | null;
  lat: number | null;
  lon: number | null;
  rssiDb: number;
  frames: number;
  lastSeen: number;
}

export interface AprsPacket {
  id: string;
  timestamp: string;
  source: string;
  destination: string;
  path: string;
  payload: string;
  symbol: string;
  rssiDb: number;
  lat?: number;
  lon?: number;
}

export interface AisVessel {
  mmsi: string;
  name: string;
  vesselType: string;
  speedKts: number;
  courseDeg: number;
  lat: number;
  lon: number;
  lastSeen: number;
}

export interface OokFrame {
  id: string;
  timestamp: string;
  protocol: string;
  deviceId: string;
  channel: number;
  temperatureC?: number;
  humidityPct?: number;
  pressureKpa?: number;
  meterValue?: string;
  batteryOk?: boolean;
  detail?: string;
  rawHex: string;
  pulseCount: number;
}

export interface AcarsMessage {
  id: string;
  timestamp: string;
  mode: 'ACARS' | 'VDL2' | 'HFDL';
  flight: string;
  tail: string;
  label: string;
  text: string;
  freqInfo: string;
  crcOk?: boolean;
  repaired?: boolean;
  crcExpected?: string;
  crcActual?: string;
  syncType?: string;
}

export interface RadiosondeFrame {
  id: string;
  sondeId: string;
  type: string;
  altitudeM: number;
  tempC: number;
  humidityPct: number;
  pressureHpa: number;
  windKts: number;
  lat: number;
  lon: number;
  lastSeen: number;
}

export interface DscMessage {
  id: string;
  timestamp: string;
  mmsi: string;
  category: 'Routine' | 'Sécurité' | 'Urgence' | 'Détresse';
  format: string;
  channelInfo: string;
  band: string;
}

export interface PagerMessage {
  id: string;
  timestamp: string;
  protocol: 'POCSAG' | 'FLEX';
  baud: number;
  capcode: string;
  func: string;
  message: string;
}

export interface RttyConfig {
  baudRate: number;
  shiftHz: number;
  centerHz: number;
  reverse: boolean;
  uos: boolean;
  afc?: boolean;
}

export interface RttyStationHit {
  callsign: string;
  freqHz: number;
  count: number;
  lastSeen: number;
}

export interface RttyTelemetry {
  markHz: number;
  spaceHz: number;
  effectiveCenterHz?: number;
  afcOffsetHz?: number;
  markDb: number;
  spaceDb: number;
  snrDb: number;
  measuredBaud?: number;
  measuredShiftHz?: number;
  isBimodalFsk?: boolean;
  fmHist?: Float32Array;
  audioDropouts?: number;
  framingPct?: number;
  polaritySuspect?: boolean;
  callsign?: string;
  snippet?: string;
  otherPeaks?: number[];
  stations?: RttyStationHit[];
  spectrumDb: Float32Array;
}

export interface DigitalVoiceFrame {
  id: string;
  timestamp: string;
  protocol: string;
  syncStatus: string;
  sourceId: string;
  talkgroup: string;
  codecInfo: string;
  encrypted: boolean;
  snrDb: number;
}

export interface UtilityFrame {
  id: string;
  timestamp: string;
  mode: string;
  syncState: string;
  baudOrBw: string;
  summary: string;
  snrDb: number;
}

export interface SatellitePacketLog {
  id: string;
  timestamp: string;
  satellite: string;
  vcduCounter: number;
  apid: string;
  syncWordHex: string;
  snrDb: number;
  evmPct: number;
  status: string;
}

export interface SatelliteDecoderState {
  mode: 'LRPT' | 'HRPT' | 'IRIDIUM';
  captureState: 'WAIT_PASS' | 'RECEIVING';
  autoTrigger: boolean;
  startSignalLabel: string;
  pllLocked: boolean;
  snrDb: number;
  evmPct: number;
  symbolRateKsps: number;
  caduSyncCount: number;
  burstCount: number;
  vcduCount: number;
  constellation: Float32Array; // interleaved I, Q pairs [-1.5..1.5]
  imageLines: Uint8ClampedArray[]; // RGB strips (width * 3)
  totalLines: number;
  imageWidth: number;
  packets: SatellitePacketLog[];
}

export interface AcarsMultiChannelStatus {
  freqHz: number;
  label: string;
  active: boolean;
  isPrimary: boolean;
  locked: boolean;
  carrierActive?: boolean;
  count: number;
}

export interface AcarsDiagTelemetry {
  prekeyActive: boolean;
  prekeyCount: number;
  syncActive: boolean;
  syncCount: number;
  lastSyncType: string;
  crcOkCount: number;
  crcErrorCount: number;
  clockLocked: boolean;
  carrierSkewHz: number;
}

export interface NxdnDiagTelemetry {
  fswCount: number;
  lichOkCount: number;
  crcOkCount: number;
  crcErrCount: number;
  lastRan: number | null;
  lastRfct: string;
  lastDir: string;
  lastCipher: string;
  lastMsgType: string;
  polarityInverted: boolean;
  carrierActive: boolean;
  signalDb: number;
  measuredPeakHz: number;
  msSinceLastFsw: number | null;
}

export interface DmrDiagTelemetry {
  syncCount: number;
  slotTypeOkCount: number;
  lcOkCount: number;
  lastColorCode: number | null;
  lastDataType: string;
  lastSyncKind: string;
  lastDir: string;
  lastSrcId: string;
  lastDstId: string;
  polarityInverted: boolean;
  carrierActive: boolean;
  signalDb: number;
  measuredPeakHz: number;
  msSinceLastSync: number | null;
}

export interface SignalScopeTelemetry {
  subBandDb: Float32Array;
  constellation: Float32Array;
  peakFreqHz: number;
  snrDb: number;
  carrierLocked: boolean;
  activeBaudLabel: string;
  activityPct: number;
  acarsChannels?: AcarsMultiChannelStatus[];
  acarsDiag?: AcarsDiagTelemetry;
  nxdnDiag?: NxdnDiagTelemetry;
  dmrDiag?: DmrDiagTelemetry;
}

export interface ScanPeak {
  frequencyHz: number;
  powerDb: number;
  suggestedMode: DemodMode;
  label: string;
}

export interface SourceStatus {
  type: SourceType;
  connected: boolean;
  label: string;
  detail: string;
  sampleRateHz: number;
  directSampling: boolean;
  error?: string;
}
