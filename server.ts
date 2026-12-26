import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface WebcamEntry {
  url: string;
  label: string;
}

const WEBCAM_SOURCES: Record<string, WebcamEntry> = {
  cdg: {
    url: 'https://www.cheznoo.net/webcams/imageCDG.jpg',
    label: 'Place du Général de Gaulle · Saint-Pierre',
  },
  epi: {
    url: 'https://www.cheznoo.net/webcams/imageEPI.jpg',
    label: "Quai de l'Épi · Saint-Pierre",
  },
  miq: {
    url: 'https://www.cheznoo.net/webcams/ImageMiq.jpg',
    label: 'Place des Ardilliers · Miquelon',
  },
  cap: {
    url: 'https://www.cheznoo.net/webcams/imageCAP.jpg',
    label: 'Cap de Miquelon',
  },
};

interface CachedFrame {
  bytes: Buffer;
  contentType: string;
  lastModified: string;
  fetchedAt: number;
}

const CACHE_TTL_MS = 45_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const frameCache = new Map<string, CachedFrame>();

async function fetchWebcamFrame(id: string): Promise<CachedFrame> {
  const entry = WEBCAM_SOURCES[id];
  const cached = frameCache.get(id);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  const sep = entry.url.includes('?') ? '&' : '?';
  const upstreamUrl = `${entry.url}${sep}_=${now}`;
  const response = await fetch(upstreamUrl, {
    headers: {
      'User-Agent': 'OndeClair-SDR/1.0 (Saint-Pierre-et-Miquelon)',
      Accept: 'image/jpeg,image/*;q=0.8',
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    if (cached) return cached;
    throw new Error(`HTTP ${response.status}`);
  }

  const contentType = response.headers.get('content-type') || 'image/jpeg';
  if (!contentType.toLowerCase().startsWith('image/')) {
    if (cached) return cached;
    throw new Error('Unexpected upstream content-type');
  }

  const arrBuf = await response.arrayBuffer();
  if (arrBuf.byteLength < 1024 || arrBuf.byteLength > MAX_IMAGE_BYTES) {
    if (cached) return cached;
    throw new Error('Unexpected image payload size');
  }

  const frame: CachedFrame = {
    bytes: Buffer.from(arrBuf),
    contentType,
    lastModified: response.headers.get('last-modified') || new Date(now).toUTCString(),
    fetchedAt: now,
  };
  frameCache.set(id, frame);
  return frame;
}

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.get('/api/webcam/:id', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(WEBCAM_SOURCES, id)) {
      res.status(404).json({ error: 'Unknown webcam id' });
      return;
    }

    try {
      const frame = await fetchWebcamFrame(id);
      res.setHeader('Content-Type', frame.contentType);
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('X-Webcam-Last-Modified', frame.lastModified);
      res.setHeader('X-Webcam-Label', encodeURIComponent(WEBCAM_SOURCES[id].label));
      res.status(200).send(frame.bytes);
    } catch {
      res.status(502).json({ error: 'Webcam temporarily unavailable' });
    }
  });

  // Live NOAA SWPC solar & geomagnetic propagation proxy (15 min cache)
  interface PropagationPayload {
    fetchedAtMs: number;
    sfi: number;
    sfi90DayMean: number | null;
    sfiTimeTag: string | null;
    kp: number;
    aRunning: number | null;
    kpTimeTag: string | null;
    kpHistory: Array<{ timeTag: string; kp: number }>;
    rScale: number;
    sScale: number;
    gScale: number;
    rMinorProb: number | null;
    rMajorProb: number | null;
    sProb: number | null;
    gTomorrowMax: number;
  }

  let propCache: { data: PropagationPayload; fetchedAt: number } | null = null;
  const PROP_CACHE_TTL_MS = 15 * 60 * 1000;

  const parseNum = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  async function fetchPropagationData(): Promise<PropagationPayload> {
    const now = Date.now();
    if (propCache && now - propCache.fetchedAt < PROP_CACHE_TTL_MS) {
      return propCache.data;
    }

    const fetchJson = async (url: string) => {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'OndeClair-SDR/1.0 (Saint-Pierre-et-Miquelon)' },
        signal: AbortSignal.timeout(7000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<unknown>;
    };

    try {
      const [scalesRaw, kpRaw, f107Raw] = await Promise.all([
        fetchJson('https://services.swpc.noaa.gov/products/noaa-scales.json'),
        fetchJson('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
        fetchJson('https://services.swpc.noaa.gov/json/f107_cm_flux.json'),
      ]);

      const scalesObj = (scalesRaw && typeof scalesRaw === 'object' ? scalesRaw : {}) as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
      const s0 = scalesObj['0'] ?? {};
      const s1 = scalesObj['1'] ?? {};
      const s2 = scalesObj['2'] ?? {};

      const kpArr = Array.isArray(kpRaw) ? kpRaw : [];
      const kpEntries: Array<{ timeTag: string; kp: number; aRunning: number | null }> = [];
      for (const row of kpArr) {
        if (!row || typeof row !== 'object') continue;
        const rec = row as Record<string, unknown>;
        const kpVal = parseNum(rec.Kp);
        if (kpVal === null) continue;
        kpEntries.push({
          timeTag: String(rec.time_tag ?? ''),
          kp: kpVal,
          aRunning: parseNum(rec.a_running),
        });
      }
      const latestKp = kpEntries[kpEntries.length - 1];
      const kpHistory = kpEntries.slice(-8).map((e) => ({ timeTag: e.timeTag, kp: e.kp }));

      const f107Arr = Array.isArray(f107Raw) ? f107Raw : [];
      let sfiVal: number | null = null;
      let sfi90: number | null = null;
      let sfiTag: string | null = null;
      for (const row of f107Arr) {
        if (!row || typeof row !== 'object') continue;
        const rec = row as Record<string, unknown>;
        const f = parseNum(rec.flux);
        if (f !== null && f > 50 && sfiVal === null) {
          sfiVal = Math.round(f);
          sfiTag = String(rec.time_tag ?? '') || null;
        }
        const m90 = parseNum(rec.ninety_day_mean);
        if (m90 !== null && m90 > 50 && sfi90 === null) {
          sfi90 = Math.round(m90);
        }
        if (sfiVal !== null && sfi90 !== null) break;
      }

      if (sfiVal === null || !latestKp) {
        throw new Error('Incomplete NOAA SWPC payload');
      }

      const payload: PropagationPayload = {
        fetchedAtMs: now,
        sfi: sfiVal,
        sfi90DayMean: sfi90,
        sfiTimeTag: sfiTag,
        kp: Math.round(latestKp.kp * 100) / 100,
        aRunning: latestKp.aRunning,
        kpTimeTag: latestKp.timeTag || null,
        kpHistory,
        rScale: parseNum(s0.R?.Scale) ?? 0,
        sScale: parseNum(s0.S?.Scale) ?? 0,
        gScale: parseNum(s0.G?.Scale) ?? 0,
        rMinorProb: parseNum(s1.R?.MinorProb),
        rMajorProb: parseNum(s1.R?.MajorProb),
        sProb: parseNum(s1.S?.Prob),
        gTomorrowMax: Math.max(
          parseNum(s1.G?.Scale) ?? 0,
          parseNum(s2.G?.Scale) ?? 0
        ),
      };
      propCache = { data: payload, fetchedAt: now };
      return payload;
    } catch (err) {
      if (propCache) return propCache.data;
      throw err;
    }
  }

  app.get('/api/propagation', async (_req: Request, res: Response) => {
    try {
      const data = await fetchPropagationData();
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.status(200).json(data);
    } catch {
      res.status(502).json({ error: 'Propagation data temporarily unavailable' });
    }
  });

  // Vessel metadata & photo proxy for AIS map popups (strictly validated 9-digit MMSI)
  interface VesselMeta {
    mmsi: string;
    name: string | null;
    hasPhoto: boolean;
    photoUrl: string | null;
    fetchedAt: number;
  }

  const VESSEL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const VESSEL_MAX_CACHE = 200;
  const vesselMetaCache = new Map<string, VesselMeta>();
  const vesselPhotoCache = new Map<string, CachedFrame>();
  const MMSI_RE = /^\d{9}$/;
  const VF_PHOTO_RE = /https:\/\/static\.vesselfinder\.net\/ship-photo\/[A-Za-z0-9._\-/?=&]+/;

  function setBoundedCache<T>(map: Map<string, T>, key: string, val: T): void {
    if (map.size >= VESSEL_MAX_CACHE && !map.has(key)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, val);
  }

  async function fetchVesselMeta(mmsi: string): Promise<VesselMeta> {
    const cached = vesselMetaCache.get(mmsi);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < VESSEL_CACHE_TTL_MS) {
      return cached;
    }

    const r = await fetch(`https://www.vesselfinder.com/vessels/details/${mmsi}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(7000),
    });

    if (!r.ok) {
      if (cached) return cached;
      throw new Error(`HTTP ${r.status}`);
    }

    const html = await r.text();
    const photoMatch = html.match(VF_PHOTO_RE);
    const photoUrl = photoMatch ? photoMatch[0] : null;
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    let parsedName: string | null = null;
    if (titleMatch) {
      const firstPart = titleMatch[1].split(',')[0]?.trim() || '';
      if (firstPart && !/vesselfinder|not found/i.test(firstPart)) {
        parsedName = firstPart.slice(0, 64);
      }
    }

    const meta: VesselMeta = {
      mmsi,
      name: parsedName,
      hasPhoto: Boolean(photoUrl),
      photoUrl,
      fetchedAt: now,
    };
    setBoundedCache(vesselMetaCache, mmsi, meta);
    return meta;
  }

  app.get('/api/vessel/:mmsi', async (req: Request, res: Response) => {
    const mmsi = String(req.params.mmsi || '').trim();
    if (!MMSI_RE.test(mmsi)) {
      res.status(400).json({ error: 'Invalid MMSI' });
      return;
    }

    try {
      const meta = await fetchVesselMeta(mmsi);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.status(200).json({
        mmsi: meta.mmsi,
        name: meta.name,
        hasPhoto: meta.hasPhoto,
        photoApiUrl: meta.hasPhoto ? `/api/vessel-photo/${meta.mmsi}` : null,
        vesselFinderUrl: `https://www.vesselfinder.com/vessels/details/${meta.mmsi}`,
        marineTrafficUrl: `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${meta.mmsi}`,
        shipSpottingUrl: `https://www.shipspotting.com/photos/search?mmsi=${meta.mmsi}`,
      });
    } catch {
      res.status(200).json({
        mmsi,
        name: null,
        hasPhoto: false,
        photoApiUrl: null,
        vesselFinderUrl: `https://www.vesselfinder.com/vessels/details/${mmsi}`,
        marineTrafficUrl: `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${mmsi}`,
        shipSpottingUrl: `https://www.shipspotting.com/photos/search?mmsi=${mmsi}`,
      });
    }
  });

  app.get('/api/vessel-photo/:mmsi', async (req: Request, res: Response) => {
    const mmsi = String(req.params.mmsi || '').trim();
    if (!MMSI_RE.test(mmsi)) {
      res.status(400).json({ error: 'Invalid MMSI' });
      return;
    }

    const cachedImg = vesselPhotoCache.get(mmsi);
    const now = Date.now();
    if (cachedImg && now - cachedImg.fetchedAt < VESSEL_CACHE_TTL_MS) {
      res.setHeader('Content-Type', cachedImg.contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.status(200).send(cachedImg.bytes);
      return;
    }

    try {
      const meta = await fetchVesselMeta(mmsi);
      if (!meta.photoUrl || !meta.photoUrl.startsWith('https://static.vesselfinder.net/ship-photo/')) {
        res.status(404).end();
        return;
      }

      const imgRes = await fetch(meta.photoUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://www.vesselfinder.com/',
          Accept: 'image/jpeg,image/webp,image/*;q=0.8',
        },
        signal: AbortSignal.timeout(7000),
      });

      if (!imgRes.ok) {
        res.status(404).end();
        return;
      }

      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      if (!contentType.toLowerCase().startsWith('image/')) {
        res.status(404).end();
        return;
      }

      const arrBuf = await imgRes.arrayBuffer();
      if (arrBuf.byteLength < 1024 || arrBuf.byteLength > MAX_IMAGE_BYTES) {
        res.status(404).end();
        return;
      }

      const frame: CachedFrame = {
        bytes: Buffer.from(arrBuf),
        contentType,
        lastModified: new Date(now).toUTCString(),
        fetchedAt: now,
      };
      setBoundedCache(vesselPhotoCache, mmsi, frame);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.status(200).send(frame.bytes);
    } catch {
      res.status(404).end();
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexPath = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
    }
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(503).send('Build output missing. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`OndeClair SDR listening on http://localhost:${port} (${isProd ? 'prod' : 'dev'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
