# PROTOCOL.md — Sadaka v2 (canonical design)

> Current protocol document. Supersedes the earlier model (guardians / deployer / grant / PWA), which remains as historical in the other root `.md` files. Items marked **(tested)** work in the `tools/` prototype (Nov 2026); the rest is reasoned design.

## 1. What it is

A **protocol**: satoshis that travel from donors to people affected by a crisis, **with no guardians, no deployer, no intermediary payer and no pooled funds**. Nobody at Sadaka operates anything or touches the money. Positioned as complementary to NGOs (faster and more direct), not an "NGO killer".

## 2. Assumptions and declared limits

- Internet and cell towers standing; with no connectivity, Sadaka waits.
- **Not first response, but reconstruction.** Entry timing is decided by readiness conditions (acute disaster: weeks, once rescue is over and infrastructure has recovered; slow crisis: any window during the phase), never at 48h. And it is not a single event but **several recurring ones** across the recovery (human coordination + organic word-of-mouth growth). The founder sets it.
- The affected person has a decent Android (Android 11+): chip with attestation, fingerprint, locked bootloader. **No iPhone** in this version. Phones launched with Android 12 or earlier share their attestation key with their whole production batch: they are accepted with a cap of payouts per key and per event (UNIQUENESS.md).
- No biometric database, no one-human-per-person registry.
- To claim you must go outdoors for a few minutes (GPS mandatory; the network only confirms).
- **Out of scope, as limits, not failures:** screens cracked at the corners, inability to use both hands, coercion, and persecution by regimes or armed groups (total suppression). Sadaka is software, not a protection service.

## 3. Governance: a dial, not a switch

Censorship-resistant, **not** an unstoppable autonomous machine: humans never leave the money loop. **Permanent brakes:** donors are the final valve (nothing moves unless they fund it); the k-of-n oracles (no payment without their signature, and the money returns to the donor); versioned, public criteria and sources. **Phases:** (1) Curated — Bilal decides the events by hand, with public criteria and a dossier; (2) Assisted — the detector proposes, humans approve; (3) Federated — independent operators, k-of-n. Realistic scope: the huge middle of well-documented but underfunded crises; total suppression is out of scope.

## 4. The flow

1. **Event.** At launch Bilal curates it; in the mature phase the detector proposes it and several confirm (§7). Published to Nostr: zone, challenge instant (same for everyone), split parameters and the source dossier.
2. **Donor commitment.** Locks sats in an individual lock (§6): pay per the rule, or a timelocked refund.
3. **Enrolment.** Each phone creates a key in its chip bound to the fingerprint and sets its payout address.
4. **Synchronized challenge** at the announced instant (§5). Standard: a single instant per event.
5. **Public record.** Signed records to Nostr (all at once at close) and anchored to Bitcoin (OpenTimestamps).
6. **Closing.** When the time for the event is up, the operator publishes a **signed closing**: the list of its records, by Nostr id (`tools/registro/cerrar-evento.mjs`, `closing.mjs`). Donors then ask the relays for exactly those ids. Why: relays can only be walked by time, and anyone can publish, so flooding the second of a record — or burying the honest ones under junk — makes them unreachable with no error at all (demonstrated, third audit). That changes N, and with it who is paid and how much. An id cannot be buried. The closing does not prove the operator included everyone; an omission stays public and checkable by anyone, and the k-of-n oracles replace this trust later.
7. **Payment.** The donor tool / the oracles verify without trusting anyone, apply "one phone, one payout" and pay per the rule.
7. **Receipts.** Each payment publishes its own; anyone can sum the total.

Verify first, pay second.

## 5. The three proofs (tested)

### Authentic device
Key in StrongBox/TEE, fingerprint on every use. The certificate chains up to a Google root and declares secure hardware, verified boot, locked bootloader, app (package + signature). GrapheneOS supported via a list of boot keys (Pixel 10a and 8a). Google revocation list checked live (a revoked chip is rejected). Certificates expire in ~2 weeks → they are validated at the challenge date (anchored to Bitcoin).

### Person — synchronized challenge (v3)
Fingerprint at start and end. 5 gestures in time (a 6s window each, same time on every phone). Each gesture = one of five orientations on three axes (roll left/right, upright, screen to the ceiling, screen to the floor; a pose counts only while its axis carries most of gravity, so no fixed position satisfies two gestures and every sequence includes a roll and a screen-up/down) + two fingers in two circles in opposite corners → two hands per phone → **one person cannot do two phones**. Exactly two fingers, placed after the circles appear. Gestures derived from the hash of a Bitcoin block + the phone's key. Accelerometer data is stored (the record signs its hash) and the hand tremor is measured.

