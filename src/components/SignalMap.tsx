import { useEffect, useMemo, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  AdsbAircraft,
  AisVessel,
  AprsPacket,
  RadiosondeFrame,
  STATION_QTH,
} from '../types/sdr';

export interface MapMarkerItem {
  id: string;
  kind: 'ais' | 'adsb' | 'aprs' | 'qth' | 'sonde';
  title: string;
  subtitle: string;
  lat: number;
  lon: number;
  headingDeg: number;
  details: { label: string; value: string }[];
  mmsi?: string;
}

interface VesselLookupInfo {
  mmsi: string;
  name: string | null;
  hasPhoto: boolean;
  photoApiUrl: string | null;
  vesselFinderUrl: string;
  marineTrafficUrl: string;
  shipSpottingUrl: string;
}

interface SignalMapProps {
  vessels: AisVessel[];
  aircraft: AdsbAircraft[];
  aprsPackets: AprsPacket[];
  sondes?: RadiosondeFrame[];
  focusCoord: { lat: number; lon: number } | null;
}

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string) || '';

function MapCameraController({
  focusCoord,
}: {
  focusCoord: { lat: number; lon: number } | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || !focusCoord) return;
    map.panTo({ lat: focusCoord.lat, lng: focusCoord.lon });
    if ((map.getZoom() ?? 5) < 9) {
      map.setZoom(10);
    }
  }, [map, focusCoord]);

  return null;
}

