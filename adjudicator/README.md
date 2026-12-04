# Sadaka — Adjudicador (PASO 3)

Implementación de referencia del **adjudicador** del protocolo Sadaka (ver `../PROTOCOL.md`).
Node + TypeScript, API HTTP, persistencia SQLite. Servicio **real**, construido en
paralelo al demo.

> **La PWA NO se conecta a este servicio todavía.** La PWA sigue usando su
> adjudicador *mockeado* (`../src/lib/mocks.js`). Esto es la pieza real, aislada,
> lista para cablear más adelante.

## Qué hace (PROTOCOL.md §2, §5, §6)

- Recibe un **reclamo firmado** (evento Nostr, firma schnorr) y lo verifica.
- Verifica la **autorización del evento** firmada **m-de-n** por guardianes
  (contenido idéntico entre firmas + pubkeys en el conjunto configurado).
- **Challenge-response anti-replay:** emite un `nonce` firmado y de caducidad
  corta; el `nonce` se quema al certificar y no puede reusarse.
- Calcula y almacena el **nullifier** en SQLite — `sha256(device_anchor, event_id)`,
  computado en el servidor desde el ancla *firmada*, nunca enviado por el cliente.
  **No se marca GASTADO hasta que hay preimage de pago.** Si el pago falla o el
  certificado caduca, la reserva se libera → el reclamo es reintentable.
- Aplica **caps**: por reclamo (plano), por presupuesto total y por celda de zona.
- Devuelve una **certificación del reclamo** firmada por el adjudicador.

### Qué NO hace (a propósito)

La **pata de pago Lightning (NWC)** queda *sin cablear* (PROTOCOL.md §4,
"adjudicador-que-paga" en v1). Este servicio construye la **certificación**; el
endpoint `/settlement` *simula* la confirmación del pago (preimage) para poder
ejercitar la máquina de estados `pendiente → pagado / fallido` de punta a punta.

## Arrancar

Requiere Node 20+ (probado en 24).

```bash
cd adjudicator
npm install
npm run seed    # genera 3 guardianes + autoriza el evento demo (Venezuela 2026)
npm start       # API en http://localhost:8787  (o `npm run dev` con reload)
```

El `seed` persiste en `.data/` (gitignored): clave del adjudicador, guardianes y
la base SQLite. Es idempotente — reutiliza lo que ya exista.

## Probar con curl

**Lectura (curl directo):**

```bash
curl -s http://localhost:8787/health | jq
curl -s http://localhost:8787/event/evt_demo_venezuela_2026 | jq
curl -s http://localhost:8787/dashboard/evt_demo_venezuela_2026 | jq
```

**Flujo firmado completo.** El `claim` va firmado con una clave Nostr, así que no
se compone a mano en curl. La herramienta de demo hace el handshake y **además
imprime los comandos curl listos para pegar**:

```bash
npm run demo:claim
# opcional: npm run demo:claim <event_id> <device_anchor> <destination>
```

Imprime: (1) el `curl` del challenge, (2) el `claim` firmado como `curl` pegable,
(3) la respuesta del adjudicador (el certificado), y (4) los `curl` de
liquidación (éxito/fallo) y del dashboard. Secuencia manual equivalente:

```bash
# 1) challenge (necesitas una recipient_pubkey; demo:claim genera una efímera)
curl -s -X POST http://localhost:8787/challenge -H 'content-type: application/json' \
  -d '{"event_id":"evt_demo_venezuela_2026","recipient_pubkey":"<hex64>"}' | jq

# 2) claim  → usa el curl que imprime `npm run demo:claim`

# 3) liquidar ÉXITO (marca el nullifier GASTADO, estado "pagado")
curl -s -X POST http://localhost:8787/settlement -H 'content-type: application/json' \
  -d '{"claim_id":"<id>","result":"success","preimage":"<hex64>","sats":16000}' | jq

#    o liquidar FALLO (libera el nullifier, reclamo reintentable)
curl -s -X POST http://localhost:8787/settlement -H 'content-type: application/json' \
  -d '{"claim_id":"<id>","result":"failure"}' | jq
```

## API

| Método | Ruta | Descripción |
|---|---|---|
| `GET`  | `/health` | Estado + pubkey del adjudicador + nº de guardianes/umbral |
| `GET`  | `/event/:id` | Autorización del evento (y si está revocado) |
| `POST` | `/authorization` | Ingiere autorización firmada m-de-n (lo usa el seed) |
| `POST` | `/challenge` | `{event_id, recipient_pubkey}` → `challenge` firmado con `nonce` |
| `POST` | `/claim` | Reclamo firmado → `claim_certificate` (200) o `claim_rejected` (422) |
| `POST` | `/settlement` | `{claim_id, result:'success'\|'failure', preimage?, sats?}` |
| `POST` | `/revocation` | Revocación firmada m-de-n → el adjudicador deja de certificar |
| `GET`  | `/dashboard/:id` | Transparencia: pagados, sats, presupuesto restante |

Rechazos de reclamo (HTTP 422, `reason`): `bad_signature`, `pubkey_mismatch`,
`unknown_event`, `event_revoked`, `window_closed`, `unknown_nonce`,
`nonce_replayed`, `nonce_expired`, `liveness_failed`, `outside_geofence`,
`no_destination`, `no_device_anchor`, `already_claimed`, `already_pending`,
`budget_exhausted`, `cell_cap_reached`.

## Tipos de evento Nostr (kinds PROVISIONALES)

`PROTOCOL.md §8` los deja por asignar. Usados aquí como borrador (`src/protocol.ts`):
`event_authorization` 31111 · `challenge` 21111 · `claim` 1111 ·
`claim_certificate` 31112 · `payment_proof` 1113 · `claim_rejected` 1114 ·
`event_revocation` 31113.

## Estructura

```
adjudicator/
  src/
    config.ts        # env, claves (persistidas en .data/), conjunto de guardianes
    protocol.ts      # kinds Nostr, serialización canónica, nullifier
    nostr.ts         # firmar/verificar (nostr-tools)
    db.ts            # esquema SQLite (better-sqlite3)
    adjudicator.ts   # NÚCLEO: m-de-n, challenge, certify, settle, caps, dashboard
    seed.ts          # genera guardianes + autoriza el evento demo
    server.ts        # API HTTP (express)
  tools/
    make-claim.ts    # receptor de demo: handshake + imprime curls pegables
```

## Modelo de confianza (resumen; completo en PROTOCOL.md §7.1)

El adjudicador es el **punto de centralización residual**: es replicable y el
cliente puede elegir otro. Un adjudicador corrupto está acotado por el
presupuesto NWC limitado (en la pata de pago, aún sin cablear) y por el umbral
m-de-n de los guardianes. El nullifier evita doble-cobro por dispositivo; la
unicidad fuerte (un humano = un cobro) **no** se garantiza, por diseño.
