# Roughtime TCP→UDP relay

Exposes a Roughtime server (UDP) as a **TCP** endpoint, so the Sadaka app can
reach signed time **over Tor** (which only carries TCP), ideally as an **onion
service**. See `../../CENSORSHIP.md` for the why.

## Untrusted by design
The relay **holds no server's key**. The Roughtime response is signed by the
server and bound to the client's nonce (fresh, from the block hash), so the relay
**cannot forge the time, nor alter or replay responses**. The worst it can do is
drop or delay (DoS). Therefore:
- the app hits **several relays run by distinct operators**, and
- it requires **k valid signatures from k distinct server keys** (the k-of-n is
  over servers, not over relays).

It doesn't matter who operates a relay: that is why running our own gives us
sovereignty without asking anyone's permission.

## Framing
Each TCP message: `"ROUGHTIM"` (8 bytes) · length `uint32` little-endian ·
packet. The packet is exactly the UDP datagram the app would send to the server.
The relay unwraps it from the frame, sends it over UDP, and returns the UDP
response framed the same way. The relay **does not interpret** the Roughtime
content.

## Usage
```sh
node rele.mjs \
  --map 2102=roughtime.cloudflare.com:2002 \
  --map 2103=roughtime.int08h.com:2002 \
  --map 2104=roughtime.se:2002 \
  --map 2105=time.txryan.com:2002
```
By default it listens on `127.0.0.1` (only local Tor reaches it). Flags:
`--bind ADDR`, `--timeout MS` (UDP timeout, default 5000).

(txryan already accepts direct TCP on :2002, so for that one the app can go
straight over Tor with no relay; it is included here for uniformity/redundancy.)

## Onion service (torrc)
```
HiddenServiceDir /var/lib/tor/sadaka-roughtime/
HiddenServicePort 2102 127.0.0.1:2102
HiddenServicePort 2103 127.0.0.1:2103
HiddenServicePort 2104 127.0.0.1:2104
HiddenServicePort 2105 127.0.0.1:2105
```
Restart Tor; the `.onion` address is in
`/var/lib/tor/sadaka-roughtime/hostname`. The app connects to `<onion>:2102..2105`
over Tor; each port reaches a distinct server. Several operators publish their
own onion and the app spreads its queries across them.

## Testing (no internet)
```sh
node prueba-local.mjs
```
It brings up a local UDP echo, runs the relay against it and verifies that the
bytes travel there and back intact through the TCP frame. It must print
`PRUEBA OK`.

Testing against real servers: once the Roughtime-TCP client exists (app side),
point it at `127.0.0.1:2102..2105` with the relay running.

## Notes
- No dependencies (only `node:net` and `node:dgram`). Node >= 16.
- Stateless and with no payload logging; one process can front several servers
  (several `--map`).
