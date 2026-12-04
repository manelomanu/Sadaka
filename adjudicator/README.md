# Sadaka — Adjudicator (STEP 3)

Reference implementation of the Sadaka protocol's **adjudicator** (see `../PROTOCOL.md`).
Node + TypeScript, HTTP API, SQLite persistence. A **real** service, built in parallel to
the demo.

> **Legacy — earlier design.** This service implements the previous, guardian-based
> model (m-of-n guardians, a paying adjudicator). The current v2 protocol has **no
> guardians and no intermediary payer** (see `../PROTOCOL.md`). It is kept as a reference
> implementation and is not part of the v2 payment path. Section numbers cited below
> (§2, §4–§8) refer to the earlier protocol draft, not to the current `PROTOCOL.md`.

> **The PWA does NOT connect to this service yet.** The PWA still uses its *mocked*
> adjudicator (`../src/lib/mocks.js`). This is the real piece, isolated, ready to wire up
> later.

## What it does (PROTOCOL.md §2, §5, §6)

- Receives a **signed claim** (Nostr event, schnorr signature) and verifies it.
- Verifies the event's **authorization** signed **m-of-n** by guardians (identical content
  across signatures + pubkeys in the configured set).
- **Challenge-response anti-replay:** issues a signed, short-lived `nonce`; the `nonce` is
  burned on certification and cannot be reused.
- Computes and stores the **nullifier** in SQLite — `sha256(device_anchor, event_id)`,
  computed on the server from the *signed* anchor, never sent by the client. **It is not
  marked SPENT until there is a payment preimage.** If payment fails or the certificate
  expires, the reservation is released → the claim is retriable.
- Applies **caps**: per claim (flat), per total budget and per zone cell.
- Returns a **claim certification** signed by the adjudicator.

### What it does NOT do (on purpose)

The **Lightning payment leg (NWC)** is left *unwired* (PROTOCOL.md §4, "paying-adjudicator"
in v1). This service builds the **certification**; the `/settlement` endpoint *simulates*
payment confirmation (preimage) so the `pending → paid / failed` state machine can be
exercised end to end.

## Run

Requires Node 20+ (tested on 24).

```bash
cd adjudicator
npm install
npm run seed    # generates 3 guardians + authorizes the demo event (Venezuela 2026)
npm start       # API at http://localhost:8787  (or `npm run dev` with reload)
```

`seed` persists to `.data/` (gitignored): the adjudicator key, the guardians and the SQLite
database. It is idempotent — it reuses whatever already exists.

## Test with curl

**Reads (direct curl):**

```bash
curl -s http://localhost:8787/health | jq
curl -s http://localhost:8787/event/evt_demo_venezuela_2026 | jq
curl -s http://localhost:8787/dashboard/evt_demo_venezuela_2026 | jq
```

**Full signed flow.** The `claim` is signed with a Nostr key, so it is not composed by hand
in curl. The demo tool does the handshake and **also prints ready-to-paste curl commands**:

```bash
npm run demo:claim
# optional: npm run demo:claim <event_id> <device_anchor> <destination>
```

It prints: (1) the challenge `curl`, (2) the signed `claim` as a pasteable `curl`, (3) the
adjudicator's response (the certificate), and (4) the settlement `curl`s (success/failure)
and the dashboard one. Equivalent manual sequence:

```bash
# 1) challenge (you need a recipient_pubkey; demo:claim generates an ephemeral one)
curl -s -X POST http://localhost:8787/challenge -H 'content-type: application/json' \
  -d '{"event_id":"evt_demo_venezuela_2026","recipient_pubkey":"<hex64>"}' | jq

# 2) claim  → use the curl printed by `npm run demo:claim`

# 3) settle SUCCESS (marks the nullifier SPENT, state "paid")
curl -s -X POST http://localhost:8787/settlement -H 'content-type: application/json' \
  -d '{"claim_id":"<id>","result":"success","preimage":"<hex64>","sats":16000}' | jq

#    or settle FAILURE (releases the nullifier, claim retriable)
curl -s -X POST http://localhost:8787/settlement -H 'content-type: application/json' \
  -d '{"claim_id":"<id>","result":"failure"}' | jq
```

## API

| Method | Route | Description |
|---|---|---|
| `GET`  | `/health` | Status + adjudicator pubkey + number of guardians/threshold |
| `GET`  | `/event/:id` | Event authorization (and whether it is revoked) |
| `POST` | `/authorization` | Ingests a signed m-of-n authorization (used by the seed) |
| `POST` | `/challenge` | `{event_id, recipient_pubkey}` → `challenge` signed with a `nonce` |
| `POST` | `/claim` | Signed claim → `claim_certificate` (200) or `claim_rejected` (422) |
| `POST` | `/settlement` | `{claim_id, result:'success'\|'failure', preimage?, sats?}` |
| `POST` | `/revocation` | Signed m-of-n revocation → the adjudicator stops certifying |
| `GET`  | `/dashboard/:id` | Transparency: paid, sats, remaining budget |

Claim rejections (HTTP 422, `reason`): `bad_signature`, `pubkey_mismatch`, `unknown_event`,
`event_revoked`, `window_closed`, `unknown_nonce`, `nonce_replayed`, `nonce_expired`,
`liveness_failed`, `outside_geofence`, `no_destination`, `no_device_anchor`,
`already_claimed`, `already_pending`, `budget_exhausted`, `cell_cap_reached`.

## Nostr event types (PROVISIONAL kinds)

`PROTOCOL.md §8` leaves them unassigned. Used here as a draft (`src/protocol.ts`):
`event_authorization` 31111 · `challenge` 21111 · `claim` 1111 · `claim_certificate` 31112 ·
`payment_proof` 1113 · `claim_rejected` 1114 · `event_revocation` 31113.

## Structure

```
adjudicator/
  src/
    config.ts        # env, keys (persisted in .data/), guardian set
    protocol.ts      # Nostr kinds, canonical serialization, nullifier
    nostr.ts         # sign/verify (nostr-tools)
    db.ts            # SQLite schema (better-sqlite3)
    adjudicator.ts   # CORE: m-of-n, challenge, certify, settle, caps, dashboard
    seed.ts          # generates guardians + authorizes the demo event
    server.ts        # HTTP API (express)
  tools/
    make-claim.ts    # demo recipient: handshake + prints pasteable curls
```

## Trust model (summary; full in PROTOCOL.md §7.1)

The adjudicator is the **residual centralization point**: it is replicable and the client
can choose another. A corrupt adjudicator is bounded by the limited NWC budget (on the
payment leg, still unwired) and by the guardians' m-of-n threshold. The nullifier prevents
double-claiming per device; strong uniqueness (one human = one claim) is **not** guaranteed,
by design.
