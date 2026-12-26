import { DIRECT_SAMPLING_CUTOFF_HZ } from '../data/presets';

export type IqCallback = (samples: Float32Array) => void;

/**
 * Connects over WebSocket to a local rtl_tcp <-> WebSocket bridge (works on macOS & Windows 10).
 * Speaks the standard 5-byte rtl_tcp binary command protocol.
 */
export class RtlTcpWsClient {
  private ws: WebSocket | null = null;
  private directSampling = false;
  private skippedHeader = false;

  connect(
    wsUrl: string,
    initialFreqHz: number,
    sampleRateHz: number,
    onIq: IqCallback,
    onConnected: (info: string) => void,
    onError: (err: string) => void
  ): void {
    this.disconnect();
    this.skippedHeader = false;

    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      onConnected(`Pont rtl_tcp actif (${wsUrl})`);
      this.setSampleRate(sampleRateHz);
      this.setFrequency(initialFreqHz);
    };

    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      let u8 = new Uint8Array(ev.data);

      // Skip standard 12-byte "RTL0" header if present on first packet
      if (!this.skippedHeader) {
        this.skippedHeader = true;
        if (
          u8.length >= 12 &&
          u8[0] === 0x52 &&
          u8[1] === 0x54 &&
          u8[2] === 0x4c &&
          u8[3] === 0x30
        ) {
          u8 = u8.subarray(12);
        }
      }

      if (u8.length < 2) return;
      const evenLen = u8.length & ~1;
      const f32 = new Float32Array(evenLen);
      for (let i = 0; i < evenLen; i++) {
        f32[i] = (u8[i] - 127.5) / 127.5;
      }
      onIq(f32);
    };

    ws.onerror = () => {
      onError('Impossible de joindre le pont rtl_tcp local. Vérifiez que le script pont est lancé.');
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
    };
  }

  disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }

  private sendCmd(cmd: number, param: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const buf = new ArrayBuffer(5);
    const view = new DataView(buf);
    view.setUint8(0, cmd);
    view.setUint32(1, param >>> 0, false); // Big-endian per rtl_tcp spec
    this.ws.send(buf);
  }

  setFrequency(freqHz: number): boolean {
    const needDirect = freqHz < DIRECT_SAMPLING_CUTOFF_HZ;
    if (needDirect !== this.directSampling) {
      this.directSampling = needDirect;
      // rtl_tcp command 0x09: 0 = Quadrature (UV), 2 = Direct Sampling Q-branch (HF)
      this.sendCmd(0x09, needDirect ? 2 : 0);
    }
    this.sendCmd(0x01, Math.round(freqHz));
    return needDirect;
  }

  setSampleRate(rateHz: number): void {
    this.sendCmd(0x02, Math.round(rateHz));
  }

  setGain(autoGain: boolean, gainDb: number): void {
    this.sendCmd(0x03, autoGain ? 0 : 1);
    if (!autoGain) {
      this.sendCmd(0x04, Math.round(gainDb * 10));
    }
  }
}

/**
 * Zero-dependency Node.js local bridge script (macOS + Windows 10)
 * Bridges TCP localhost:1234 (rtl_tcp) <-> WebSocket ws://localhost:8080
 */
export const RTL_TCP_BRIDGE_SCRIPT = `// Pont rtl_tcp -> WebSocket pour FP81301 OndeClair SDR (macOS & Windows 10)
// 1) Lancez d'abord : rtl_tcp -a 127.0.0.1 -p 1234
// 2) Puis lancez :   node rtltcp-bridge.mjs
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';

const WS_PORT = 8080;
const RTL_HOST = '127.0.0.1';
const RTL_PORT = 1234;

function encodeWsFrame(payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x82, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x82;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

const server = http.createServer((_req, res) => {
  res.writeHead(200);
  res.end('OndeClair rtl_tcp WebSocket Bridge OK');
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\\r\\n' +
    'Upgrade: websocket\\r\\n' +
    'Connection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n'
  );

  const rtl = net.connect(RTL_PORT, RTL_HOST);
  rtl.on('data', (chunk) => {
    if (!socket.destroyed) socket.write(encodeWsFrame(chunk));
  });
  rtl.on('error', (err) => {
    console.error('Erreur rtl_tcp:', err.message);
    socket.destroy();
  });

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      }
      const total = offset + (masked ? 4 : 0) + len;
      if (buf.length < total) return;
      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      const data = Buffer.from(buf.subarray(offset + (masked ? 4 : 0), total));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      if ((buf[0] & 0x0f) === 0x08) {
        rtl.destroy();
        socket.destroy();
        return;
      }
      rtl.write(data);
      buf = buf.subarray(total);
    }
  });

  socket.on('close', () => rtl.destroy());
  socket.on('error', () => rtl.destroy());
});

server.listen(WS_PORT, '127.0.0.1', () => {
  console.log('Pont OndeClair prêt sur ws://127.0.0.1:' + WS_PORT + ' -> rtl_tcp ' + RTL_HOST + ':' + RTL_PORT);
});
`;
