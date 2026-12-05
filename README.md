# Sadaka

**Direct crisis aid over Bitcoin Lightning, as a protocol** — satoshis travel from donors to the people affected by a crisis, with no intermediary, no custody, no pooled funds. Nobody at Sadaka operates anything or touches the money. Complementary to NGOs (faster and more direct), not an "NGO killer". ("Ong Killer" is only the internal codename.)

## The three proofs (tested on real phones, Nov 2026)
1. **Authentic device** — chip attestation (StrongBox/TEE, fingerprint on every use), GrapheneOS supported, Google revocation list.
2. **A present person** — a synchronized physical challenge (two hands per phone), with time proven by Roughtime (RFC 10049) and gestures derived from a Bitcoin block.
3. **Location** — verdict computed on the phone itself; the raw data never leaves the device.

The record is published to Nostr, anchored to Bitcoin (OpenTimestamps), and any donor verifies it without trusting anyone. When the event's time is up the operator publishes a **signed closing** — the list of its records, by id — so that relays cannot change who is in it and every donor reaches the same split. Non-custodial payment, equal split (total ÷ number of verified recipients).

## Status
Prototype tested on real phones (Pixel + GrapheneOS). **Pre-mainnet**: on signet / small tests, pending a security audit before mainnet. Research in progress, not a finished product.

## Where things are
- **PROTOCOL.md** — canonical design. Start here.
- **LOCATION / UNIQUENESS / PAYMENT / DISTRIBUTION / CENSORSHIP / FRAUD-METRIC / TIMESTAMP** — detail by topic.
- **tools/** — tested prototype (challenge app, chip test, verifiers, publishing / donor tool).
- **corroborator/** — event detector (parallel R&D; see `corroborator/DESIGN.md`).
- **adjudicator/** — adjudicator for the censorship-resistance flow (demo).
- **src/**, **public/** — demonstration PWA.
- **AUTORIA.md** + **autoria/** — prototype authorship, sealed with OpenTimestamps.

## Checks you can run
No phone, wallet or network needed (Node 20+ and Python 3.10+):
- `cd tools/registro && npm install --omit=optional && npm test` — donor tool: payout rules, relay paging, paying over NWC against a wallet simulated in-process, sealing, and the verifier's defences.
- `cd tools/android-probe/test && node run-check.mjs` — the app's own checks (signatures, time rule, Nostr), against independent implementations. Needs a JDK.
- `node tools/android-probe/reproducible/comparar-apk.mjs --huella <apk>` — the fingerprint of an APK's content, to compare with the one published for that release (`tools/android-probe/reproducible/HUELLAS.md`).
- `cd corroborator && python3 -m pytest -q` — event detector.
- `npm install && npm test` at the root — demonstration PWA.

With network, and still without moving any money: `cd tools/registro && node netcheck.mjs` checks that the revocation list, the relays and the OpenTimestamps calendars can be reached.

## License
AGPL-3.0-or-later. See LICENSE.
