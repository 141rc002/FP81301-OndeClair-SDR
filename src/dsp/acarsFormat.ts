import { AcarsMessage } from '../types/sdr';

export interface AcarsReadable {
  /** Normalized label code shown in the Label column (e.g. "ACK" instead of "_?"). */
  labelDisplay: string;
  /** Short French label description for tooltip or compact tag. */
  labelName: string;
  /** Optional short pill/tag displayed inline before the summary (e.g. "ADS-C", "CPDLC"). */
  tag?: string;
  /** Human-readable French summary. Empty string when no decoding adds value. */
  summary: string;
}

const LABEL_INFO: Record<string, { display?: string; name: string; tag?: string }> = {
  _: { display: 'ACK', name: 'Accusé de réception / maintien de liaison', tag: 'ACK' },
  '_?': { display: 'ACK', name: 'Accusé de réception / maintien de liaison', tag: 'ACK' },
  _d: { display: 'ACK', name: 'Accusé de réception / maintien de liaison', tag: 'ACK' },
  _D: { display: 'ACK', name: 'Accusé de réception / maintien de liaison', tag: 'ACK' },
  Q0: { name: 'Test de liaison VHF', tag: 'TEST' },
  Q1: { name: 'Départ / arrivée (OOOI)' },
  Q2: { name: 'Rapport ETA (heure d’arrivée)' },
  Q3: { name: 'Message horaire / mouvement' },
  Q4: { name: 'Message horaire / mouvement' },
  Q5: { name: 'Déviation / changement de route' },
  Q6: { name: 'Interaction équipage / sol' },
  Q7: { name: 'Retard / délai' },
  Q8: { name: 'Départ hors cales (OUT)' },
  Q9: { name: 'Atterrissage / cales' },
  QA: { name: 'Départ hors cales (OUT)' },
  QB: { name: 'Décollage (OFF)' },
  QC: { name: 'Atterrissage (ON)' },
  QD: { name: 'Arrivée aux cales (IN)' },
  QE: { name: 'Carburant / masse' },
  QF: { name: 'Arrivée / départ' },
  QG: { name: 'Départ / arrivée' },
  QH: { name: 'Départ (OUT)' },
  QK: { name: 'Atterrissage (ON)' },
  QL: { name: 'Arrivée aux cales (IN)' },
  QM: { name: 'Arrivée / maintenance' },
  QN: { name: 'Déviation' },
  QP: { name: 'Rapport de progression' },
  QQ: { name: 'Décollage (OFF)' },
  QR: { name: 'Arrivée (ON/IN)' },
  QS: { name: 'Vol / mouvement' },
  QT: { name: 'Atterrissage' },
  QX: { name: 'Position / mouvement' },
  BA: { name: 'Contrôle aérien FANS / ATC', tag: 'ATC' },
  B0: { name: 'Notification ATS (AFN / Logon)', tag: 'AFN' },
  B1: { name: 'Demande de clairance océanique', tag: 'ATC' },
  B2: { name: 'Clairance océanique', tag: 'ATC' },
  B3: { name: 'Demande de clairance de départ', tag: 'PDC' },
  B4: { name: 'Clairance de départ (PDC)', tag: 'PDC' },
  B5: { name: 'Rapport de position', tag: 'POS' },
  B6: { name: 'Surveillance ADS-C (FANS 1/A)', tag: 'ADS-C' },
  B9: { name: 'Demande ATIS', tag: 'ATIS' },
  A1: { name: 'Clairance / ATC' },
  A6: { name: 'Demande ADS' },
  A7: { name: 'Message libre ATC' },
  A9: { name: 'Demande ATIS', tag: 'ATIS' },
  AA: { name: 'Demande ATC' },
  H1: { name: 'Message avion / FMS / maintenance', tag: 'FMS' },
  H2: { name: 'Données météo avion', tag: 'MÉTÉO' },
  SA: { name: 'État du média radio (link advisory)', tag: 'LIEN' },
  MA: { name: 'Maintenance / télémétrie' },
  RA: { name: 'Données commande / réponse' },
  RB: { name: 'Réponse station sol' },
  '10': { name: 'Rapport compagnie / vol' },
  '11': { name: 'Rapport compagnie' },
  '12': { name: 'Rapport compagnie' },
  '13': { name: 'Rapport de position' },
  '14': { name: 'Texte libre équipage' },
  '15': { name: 'Rapport compagnie / position', tag: 'POS' },
  '16': { name: 'Météo / position' },
  '20': { name: 'Position / météo' },
  '21': { name: 'Rapport de position', tag: 'POS' },
  '22': { name: 'Position' },
  '23': { name: 'Position' },
  '24': { name: 'Position' },
  '25': { name: 'Position' },
  '30': { name: 'Rapport ETA / vol' },
  '32': { name: 'Position / météo' },
  '33': { name: 'Météo / carburant' },
  '39': { name: 'Plan de vol / opérations' },
  '44': { name: 'Rapport compagnie' },
  '5U': { name: 'Demande météo (METAR/TAF)', tag: 'MÉTÉO' },
  '5V': { name: 'Bascule radio vers VDL Mode 2', tag: 'VDL2' },
  '5Z': { name: 'Maintenance / panne' },
  '80': { name: 'Rapport adressé compagnie' },
  '81': { name: 'Rapport adressé compagnie' },
  '82': { name: 'Rapport adressé compagnie' },
  '83': { name: 'Rapport de position / route', tag: 'POS' },
};

