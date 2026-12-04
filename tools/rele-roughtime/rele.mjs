// Roughtime TCP→UDP relay for Sadaka.
//
// WHY: Tor carries TCP, not UDP. Almost all Roughtime servers
// speak UDP only (survey 2026-11-29: of 4, only txryan accepts TCP). This
// relay exposes a UDP server as a TCP endpoint, so the app can reach it over
// Tor (ideally as an onion service).
//
// UNTRUSTED BY DESIGN: the relay holds no server's key. The
// Roughtime response is signed by the server and bound to the client's nonce
// (fresh, from the block hash), so the relay can NOT forge the time, nor
// alter or replay responses. The worst it can do is drop/delay
// (DoS) → mitigated with several relays and by requiring k signatures from k distinct
// server keys. The relay does NOT interpret the content: it only moves bytes.
//
// TCP FRAMING (like an IETF Roughtime TCP server, draft-17):
//   [ "ROUGHTIM" (8 bytes) ][ length uint32 little-endian ][ packet ]
// The "packet" is exactly the UDP datagram the app would send to the Roughtime
// server. The relay takes the packet out of the TCP frame, sends it as is over UDP
// to the upstream, and returns the UDP response framed the same way. The app controls
// the packet's bytes; the relay is agnostic to the Roughtime version.
//
// No dependencies. Node >= 16.

import net from "node:net";
import dgram from "node:dgram";
import { pathToFileURL } from "node:url";

export const MAGIC = Buffer.from("ROUGHTIM", "ascii");
const CAB = MAGIC.length + 4;        // TCP header: magic (8) + uint32 (4)
const MAX_PAYLOAD = 4096;            // Roughtime packets are small
const TIMEOUT_UDP_MS = 5000;

// Wraps a payload in a TCP frame.
export function enmarcar(payload) {
  const cab = Buffer.alloc(CAB);
  MAGIC.copy(cab, 0);
  cab.writeUInt32LE(payload.length, MAGIC.length);
  return Buffer.concat([cab, payload]);
}

// Splits "host:port" (at the last ':', just in case).
function partirUpstream(upstream) {
  const i = upstream.lastIndexOf(":");
  return { host: upstream.slice(0, i), port: Number(upstream.slice(i + 1)) };
}

// Sends a payload over UDP and resolves with the response (or rejects on timeout).
function reenviarUdp(payload, upstream, timeoutMs) {
  return new Promise((resolve, reject) => {
    const { host, port } = partirUpstream(upstream);
    const sock = dgram.createSocket("udp4");
    let hecho = false;
    const fin = (fn, arg) => {
      if (hecho) return;
      hecho = true;
      clearTimeout(t);
      try { sock.close(); } catch {}
      fn(arg);
    };
    const t = setTimeout(() => fin(reject, new Error("timeout UDP")), timeoutMs);
    sock.on("message", (msg) => fin(resolve, Buffer.from(msg)));
    sock.on("error", (e) => fin(reject, e));
    sock.send(payload, port, host, (e) => { if (e) fin(reject, e); });
  });
}

// Handles a TCP connection: reads frames, forwards each over UDP, replies.
function manejarConexion(socket, upstream, timeoutMs, log) {
  let buf = Buffer.alloc(0);
  let cerrado = false;
  let procesando = false;

  socket.on("data", (chunk) => { buf = Buffer.concat([buf, chunk]); procesar(); });
  socket.on("error", () => {});
  socket.on("close", () => { cerrado = true; });

  async function procesar() {
    if (procesando) return;           // serializes: only one loop at a time
    procesando = true;
    try {
      while (!cerrado && buf.length >= CAB) {
        if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
          log("marco inválido (magic), cierro conexión");
          socket.destroy();
          return;
        }
        const len = buf.readUInt32LE(MAGIC.length);
        if (len > MAX_PAYLOAD) {
          log(`longitud ${len} > máx ${MAX_PAYLOAD}, cierro`);
          socket.destroy();
          return;
        }
        if (buf.length < CAB + len) return;   // body missing: wait for more data
        // Extract the frame BEFORE the await (new data is only appended at the end).
        const payload = Buffer.from(buf.subarray(CAB, CAB + len));
        buf = Buffer.from(buf.subarray(CAB + len));
        try {
          const resp = await reenviarUdp(payload, upstream, timeoutMs);
          if (!cerrado) socket.write(enmarcar(resp));
        } catch (e) {
          // No response from the upstream: we do not answer this frame. The app will
          // treat it as a server that is down (another relay/server will cover the k-of-n).
          log(`sin respuesta de ${upstream}: ${e.message}`);
        }
      }
    } finally {
      procesando = false;
    }
  }
}

// Sets up a TCP server on `puerto` that forwards to `upstream` (host:udpport).
// Returns the net.Server (you must wait for its 'listening' event).
export function montarServidor(puerto, upstream, { bind = "127.0.0.1", timeoutMs = TIMEOUT_UDP_MS, log = () => {} } = {}) {
  const servidor = net.createServer((socket) => {
    socket.setNoDelay(true);
    manejarConexion(socket, upstream, timeoutMs, log);
  });
  servidor.listen(puerto, bind);
  return servidor;
}

function ayuda() {
  console.error(`Relé Roughtime TCP→UDP

Uso:
  node rele.mjs --map PUERTO=HOST:UDPPORT [--map ...] [--bind DIR] [--timeout MS]

Ejemplo (los 4 servidores, cada uno en un puerto TCP local):
  node rele.mjs \\
    --map 2102=roughtime.cloudflare.com:2002 \\
    --map 2103=roughtime.int08h.com:2002 \\
    --map 2104=roughtime.se:2002 \\
    --map 2105=time.txryan.com:2002

Por defecto escucha en 127.0.0.1 (solo Tor local lo alcanza). Luego Tor mapea
cada puerto onion a estos puertos locales (ver README).`);
}

function runCli() {
  const args = process.argv.slice(2);
  const mapas = [];
  let bind = "127.0.0.1";
  let timeoutMs = TIMEOUT_UDP_MS;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--map") mapas.push(args[++i]);
    else if (a === "--bind") bind = args[++i];
    else if (a === "--timeout") timeoutMs = Number(args[++i]);
    else if (a === "--help" || a === "-h") { ayuda(); process.exit(0); }
    else { console.error("arg desconocido:", a); ayuda(); process.exit(2); }
  }
  if (mapas.length === 0) { ayuda(); process.exit(2); }
  for (const m of mapas) {
    const eq = m.indexOf("=");
    if (eq < 0) { console.error("mapa inválido:", m); process.exit(2); }
    const puerto = Number(m.slice(0, eq));
    const upstream = m.slice(eq + 1);
    const log = (msg) => console.error(`[${new Date().toISOString()}] :${puerto}→${upstream} ${msg}`);
    const servidor = montarServidor(puerto, upstream, { bind, timeoutMs, log });
    servidor.on("error", (e) => { console.error(`error al escuchar :${puerto}: ${e.message}`); process.exit(1); });
    servidor.on("listening", () => console.error(`[relé] TCP ${bind}:${puerto}  →  UDP ${upstream}`));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
