# Relé Roughtime TCP→UDP

Expone un servidor Roughtime (UDP) como punto **TCP**, para que la app de
Sadaka alcance la hora firmada **por Tor** (que solo transporta TCP), idealmente
como **servicio onion**. Ver `../../CENSORSHIP.md` para el porqué.

## No confiable por diseño
El relé **no tiene la clave de ningún servidor**. La respuesta Roughtime va
firmada por el servidor y atada al nonce del cliente (fresco, del hash del
bloque), así que el relé **no puede falsear la hora ni alterar ni reusar
respuestas**. Lo peor que puede hacer es tirar o retrasar (DoS). Por eso:
- la app pega a **varios relés de operadores distintos**, y
- exige **k firmas válidas de k claves de servidor distintas** (el k-de-n es
  sobre servidores, no sobre relés).

Da igual quién opere un relé: por eso montar los nuestros nos da soberanía sin
pedirle permiso a nadie.

## Enmarcado
Cada mensaje TCP: `"ROUGHTIM"` (8 bytes) · longitud `uint32` little-endian ·
paquete. El paquete es exactamente el datagrama UDP que la app mandaría al
servidor. El relé lo saca del marco, lo manda por UDP, y devuelve la respuesta
UDP enmarcada igual. El relé **no interpreta** el contenido Roughtime.

## Uso
```sh
node rele.mjs \
  --map 2102=roughtime.cloudflare.com:2002 \
  --map 2103=roughtime.int08h.com:2002 \
  --map 2104=roughtime.se:2002 \
  --map 2105=time.txryan.com:2002
```
Por defecto escucha en `127.0.0.1` (solo Tor local lo alcanza). Flags:
`--bind DIR`, `--timeout MS` (timeout UDP, def. 5000).

(txryan ya acepta TCP directo en :2002, así que para ese la app puede ir
directa por Tor sin relé; se incluye aquí por uniformidad/redundancia.)

## Servicio onion (torrc)
```
HiddenServiceDir /var/lib/tor/sadaka-roughtime/
HiddenServicePort 2102 127.0.0.1:2102
HiddenServicePort 2103 127.0.0.1:2103
HiddenServicePort 2104 127.0.0.1:2104
HiddenServicePort 2105 127.0.0.1:2105
```
Reinicia Tor; la dirección `.onion` está en
`/var/lib/tor/sadaka-roughtime/hostname`. La app conecta a `<onion>:2102..2105`
por Tor; cada puerto llega a un servidor distinto. Varios operadores publican
su propia onion y la app reparte las consultas entre ellas.

## Probar (sin internet)
```sh
node prueba-local.mjs
```
Levanta un eco UDP local, monta el relé contra él y verifica que los bytes van y
vuelven intactos a través del marco TCP. Debe imprimir `PRUEBA OK`.

Prueba contra servidores reales: cuando exista el cliente Roughtime-TCP (lado
app), apuntarlo a `127.0.0.1:2102..2105` con el relé en marcha.

## Notas
- Sin dependencias (solo `node:net` y `node:dgram`). Node >= 16.
- Sin estado y sin registro de payloads; un proceso puede frontear varios
  servidores (varios `--map`).