const GROUND_STATIONS: Array<{ prefix: string; name: string }> = [
  { prefix: 'YQXD', name: 'Gander OAC (CZQX)' },
  { prefix: 'YQXE', name: 'Gander OAC (CZQX)' },
  { prefix: 'YQME', name: 'Moncton ACC (CZQM)' },
  { prefix: 'CYQX', name: 'Gander' },
  { prefix: 'CZQX', name: 'Gander OAC' },
  { prefix: 'CZQM', name: 'Moncton ACC' },
  { prefix: 'YYTZ', name: "St. John's" },
  { prefix: 'CYYT', name: "St. John's" },
  { prefix: 'LFVP', name: 'Saint-Pierre' },
  { prefix: 'YUL', name: 'Montréal ACC' },
  { prefix: 'CYUL', name: 'Montréal' },
  { prefix: 'YYZ', name: 'Toronto' },
  { prefix: 'CYYZ', name: 'Toronto' },
  { prefix: 'YHZ', name: 'Halifax' },
  { prefix: 'CYHZ', name: 'Halifax' },
  { prefix: 'EGGX', name: 'Shanwick OAC' },
  { prefix: 'KZNY', name: 'New York OAC' },
  { prefix: 'KZBW', name: 'Boston ACC' },
  { prefix: 'BIKF', name: 'Reykjavik' },
  { prefix: 'BIRD', name: 'Reykjavik OAC' },
  { prefix: 'LPPO', name: 'Santa Maria OAC' },
  { prefix: 'EDDF', name: 'Francfort' },
  { prefix: 'EGLL', name: 'Londres-Heathrow' },
  { prefix: 'LFPG', name: 'Paris-CDG' },
  { prefix: 'EHAM', name: 'Amsterdam' },
  { prefix: 'KJFK', name: 'New York JFK' },
  { prefix: 'KBOS', name: 'Boston' },
  { prefix: 'KATL', name: 'Atlanta' },
  { prefix: 'EIDW', name: 'Dublin' },
  { prefix: 'KBGR', name: 'Bangor' },
];

const ARINC622_APPS: Record<string, { label: string; tag: string }> = {
  CR1: { label: 'Demande de connexion CPDLC', tag: 'CPDLC' },
  CC1: { label: 'Confirmation de connexion CPDLC', tag: 'CPDLC' },
  AT1: { label: 'Message opérationnel CPDLC (ATC)', tag: 'CPDLC' },
  DR1: { label: 'Demande de déconnexion CPDLC', tag: 'CPDLC' },
  ADS: { label: 'ADS-C', tag: 'ADS-C' },
  DIS: { label: 'Déconnexion ADS-C', tag: 'ADS-C' },
  AR1: { label: 'Rapport ARINC 622', tag: 'AR1' },
  FC1: { label: 'Requête FMC / route', tag: 'FANS' },
  FM1: { label: 'Données FMS / route', tag: 'FANS' },
};

