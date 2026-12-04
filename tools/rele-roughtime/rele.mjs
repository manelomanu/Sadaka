// Relé Roughtime TCP→UDP para Sadaka.
//
// POR QUÉ: Tor transporta TCP, no UDP. Casi todos los servidores Roughtime
// hablan solo UDP (sondeo 29-11-2026: de 4, solo txryan acepta TCP). Este
// relé expone un servidor UDP como punto TCP, para que la app lo alcance por
// Tor (idealmente como servicio onion).
//
// NO CONFIABLE POR DISEÑO: el relé no tiene la clave de ningún servidor. La
// respuesta Roughtime va firmada por el servidor y atada al nonce del cliente
// (fresco, del hash del bloque), así que el relé NO puede falsear la hora ni
// alterar ni reusar respuestas. Lo peor que puede hacer es tirar/retrasar
// (DoS) → se mitiga con varios relés y exigiendo k firmas de k claves de
// servidor distintas. El relé NO interpreta el contenido: solo mueve bytes.
//
// ENMARCADO TCP (como un servidor Roughtime TCP del IETF, draft-17):
//   [ "ROUGHTIM" (8 bytes) ][ longitud uint32 little-endian ][ paquete ]
// El "paquete" es exactamente el datagrama UDP que la app enviaría al servidor
// Roughtime. El relé saca el paquete del marco TCP, lo manda tal cual por UDP
// al upstream, y devuelve la respuesta UDP enmarcada igual. La app controla
// los bytes del paquete; el relé es agnóstico a la versión de Roughtime.
//
// Sin dependencias. Node >= 16.

import net from "node:net";
import dgram from "node:dgram";
import { pathToFileURL } from "node:url";

export const MAGIC = Buffer.from("ROUGHTIM", "ascii");
const CAB = MAGIC.length + 4;        // cabecera TCP: magic (8) + uint32 (4)
const MAX_PAYLOAD = 4096;            // los paquetes Roughtime son pequeños
const TIMEOUT_UDP_MS = 5000;

// Envuelve un payload en un marco TCP.
export function enmarcar(payload) {
  const cab = Buffer.alloc(CAB);
  MAGIC.copy(cab, 0);
  cab.writeUInt32LE(payload.length, MAGIC.length);
  return Buffer.concat([cab, payload]);
}

// Separa "host:puerto" (por el último ':', por si acaso).
function partirUpstream(upstream) {
  const i = upstream.lastIndexOf(":");
  return { host: upstream.slice(0, i), port: Number(upstream.slice(i + 1)) };
}

// Manda un payload por UDP y resuelve con la respuesta (o rechaza por timeout).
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

// Procesa una conexión TCP: lee marcos, reenvía cada uno por UDP, responde.
function manejarConexion(socket, upstream, timeoutMs, log) {
  let buf = Buffer.alloc(0);
  let cerrado = false;
  let procesando = false;

  socket.on("data", (chunk) => { buf = Buffer.concat([buf, chunk]); procesar(); });
  socket.on("error", () => {});
  socket.on("close", () => { cerrado = true; });

  async function procesar() {
    if (procesando) return;           // serializa: un solo bucle a la vez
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
        if (buf.length < CAB + len) return;   // falta cuerpo: espero más datos
        // Extraigo el marco ANTES del await (nuevos datos solo se añaden al final).
        const payload = Buffer.from(buf.subarray(CAB, CAB + len));
        buf = Buffer.from(buf.subarray(CAB + len));
        try {
          const resp = await reenviarUdp(payload, upstream, timeoutMs);
          if (!cerrado) socket.write(enmarcar(resp));
        } catch (e) {
          // Sin respuesta del upstream: no respondemos este marco. La app lo
          // tratará como un servidor caído (otro relé/servidor cubrirá el k-de-n).
          log(`sin respuesta de ${upstream}: ${e.message}`);
        }
      }
    } finally {
      procesando = false;
    }
  }
}

// Monta un servidor TCP en `puerto` que reenvía a `upstream` (host:udpport).
// Devuelve el net.Server (hay que esperar su evento 'listening').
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
