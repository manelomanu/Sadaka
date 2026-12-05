# Timestamping / Bitcoin anchoring — Sadaka

> **v2:** current audit layer. The k-of-n signers formerly called "guardians" are now the **oracles** of the split (PAYMENT.md). "MIT" → now AGPL-3.0 planned. The rest of the anchoring design stands.

Design document. **AUDIT** layer, not the payment path. Companion to DISTRIBUTION.md, UNIQUENESS.md, LOCATION.md. Based on the Timestamp Bot (OpenTimestamps) evaluation and its analysis.

## 1. What it solves and what it doesn't

Solves: an independent, permanent **proof-of-existence-by-date** of each split round, verifiable against Bitcoin even if Sadaka, the oracles and the calendars disappear. It is the trustless audit artifact of the "verifiable split / fraud = leakage" story (DISTRIBUTION §8).

Does NOT solve: it doesn't make true what it seals (*garbage in, garbage anchored* → zero help to the humanity / uniqueness / location pillars), it isn't real-time (confirms in hours → async, never a payment gate), and on its own it doesn't prove order or non-equivocation (that's own logic, §3).

## 2. Hard decision: salt + chaining from the FIRST datum

These are **retroactive** properties: they can't be added later without losing them. Therefore, from the first real pilot datum:

- Each auditable item is committed as a leaf `= H(salt ‖ type ‖ data)`, with **random salt ≥128 bits** kept off-chain. Without salt, low-entropy data (nullifier, liveness yes/no, approximate location) is brute-forceable and the Merkle branches leak siblings.
- Rounds are **chained**: `R_n = H(R_{n-1} ‖ round_root ‖ n_leaves ‖ recent_blockhash)`. The recent block hash gives the lower bound ("not before block Y").

The OTS anchoring itself can be plugged in later; the salt and the chaining **cannot**.

## 3. The bulk of the guarantee is already ours (Nostr + oracles)

Order, non-equivocation and immediate commitment are NOT given by Bitcoin: they are given by the **oracles signing `R_n` k-of-n** and publishing it to **Nostr**. Bitcoin only adds the seal "it existed before date X, checkable without us, forever".

- Immediate / free / already exists: oracles k-of-n sign `R_n` → immediate commitment (works offline / local mesh); Nostr publication → public anti-equivocation.
- Deferred / cheap / unique: OTS anchoring of `R_n` → permanent, independent proof of existence.

## 4. Flow (per round)

1. Per item: `leaf = H(salt ‖ type ‖ data)`. Types: liveness, nullifier, location, oracle signature, payment_proof, round snapshot.
2. Round close: Merkle of leaves + `n_leaves`; `R_n = H(R_{n-1} ‖ round_root ‖ n_leaves ‖ recent_blockhash)`.
3. The oracles sign `R_n` k-of-n.
4. Publish `R_n` + signatures as a Nostr event.
5. Anchor `R_n` with an **own transaction** from Sadaka's node/wallet (sovereign anchoring, Timestamp Bot Phase 2 — §6); public calendars remain an optional fallback. Keep the `.ots`; upgrade on confirmation; archive with the block header; verify with an own node. For economy it is **anchored in batches on a cadence** (one tx per batch of rounds): the chaining (§2) keeps each intermediate round ordered and provable without its own tx.
6. Completeness: commit `n_leaves` + full snapshot to be able to prove "these were ALL the round's payments".

## 5. Verification

An external verifier needs only: the datum, its salt, the Merkle branch up to `R_n`, the chain of roots and the `.ots`. Nothing depends on Sadaka or a third party to stay valid. States: valid / invalid / pending / **NOT verifiable** (a network failure is never presented as a false proof).

**A non-inclusion proof stands only together with the completeness check.** The proof shows two adjacent leaves that bracket the absent one. That means "absent" only if the round's leaves really are sorted, and nothing inside the proof shows it: whoever builds the round could leave them unsorted and still produce a valid-looking proof for a leaf that is in the tree. So the verifier must also run the completeness check (the full list recomputes to the same root, step 6 of §4), or rely on someone who did.

## 6. About the Timestamp Bot product

Alpha, one maintainer, no external audit → **NOT a critical dependency**. The anchoring primitive = **mature OpenTimestamps** (Python / JS / Rust clients). From Timestamp Bot we adopt as reference: the **self-contained bundle** (manifest + JWS + `.ots` + block header), the **valid / not-verifiable** distinction, and the **static in-browser verifier**. The per-round tree + chaining + oracle signatures is Sadaka's own logic (they don't offer it).

**Phase 2 done and tested (2026-11-30):** the Timestamp Bot already anchors with an **own transaction**, without depending on third-party calendars, and the proofs are validated by the **unmodified official OpenTimestamps client**. Tested end-to-end on **signet**: a real round with public and private items, anchoring confirmed in a block and a specific item's proof validated down to Bitcoin. Repo: https://github.com/manelomanu/timestamp-bot . This is the sovereign anchoring the audit layer needed: no one can refuse to seal or vanish with your calendar, and it stays trustless and interoperable. **The bitcoind/signet node Bilal set up is the anchoring node for this layer** — that's where its purpose is assigned.

**Phase 4 done and tested (2026-11-30):** an own calendar compatible with OpenTimestamps, **serveable over Tor (.onion)**; the unmodified official client seals, upgrades and verifies through a real .onion, anchoring with an own transaction. This gives Sadaka's audit layer **sovereign, Tor-served** anchoring, without depending on third-party calendars. **Integration note:** `javascript-opentimestamps` does NOT support a SOCKS proxy; to consume over .onion you must wrap the client with `torsocks`. Our `tools/registro/sellar.mjs` no longer uses that library (it has its own minimal stamp client, `ots-stamp.mjs`, and takes `--calendar=<url>`), but it is still plain Node with no proxy support, so the same applies. See Timestamp Bot's `docs/CALENDARIO.md §9`. Still on **signet**; the wallet needs an **audit** before mainnet with real money.

## 7. Honest residual

- OTS is not an eIDAS qualified timestamp: no presumption of accuracy; don't sell it as legal proof.
- Confirmation latency in hours; the anchoring proves the **anchoring** date, not the creation date (the recent-blockhash lower bound bounds the real window).
- Dependence on public calendars: **solved (Phase 2)** with own-transaction anchoring; calendars remain an optional fallback. Cost: one tx fee per anchoring batch (negligible per item when anchored in batches); on mainnet, a hot wallet with minimal funds and fee control (RBF/CPFP). Plan B if some node filters OP_RETURN: commit inside a normal tx.

## Sources

- Timestamp Bot (sovereign OpenTimestamps anchoring) — https://github.com/manelomanu/timestamp-bot
- OpenTimestamps — official clients and calendar servers.