function resolveStation(code: string): string {
  const upper = code.toUpperCase();
  for (const s of GROUND_STATIONS) {
    if (upper.startsWith(s.prefix)) return s.name;
  }
  return upper;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length < 4 || (hex.length & 1) !== 0) return null;
  if (!/^[0-9A-Fa-f]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function readBitsU(bytes: Uint8Array, bitPos: number, len: number): number {
  let val = 0;
  for (let i = 0; i < len; i++) {
    const idx = bitPos + i;
    const byte = bytes[idx >> 3];
    const bit = (byte >> (7 - (idx & 7))) & 1;
    val = (val << 1) | bit;
  }
  return val >>> 0;
}

function readBitsS(bytes: Uint8Array, bitPos: number, len: number): number {
  const u = readBitsU(bytes, bitPos, len);
  const signBit = 1 << (len - 1);
  return u >= signBit ? u - (1 << len) : u;
}

function fmtCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'O';
  return `${Math.abs(lat).toFixed(2)}°${ns} ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function fmtAlt(altFt: number): string {
  const rounded = Math.round(altFt / 100) * 100;
  if (rounded >= 10000) {
    const fl = Math.round(rounded / 100);
    return `FL${fl} (${rounded.toLocaleString('fr-FR')} ft)`;
  }
  return `${Math.round(altFt).toLocaleString('fr-FR')} ft`;
}

function fmtMinSec(secPastHour: number): string {
  const s = Math.max(0, Math.round(secPastHour));
  const mm = Math.floor(s / 60) % 60;
  const ss = s % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function fmtEta(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h${String(m).padStart(2, '0')}`;
  }
  return `${mins} min`;
}

/**
 * Decodes FANS 1/A ADS-C binary downlink payload (DO-258A / ARINC 745),
 * stripping the trailing 2-byte ARINC 622 CRC.
 * Verified bit-for-bit against live Gander/Moncton VHF frames near SPM.
 */