### Time — without trusting the phone clock
**Roughtime** servers (RFC 10049): time signed by third parties. Queried before (the opening fingerprint signs the responses) and after (with a number taken from the final signature). A time counts only if **at least two servers agree** (their intervals overlap), before and after; a server that disagrees with the rest is ignored, and two rival groups of the same size give no time. The phone checks every answer (signatures, Merkle tree) before using it, with the same rule. Servers: Cloudflare, int08h, roughtime.se, time.txryan.com.

### Location — verdict computed on the phone
The zone is a rectangle of coordinates fixed by the event's signed opening (in the pilot, signed by the operator's key); the record carries the opening's identifier, and the donor checks that event, instant and zone are the opening's. Raw data never leaves the phone. Checked at start and end: GPS inside the zone, GPS and network not mocked, GPS and network location agreeing (but not to the millimeter), operator of the zone's country. The verdict + a salted hash are published.

### Uniqueness — one body, one instant
One phone does one challenge at a time; one person handles one phone. Only challenges at the announced instant count → reinstalling the app (another key, another device fingerprint) gives no double payout. The device fingerprint (intermediate certificate) helps remove duplicates, it is not the basis: it identifies one phone only on phones launched with Android 13 or later; older phones share it across a production batch and are capped per event (UNIQUENESS.md). Alternative ready if the pilot calls for it: several instants with a majority from the same key (2 of 3).

## 6. Payments

Non-custodial, equal split with locks. Each donor **locks** sats in a lock (LNURLcash/DLC) with two exits: pay per the rule, or a timelocked refund. **Rule: total ÷ number of verified recipients, in equal parts** (removes the "verified but unpaid" case). The **k-of-n oracles**, running the open and deterministic verifier, only sign payments that satisfy the formula; if they don't sign, it returns to the donor. Anonymous payout address signed in the record (Lightning address or BOLT12 offer; self-custody). Minimum floor per person = parameter. First real payment: 2026-11-27. Pending with the LNURLcash author: that the contract express "total ÷ N"; k-of-n via MuSig2 (Taproot leaves per subset) or FROST.

## 7. How an event is born (detector)

This is the automation (Phases 2–3) of what Bilal curates at first. The oracle problem: not eliminated, distributed. **Three layers:** propose (a detective AI that reads a closed list of institutional sources, public criteria, "the model extracts, the rules decide"), confirm (several independent AIs), activate (the donors). **Rule:** ≥2 **independent** institutional sources above threshold (independence by product derivation: an aggregator that recomputes another doesn't count; GDACS recomputes from USGS → aggregator for quakes). The press corroborates **only in disputed crises** (conflict, hunger), as a per-type parameter. Zone = the smallest the sources point to, with a population cap. Implementation: `corroborator/` (see `corroborator/DESIGN.md`); v0 = earthquakes USGS+GEOFON, no LLM; deterministic versioned dossier. Vokter↔Sadaka language: three signed Nostr events (proposal, confirmation, opening).

## 8. Privacy

Priority: thieves and unnecessary exposure; state persecution is a declared limit. Measures: anonymous payout address (preferably one-use BOLT12 with blinded routes); **Tor** in the app (pending: Roughtime runs over UDP and Tor doesn't transport it); don't store raw coordinates and delete the record on payment; publish all records at once (crowd anonymity). Chip certificate: short-term risk bounded; long-term, a zero-knowledge proof (Longfellow ZK). See CENSORSHIP.md.

## 9. What everything rests on

1. The chip certificates (leaked manufacturer keys → covered with the Google revocation list).
2. The app signing key (reproducible builds).
3. A farm with real bodies in the zone (costs on the order of the payment itself).
4. Who creates the events: at launch Bilal, transparently; later the federated detector.

## 10. Prototype (tested 2026-11-27, in `tools/`)

`android-probe` (challenge app, Kotlin), `chip-test` (chip-test APK), `attest-verify` (verifiers), `registro` (Nostr + OpenTimestamps + donor tool). Phones: Pixel 10a and 8a with GrapheneOS.

Attacks tested and blocked: phone on the table; clock set back 5 min (Roughtime); two phones one person (v3 gestures); fake-GPS app inside and outside; generating another key on the same phone; reinstalling for another fingerprint; changing one byte of the record. (The two-phone attack with v2 gestures **succeeded** → redesigned to v3.)

## 11. Open

Cheap phones (test with volunteers); test with two real people at the same instant; Tor + Roughtime without UDP; on-device data deletion; one-use BOLT12; ZK long-term; legal (sanctions, trademark); confirm "total ÷ N" with LNURLcash; event parameters (minimum floor, population cap, checking period); detector (Phase B underway).

## References

Android attestation: https://developer.android.com/privacy-and-security/security-key-attestation · android/keyattestation · GrapheneOS boot keys: https://grapheneos.org/install/cli · RFC 10049 Roughtime · Idena (proof-of-person) · ReliefWeb (OCHA).
