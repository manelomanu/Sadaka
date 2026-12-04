// Deterministic test of the relay, without touching the internet.
// It brings up a UDP echo "server" on localhost, runs the relay pointing at it,
// and as a TCP client sends a framed random payload. It checks that it comes back
// framed and with the bytes intact (it tests the relay's TCP↔UDP plumbing).
//
//   node prueba-local.mjs   → "PRUEBA OK" and exits 0, or fails and exits 1.

import net from "node:net";
import dgram from "node:dgram";
import { once } from "node:events";
import { montarServidor, enmarcar, MAGIC } from "./rele.mjs";

// 1) UDP echo (prefixes ECO: to verify the round trip).
const eco = dgram.createSocket("udp4");
eco.on("message", (msg, rinfo) => {
  eco.send(Buffer.concat([Buffer.from("ECO:"), msg]), rinfo.port, rinfo.address);
});
eco.bind(0, "127.0.0.1");
await once(eco, "listening");
const puertoUdp = eco.address().port;

// 2) TCP relay → that UDP (ephemeral TCP port).
const srv = montarServidor(0, `127.0.0.1:${puertoUdp}`, { bind: "127.0.0.1" });
await once(srv, "listening");
const puertoTcp = srv.address().port;

// 3) TCP client.
const payload = Buffer.from("hola-sadaka-" + Math.random());
const esperado = Buffer.concat([Buffer.from("ECO:"), payload]);
const cli = net.connect(puertoTcp, "127.0.0.1");
await once(cli, "connect");
cli.write(enmarcar(payload));

const limpiar = (codigo, msg) => { try { cli.end(); } catch {} try { eco.close(); } catch {} try { srv.close(); } catch {} console.log(msg); process.exit(codigo); };
const t = setTimeout(() => limpiar(1, "PRUEBA FALLA: timeout"), 3000);

let buf = Buffer.alloc(0);
cli.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  if (buf.length < 12) return;
  const len = buf.readUInt32LE(8);
  if (buf.length < 12 + len) return;
  clearTimeout(t);
  const magicOk = buf.subarray(0, 8).equals(MAGIC);
  const resp = buf.subarray(12, 12 + len);
  const ok = magicOk && resp.equals(esperado);
  limpiar(ok ? 0 : 1, ok
    ? "PRUEBA OK: el relé reenvía TCP↔UDP y conserva los bytes exactos"
    : `PRUEBA FALLA: magic=${magicOk} bytes=${resp.equals(esperado)}`);
});