function decodeAdscHex(hex: string): string {
  const all = hexToBytes(hex);
  if (!all || all.length < 4) return '';
  // Strip trailing 2-byte ARINC 622 CRC
  const bytes = all.subarray(0, all.length - 2);
  const parts: string[] = [];
  let pos = 0;

  while (pos < bytes.length) {
    const tag = bytes[pos];
    const rem = bytes.length - pos;
    const bitStart = (pos + 1) * 8;

    if (tag === 0x03 && rem >= 2) {
      parts.push(`Acquittement contrat n°${bytes[pos + 1]}`);
      pos += 2;
    } else if (tag === 0x04 && rem >= 2) {
      parts.push(`Non-conformité contrat n°${bytes[pos + 1]}`);
      pos += 2;
    } else if (tag === 0x05 && rem >= 1) {
      parts.push("Annulation mode d'urgence");
      pos += 1;
    } else if (tag === 0x06 && rem >= 2) {
      parts.push(`Refus contrat n°${bytes[pos + 1]}`);
      pos += 2;
    } else if ((tag === 0x07 || tag === 0x08 || tag === 0x09 || tag === 0x0a || tag === 0x12 || tag === 0x13 || tag === 0x14) && rem >= 11) {
      const lat = (readBitsS(bytes, bitStart, 21) * 180) / (1 << 20);
      const lon = (readBitsS(bytes, bitStart + 21, 21) * 180) / (1 << 20);
      const altFt = readBitsS(bytes, bitStart + 42, 16) * 4;
      const sec = readBitsU(bytes, bitStart + 58, 15) * 0.125;
      const validPos = lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && altFt >= -2000 && altFt <= 65000;
      if (!validPos) break;
      const prefix =
        tag === 0x08
          ? 'URGENCE '
          : tag === 0x09
            ? 'Écart latéral '
            : tag === 0x0a
              ? 'Changement altitude '
              : tag === 0x14
                ? 'Passage point '
                : '';
      parts.push(`${prefix}${fmtCoord(lat, lon)} · ${fmtAlt(altFt)} (:${fmtMinSec(sec)})`);
      pos += 11;
    } else if (tag === 0x0f && rem >= 6) {
      // Earth Reference Group: trkInvalid(1) + trueTrack(12) + groundSpeed(13) + vertRate(12) + pad(2)
      const trkInvalid = readBitsU(bytes, bitStart, 1);
      const trk = (readBitsU(bytes, bitStart + 1, 12) * 180) / 2048;
      const gs = readBitsU(bytes, bitStart + 13, 13) * 0.25;
      const vs = readBitsS(bytes, bitStart + 26, 12) * 16;
      const segs: string[] = [];
      if (gs >= 0 && gs < 1200) segs.push(`${Math.round(gs)} kt`);
      if (!trkInvalid && trk >= 0 && trk <= 360) segs.push(`route ${Math.round(trk)}°`);
      if (Math.abs(vs) >= 100 && Math.abs(vs) < 15000) {
        segs.push(`${vs > 0 ? '+' : ''}${Math.round(vs)} ft/min`);
      }
      if (segs.length > 0) parts.push(segs.join(' '));
      pos += 6;
    } else if (tag === 0x10 && rem >= 5) {
      // Meteorological Group: windSpeed(9, 0.5 kt) + wdInvalid(1) + windDir(9, 180/256) + temp(12, 0.25 °C) + pad(1)
      const ws = readBitsU(bytes, bitStart, 9) * 0.5;
      const wdInvalid = readBitsU(bytes, bitStart + 9, 1);
      const wd = (readBitsU(bytes, bitStart + 10, 9) * 180) / 256;
      const temp = readBitsS(bytes, bitStart + 19, 12) * 0.25;
      const segs: string[] = [];
      if (ws >= 0 && ws < 250) {
        if (!wdInvalid && wd >= 0 && wd <= 360) segs.push(`Vent ${Math.round(wd)}°/${Math.round(ws)} kt`);
        else segs.push(`Vent ${Math.round(ws)} kt`);
      }
      if (temp >= -100 && temp <= 60) {
        segs.push(`${temp.toFixed(1).replace('.', ',')} °C`);
      }
      if (segs.length > 0) parts.push(segs.join(' · '));
      pos += 5;
    } else if (tag === 0x0d && rem >= 18) {
      // Predicted Route Group: next(21+21+16+14) + next+1(21+21+16) + pad(6)
      const lat1 = (readBitsS(bytes, bitStart, 21) * 180) / (1 << 20);
      const lon1 = (readBitsS(bytes, bitStart + 21, 21) * 180) / (1 << 20);
      const alt1 = readBitsS(bytes, bitStart + 42, 16) * 4;
      const eta1 = readBitsU(bytes, bitStart + 58, 14);
      const lat2 = (readBitsS(bytes, bitStart + 72, 21) * 180) / (1 << 20);
      const lon2 = (readBitsS(bytes, bitStart + 93, 21) * 180) / (1 << 20);
      const alt2 = readBitsS(bytes, bitStart + 114, 16) * 4;
      if (Math.abs(lat1) <= 90 && Math.abs(lon1) <= 180) {
        parts.push(`Suivant : ${fmtCoord(lat1, lon1)} (${alt1 >= 10000 ? `FL${Math.round(alt1 / 100)}` : `${alt1} ft`}, ETA ${fmtEta(eta1)})`);
      }
      if (Math.abs(lat2) <= 90 && Math.abs(lon2) <= 180 && (lat2 !== 0 || lon2 !== 0)) {
        parts.push(`Puis : ${fmtCoord(lat2, lon2)} (${alt2 >= 10000 ? `FL${Math.round(alt2 / 100)}` : `${alt2} ft`})`);
      }
      pos += 18;
    } else {
      break;
    }
  }

  return parts.join(' · ');
}

