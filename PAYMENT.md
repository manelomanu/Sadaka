# PAYMENT.md — Payments (v2)

> Current. Supersedes the earlier model (multi-donor orchestration via NWC + executor + the deployer's Cashu). See PROTOCOL.md §6.

**Non-custodial, no pooled funds, equal split.** Nobody holds the money: a multisig where "the AIs custody the donations" would be custody (it would recreate the pot and the intermediary, and make Sadaka a legal custodian).

- Each donor **locks** sats in an **individual lock** (LNURLcash/DLC) with two exits only: **pay** per the event's public rule, or an automatic **refund** to the donor after a timelock. "All the donations" = the sum of locks, not a pot.
- **Split rule: total raised ÷ number of verified recipients, in equal parts.** Removes the "verified but unpaid" case: everyone receives something.
- **k-of-n oracles**: they run the open and deterministic verifier; they can only sign payments that satisfy the formula, not redirect anything. If they don't sign, the money returns to the donor (acceptable worst case: never "someone keeps it").
- **Minimum floor** (parameter): if total/N < useful minimum, the minimum is paid in an order drawn with a block hash and the rest waits for more donations.
- The affected person's payout address signed in the record: Lightning address or **BOLT12** offer, **self-custodial** wallet (decision #36). First real payment: 2026-11-27.

**LNURLcash** (donor commitment layer, under study): its author considers it viable ("like a DLC; the verifier is the oracle"). k-of-n via **MuSig2** (one Taproot leaf per subset of k oracles) or **FROST** (native threshold). Pending: confirm the contract can express "total ÷ N", not just "pay whoever the oracle signs". (Correction vs the old doc: LNURLcash is **not** rejected; in v2 it is the preferred donor-commitment path.)

Wallets with BOLT12 (Nov 2026): Phoenix yes (first receipt opens a channel, ~1% + mining). Breez SDK receives in its Liquid version. Spark/WoS unconfirmed.