function InteractiveSignalMarker({
  item,
  isSelected,
  onSelect,
  onClose,
}: {
  item: MapMarkerItem;
  isSelected: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [vesselInfo, setVesselInfo] = useState<VesselLookupInfo | null>(null);
  const [vesselLoading, setVesselLoading] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);

  useEffect(() => {
    if (!isSelected || item.kind !== 'ais' || !item.mmsi) {
      return;
    }
    const controller = new AbortController();
    setVesselLoading(true);
    setPhotoFailed(false);
    fetch(`/api/vessel/${encodeURIComponent(item.mmsi)}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<VesselLookupInfo>) : null))
      .then((data) => {
        if (data) setVesselInfo(data);
      })
      .catch(() => {
        // Keep fallback external links silently
      })
      .finally(() => {
        if (!controller.signal.aborted) setVesselLoading(false);
      });

    return () => controller.abort();
  }, [isSelected, item.kind, item.mmsi]);

  const color =
    item.kind === 'qth'
      ? '#c084fc'
      : item.kind === 'sonde'
      ? '#f43f5e'
      : item.kind === 'ais'
      ? '#06b6d4'
      : item.kind === 'adsb'
      ? '#f59e0b'
      : '#10b981';

  const isAis = item.kind === 'ais' && Boolean(item.mmsi);
  const displayTitle =
    isAis && item.title.startsWith('MMSI ') && vesselInfo?.name ? vesselInfo.name : item.title;
  const vfUrl =
    vesselInfo?.vesselFinderUrl ||
    (item.mmsi ? `https://www.vesselfinder.com/vessels/details/${item.mmsi}` : '');
  const mtUrl =
    vesselInfo?.marineTrafficUrl ||
    (item.mmsi ? `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${item.mmsi}` : '');
  const ssUrl =
    vesselInfo?.shipSpottingUrl ||
    (item.mmsi ? `https://www.shipspotting.com/photos/search?mmsi=${item.mmsi}` : '');

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: item.lat, lng: item.lon }}
        title={displayTitle}
        onClick={onSelect}
      >
        <div className="flex flex-col items-center cursor-pointer select-none">
          <div
            className="w-7 h-7 rounded-full flex items-center justify-center shadow-lg border"
            style={{
              backgroundColor: '#0B0E17',
              borderColor: color,
              transform: item.kind === 'qth' || item.kind === 'sonde' ? 'none' : `rotate(${item.headingDeg}deg)`,
            }}
          >
            {item.kind === 'qth' ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2">
                <path d="M12 2v20M6 8l6-6 6 6M4 14h16" />
              </svg>
            ) : item.kind === 'sonde' ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill={color}>
                <circle cx="12" cy="9" r="6" />
                <path d="M12 15v6" stroke={color} strokeWidth="2" />
              </svg>
            ) : item.kind === 'ais' ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill={color}>
                <path d="M12 2L19 21L12 17L5 21L12 2Z" />
              </svg>
            ) : item.kind === 'adsb' ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill={color}>
                <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
              </svg>
            ) : (
              <div
                className="w-2.5 h-2.5 rounded-full"
                style={{ backgroundColor: color }}
              />
            )}
          </div>
          <span className="mt-0.5 px-1.5 py-0.5 rounded bg-[#07090E]/90 border border-slate-700/80 text-[10px] font-mono text-slate-100 whitespace-nowrap">
            {displayTitle}
          </span>
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={onClose} maxWidth={isAis ? 270 : 240}>
          <div className="p-1 text-slate-900 space-y-1.5 min-w-[180px]">
            <div className="font-semibold text-xs border-b border-slate-200 pb-1">
              {displayTitle}
              <div className="text-[11px] font-normal text-slate-500">
                {item.subtitle}
              </div>
            </div>

            {isAis && vesselLoading && (
              <div className="h-[104px] w-full rounded bg-slate-100 flex items-center justify-center text-[11px] text-slate-400">
                Recherche photo…
              </div>
            )}

            {isAis && !vesselLoading && vesselInfo?.hasPhoto && vesselInfo.photoApiUrl && !photoFailed && (
              <a
                href={vfUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Ouvrir la fiche du navire sur VesselFinder"
                className="block rounded overflow-hidden border border-slate-200 bg-slate-100"
              >
                <img
                  src={vesselInfo.photoApiUrl}
                  alt={displayTitle}
                  onError={() => setPhotoFailed(true)}
                  className="w-full h-[116px] object-cover block"
                />
              </a>
            )}

            <div className="space-y-0.5 text-[11px] font-mono tabular-nums">
              {item.details.map((d) => (
                <div key={d.label} className="flex justify-between gap-3">
                  <span className="text-slate-500 font-sans">{d.label}</span>
                  <span className="font-medium text-slate-900">{d.value}</span>
                </div>
              ))}
            </div>

            {isAis && (
              <div className="pt-1.5 border-t border-slate-200 flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] font-medium">
                <a
                  href={vfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-700 hover:underline"
                >
                  VesselFinder ↗
                </a>
                <a
                  href={mtUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-700 hover:underline"
                >
                  MarineTraffic ↗
                </a>
                <a
                  href={ssUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-700 hover:underline"
                >
                  Photos ↗
                </a>
              </div>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
}

export function SignalMap({
  vessels,
  aircraft,
  aprsPackets,
  sondes = [],
  focusCoord,
}: SignalMapProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const qthMarker: MapMarkerItem = useMemo(
    () => ({
      id: 'station-qth',
      kind: 'qth',
      title: `${STATION_QTH.callsign} · ${STATION_QTH.locator}`,
      subtitle: STATION_QTH.name,
      lat: STATION_QTH.lat,
      lon: STATION_QTH.lon,
      headingDeg: 0,
      details: [
        { label: 'Indicatif', value: STATION_QTH.callsign },
        { label: 'Maidenhead', value: STATION_QTH.locator },
        { label: 'Pos.', value: `${STATION_QTH.lat.toFixed(3)}, ${STATION_QTH.lon.toFixed(3)}` },
      ],
    }),
    []
  );

  const markers = useMemo<MapMarkerItem[]>(() => {
    const list: MapMarkerItem[] = [qthMarker];

    for (const v of vessels) {
      list.push({
        id: `ais-${v.mmsi}`,
        kind: 'ais',
        title: v.name,
        subtitle: `AIS · MMSI ${v.mmsi}`,
        lat: v.lat,
        lon: v.lon,
        headingDeg: v.courseDeg,
        mmsi: v.mmsi,
        details: [
          { label: 'Type', value: v.vesselType },
          { label: 'Vitesse', value: `${v.speedKts} nds` },
          { label: 'Cap', value: `${v.courseDeg}°` },
          { label: 'Pos.', value: `${v.lat.toFixed(3)}, ${v.lon.toFixed(3)}` },
        ],
      });
    }

    for (const a of aircraft) {
      if (a.lat !== null && a.lon !== null) {
        list.push({
          id: `adsb-${a.icao}`,
          kind: 'adsb',
          title: a.callsign !== '—' ? a.callsign : a.icao,
          subtitle: `Aviation · ICAO ${a.icao}`,
          lat: a.lat,
          lon: a.lon,
          headingDeg: a.headingDeg ?? 0,
          details: [
            { label: 'Altitude', value: a.altitudeFt !== null ? `${a.altitudeFt} ft` : '—' },
            { label: 'Vitesse', value: a.speedKts !== null ? `${a.speedKts} kts` : '—' },
            { label: 'Signal', value: `${a.rssiDb} dB` },
            { label: 'Pos.', value: `${a.lat.toFixed(3)}, ${a.lon.toFixed(3)}` },
          ],
        });
      }
    }

    for (const p of aprsPackets) {
      if (p.lat !== undefined && p.lon !== undefined) {
        list.push({
          id: `aprs-${p.id}`,
          kind: 'aprs',
          title: p.source,
          subtitle: `APRS · ${p.timestamp}`,
          lat: p.lat,
          lon: p.lon,
          headingDeg: 0,
          details: [
            { label: 'Dest.', value: p.destination },
            { label: 'Signal', value: `${p.rssiDb} dBFS` },
            { label: 'Pos.', value: `${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}` },
          ],
        });
      }
    }

    for (const s of sondes) {
      list.push({
        id: `sonde-${s.sondeId}`,
        kind: 'sonde',
        title: s.sondeId,
        subtitle: s.type,
        lat: s.lat,
        lon: s.lon,
        headingDeg: 0,
        details: [
          { label: 'Altitude', value: `${s.altitudeM} m` },
          { label: 'Temp.', value: `${s.tempC} °C` },
          { label: 'Pression', value: `${s.pressureHpa} hPa` },
          { label: 'Vent', value: `${s.windKts} nds` },
        ],
      });
    }

    return list;
  }, [qthMarker, vessels, aircraft, aprsPackets, sondes]);

  const initialCenter = useMemo(() => {
    if (focusCoord) return { lat: focusCoord.lat, lng: focusCoord.lon };
    return { lat: STATION_QTH.lat, lng: STATION_QTH.lon };
  }, [focusCoord]);

  if (!MAPS_API_KEY) {
    return (
      <div className="h-[320px] rounded-lg border border-slate-800 bg-[#07090E] flex items-center justify-center p-6 text-center text-xs text-slate-400">
        Clé Google Maps non configurée. Activez Google Maps pour afficher la carte interactive.
      </div>
    );
  }

  const targetCount = Math.max(0, markers.length - 1);

  return (
    <div className="h-[320px] w-full rounded-lg overflow-hidden border border-slate-800 bg-[#07090E] relative">
      <APIProvider apiKey={MAPS_API_KEY} libraries={['marker']} language="fr" region="FR">
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={initialCenter}
          defaultZoom={8}
          gestureHandling="greedy"
          disableDefaultUI={false}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          style={{ width: '100%', height: '100%' }}
        >
          <MapCameraController focusCoord={focusCoord} />
          {markers.map((item) => (
            <InteractiveSignalMarker
              key={item.id}
              item={item}
              isSelected={selectedId === item.id}
              onSelect={() => setSelectedId(item.id)}
              onClose={() => setSelectedId(null)}
            />
          ))}
        </GoogleMap>
      </APIProvider>

      <div className="pointer-events-none absolute bottom-2 left-2 px-2.5 py-1 rounded bg-[#0B0E17]/90 border border-slate-700/80 text-[11px] font-mono text-slate-300">
        QTH {STATION_QTH.callsign} ({STATION_QTH.locator}) · {targetCount} cible{targetCount > 1 ? 's' : ''}
      </div>
    </div>
  );
}