function parseArinc622(text: string, tailHint: string): { station: string; app: string; hex: string } | null {
  const cleaned = text.trim();
  const slashMatch = /^(?:\[[A-Z0-9]{4}\]\s+)?\/([A-Z0-9]{4,8})\.([A-Z0-9]{3})\.(.+)$/i.exec(cleaned);
  if (!slashMatch) return null;

  const station = slashMatch[1].toUpperCase();
  const app = slashMatch[2].toUpperCase();
  const rest = slashMatch[3].trim();

  // Exact match against the message tail avoids ambiguity when tail ends in digits/hex letters
  const tailClean = (tailHint || '').replace(/^\.+/, '').trim().toUpperCase();
  if (tailClean && rest.toUpperCase().startsWith(tailClean)) {
    const hex = rest.slice(tailClean.length).trim();
    if (/^[0-9A-Fa-f]{4,}$/.test(hex)) {
      return { station, app, hex: hex.toUpperCase() };
    }
  }

  // Fallback for dotted registrations like G-VDOT or C-FKAU
  const dotTailMatch = /^([A-Z0-9]+-[A-Z0-9]+?)([0-9A-F]{4,})$/i.exec(rest);
  if (dotTailMatch) {
    return { station, app, hex: dotTailMatch[2].toUpperCase() };
  }

  // Fallback: standard 7-char or 6-char registration before hex payload
  const genericMatch = /^([A-Z0-9]{5,7}?)([0-9A-F]{4,})$/i.exec(rest);
  if (genericMatch) {
    return { station, app, hex: genericMatch[2].toUpperCase() };
  }

  return null;
}

function parseCompactLatLon(token: string): string | null {
  const m = /^([NS])(\d{2})(\d{2})(\d?)([EW])(\d{3})(\d{2})(\d?)$/.exec(token.trim().toUpperCase());
  if (!m) return null;
  const latMin = parseInt(m[3], 10) + (m[4] ? parseInt(m[4], 10) / 10 : 0);
  const lonMin = parseInt(m[7], 10) + (m[8] ? parseInt(m[8], 10) / 10 : 0);
  if (latMin >= 60 || lonMin >= 60) return null;
  const lat = (parseInt(m[2], 10) + latMin / 60) * (m[1] === 'S' ? -1 : 1);
  const lon = (parseInt(m[6], 10) + lonMin / 60) * (m[5] === 'W' ? -1 : 1);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return fmtCoord(lat, lon);
}

function fmtUtcHhMmSs(token: string): string | null {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(token.trim());
  if (!m) return null;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ss = parseInt(m[3], 10);
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return `${m[1]}:${m[2]}:${m[3]} UTC`;
}

/**
 * Decodes Honeywell/ARINC #M1BPOS / #M2BPOS comma-separated position reports.
 * Example: [F38A] #M1BPOSN46132W053333,WHALE,135750,390,POR-01,140457,N47000W050000,M58,211133,824DA99
 */
function parseM1bPos(text: string): string | null {
  const m = /^(?:\[[A-Z0-9]{4}\]\s+)?#M[12]B?POS\s*(.+)$/i.exec(text.trim());
  if (!m) return null;
  const fields = m[1].split(',').map((s) => s.trim());
  if (fields.length < 4) return null;

  const coord = parseCompactLatLon(fields[0]);
  if (!coord) return null;

  const parts: string[] = [coord];
  if (fields[1]) parts.push(`point ${fields[1].toUpperCase()}`);

  const utc = fields[2] ? fmtUtcHhMmSs(fields[2]) : null;
  if (utc) parts.push(utc);

  if (fields[3] && /^\d{2,3}$/.test(fields[3])) {
    const fl = parseInt(fields[3], 10);
    if (fl >= 10 && fl <= 600) {
      parts.push(fmtAlt(fl * 100));
    }
  }

  const nextWptRaw = fields[4] ? fields[4].toUpperCase() : '';
  const nextWpt = nextWptRaw ? (parseCompactLatLon(nextWptRaw) ?? nextWptRaw) : '';
  const nextEta = fields[5] ? fmtUtcHhMmSs(fields[5]) : null;
  if (nextWpt) {
    parts.push(nextEta ? `Suivant : ${nextWpt} (ETA ${nextEta})` : `Suivant : ${nextWpt}`);
  }

  if (fields[6]) {
    const next2Coord = parseCompactLatLon(fields[6]);
    parts.push(`Puis : ${next2Coord ?? fields[6].toUpperCase()}`);
  }

  if (fields[7]) {
    const tm = /^([MP])(\d{2})$/i.exec(fields[7]);
    if (tm) {
      const sign = tm[1].toUpperCase() === 'M' ? '-' : '+';
      parts.push(`${sign}${parseInt(tm[2], 10)} °C`);
    }
  }

  if (fields[8]) {
    const wm = /^(\d{3})(\d{2,3})$/.exec(fields[8]);
    if (wm) {
      const wd = parseInt(wm[1], 10);
      const ws = parseInt(wm[2], 10);
      if (wd <= 360 && ws <= 250) {
        parts.push(`Vent ${wd}°/${ws} kt`);
      }
    }
  }

  return parts.join(' · ');
}

/**
 * Decodes company message acknowledgements like "[M40A] 260008/ACKMSG/5734".
 */
function parseAckMsg(text: string): { tag: string; summary: string } | null {
  const m = /^(?:\[[A-Z0-9]{4}\]\s+)?(?:([A-Z0-9]+)\/)?(ACKMSG|NAKMSG)(?:\/([A-Z0-9]+))?$/i.exec(text.trim());
  if (!m) return null;
  const msgNum = m[1] ? ` n°${m[1].toUpperCase()}` : '';
  const ref = m[3] ? `, réf. ${m[3].toUpperCase()}` : '';
  if (m[2].toUpperCase() === 'NAKMSG') {
    return {
      tag: 'NAK',
      summary: `Rejet / erreur de réception (message compagnie${msgNum}${ref})`,
    };
  }
  return {
    tag: 'ACK',
    summary: `Confirmation de réception (message compagnie${msgNum}${ref})`,
  };
}

/**
 * Decodes ARINC 622 text-mode AFN messages (label B0), e.g.:
 *   [J28A] /YQXD2YA.AFN/FMHTSC681,.C-GOIK,,141421/FCPYQME2YA,031A1
 *   [J26A] /YQXD2YA.AFN/FMHTSC681,.C-GOIK,,141310/FRP08E03
 */
function parseAfnSlash(text: string): string | null {
  const m = /^(?:\[[A-Z0-9]{4}\]\s+)?\/([A-Z0-9]{4,8})\.AFN\/FMH([A-Z0-9]+),\.([A-Z0-9\-]+),[^,]*,(\d{6})(?:\/([A-Z]{3})([A-Z0-9,]*))?/i.exec(
    text.trim()
  );
  if (!m) return null;

  const station = resolveStation(m[1]);
  const utc = fmtUtcHhMmSs(m[4]);
  const op = m[5]?.toUpperCase() ?? '';
  const arg = (m[6] ?? '').toUpperCase();

  const parts: string[] = [station];
  if (utc) parts.push(utc);

  if (op === 'FRP') {
    const status = arg.startsWith('0') ? 'OK (accepté)' : arg.startsWith('1') ? 'refusé / indisponible' : arg;
    parts.push(`Réponse AFN : ${status}`);
  } else if (op === 'FCP') {
    const targetCode = arg.split(',')[0].replace(/[^A-Z0-9]/g, '');
    const target = targetCode ? resolveStation(targetCode) : '';
    parts.push(target ? `Transfert / contact CPDLC : ${target}` : 'Contact / paramètre CPDLC');
  } else if (op) {
    parts.push(`Message AFN (${op})`);
  } else {
    parts.push('Notification ATS (AFN)');
  }

  return parts.join(' · ');
}

/**
 * Formats an ACARS message into a concise French summary while preserving raw data.
 * Never fabricates fields on CRC-ERR or unknown frames.
 */
export function formatAcarsReadable(msg: AcarsMessage): AcarsReadable {
  const rawLabel = (msg.label || '').trim();
  const labelInfo = LABEL_INFO[rawLabel] ?? LABEL_INFO[rawLabel.toUpperCase()];
  const labelDisplay = labelInfo?.display ?? (rawLabel || '--');
  const labelName = labelInfo?.name ?? 'Message ACARS';

  // Do not attempt semantic interpretation on corrupted CRC frames
  if (msg.crcOk === false) {
    return { labelDisplay, labelName, summary: '' };
  }

  const text = (msg.text || '').trim();
  const isSeqOnly = text === '' || /^\[[A-Z0-9]{4}\]$/.test(text);

  if ((rawLabel === '_' || rawLabel === '_?' || rawLabel === '_d' || rawLabel === '_D') && isSeqOnly) {
    return {
      labelDisplay,
      labelName,
      tag: 'ACK',
      summary: 'Accusé de réception (lien radio actif)',
    };
  }

  if (rawLabel === 'Q0' && isSeqOnly) {
    return {
      labelDisplay,
      labelName,
      tag: 'TEST',
      summary: 'Test de liaison VHF (OK)',
    };
  }

  if (rawLabel === '5V' && isSeqOnly) {
    return {
      labelDisplay,
      labelName,
      tag: 'VDL2',
      summary: 'Bascule radio vers VDL Mode 2',
    };
  }

  const afnSlash = parseAfnSlash(text);
  if (afnSlash) {
    return {
      labelDisplay,
      labelName,
      tag: 'AFN',
      summary: afnSlash,
    };
  }

  const a622 = parseArinc622(text, msg.tail);
  if (a622) {
    const stationName = resolveStation(a622.station);
    const appMeta = ARINC622_APPS[a622.app] ?? { label: a622.app, tag: a622.app };

    if (a622.app === 'ADS') {
      const decoded = decodeAdscHex(a622.hex);
      return {
        labelDisplay,
        labelName,
        tag: 'ADS-C',
        summary: decoded ? `${stationName} · ${decoded}` : `${stationName} · Données ADS-C`,
      };
    }

    return {
      labelDisplay,
      labelName,
      tag: appMeta.tag,
      summary: `${appMeta.label} → ${stationName}`,
    };
  }

  const m1bPos = parseM1bPos(text);
  if (m1bPos) {
    return {
      labelDisplay,
      labelName,
      tag: 'POS',
      summary: m1bPos,
    };
  }

  const ackMsg = parseAckMsg(text);
  if (ackMsg) {
    return {
      labelDisplay,
      labelName,
      tag: ackMsg.tag,
      summary: ackMsg.summary,
    };
  }

  // Plain-text OOOI hints
  if (/^(?:OUT|OFF|ON|IN)\b/i.test(text)) {
    const stripped = text.replace(/^\[[A-Z0-9]{4}\]\s*/, '');
    return {
      labelDisplay,
      labelName,
      tag: 'OOOI',
      summary: `Mouvement vol : ${stripped}`,
    };
  }

  // Inline coordinates like N47.717,W051.676 or N 47.717,W 51.676
  const posMatch = /\b([NS])\s*(\d{2}\.\d{1,4})[\s,/]+([EW])\s*(\d{2,3}\.\d{1,4})\b/.exec(text);
  if (posMatch) {
    const ns = posMatch[1];
    const ew = posMatch[3] === 'W' ? 'O' : 'E';
    return {
      labelDisplay,
      labelName,
      tag: 'POS',
      summary: `Position signalée : ${posMatch[2]}°${ns} ${posMatch[4]}°${ew}`,
    };
  }

  // Weather bulletins
  if (/\b(?:METAR|TAF|ATIS)\b/i.test(text)) {
    return {
      labelDisplay,
      labelName,
      tag: 'MÉTÉO',
      summary: `Bulletin météo / ATIS : ${text.replace(/^\[[A-Z0-9]{4}\]\s*/, '')}`,
    };
  }

  // Link advisory / radio media status (SA)
  if (rawLabel === 'SA') {
    const cleaned = text.replace(/^\[[A-Z0-9]{4}\]\s*/, '');
    return {
      labelDisplay,
      labelName,
      tag: 'LIEN',
      summary: cleaned ? `État média radio : ${cleaned}` : 'État média radio (trame courte)',
    };
  }

  // Grid forecast bulletins (GFSR / label 4T)
  if (/\bGFSR\b/i.test(text) || rawLabel === '4T') {
    const cleaned = text.replace(/^\[[A-Z0-9]{4}\]\s*/, '');
    return {
      labelDisplay,
      labelName,
      tag: 'MÉTÉO',
      summary: `Prévision météo grille (GFSR) : ${cleaned}`,
    };
  }
  return {
    labelDisplay,
    labelName,
    tag: labelInfo?.tag,
    summary: '',
  };
}
