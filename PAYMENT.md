# PAYMENT.md — Payments (v2)

> Current. Supersedes the earlier model (multi-donor orchestration via NWC + executor + the deployer's Cashu). See PROTOCOL.md §6.

**Non-custodial, no pooled funds, equal split.** Nobody holds the money: a multisig where "the AIs custody the donations" would be custody (it would recreate the pot and the intermediary, and make Sadaka a legal custodian).

- Each donor **locks** sats in an **individual lock** (LNURLcash/DLC) with two exits only: **pay** per the event's public rule, or an automatic **refund** to the donor after a timelock. "All the donations" = the sum of locks, not a pot.
- **Split rule: total raised ÷ number of verified recipients, in equal parts.** Removes the "verified but unpaid" case: everyone receives something.
- **k-of-n oracles**: they run the open and deterministic verifier; they can only sign payments that satisfy the formula, not redirect anything. If they don't sign, the money returns to the donor (acceptable worst case: never "someone keeps it").
- **Minimum floor** (parameter): if total/N < useful minimum, the minimum is paid in an order drawn with a block hash and the rest waits for more donations.
- The affected person's payout address signed in the record: Lightning address or **BOLT12** offer, **self-custodial** wallet. First real payment: 2026-11-27.

**LNURLcash** (donor commitment layer, under study): its author considers it viable ("like a DLC; the verifier is the oracle"). k-of-n via **MuSig2** (one Taproot leaf per subset of k oracles) or **FROST** (native threshold). Pending: confirm the contract can express "total ÷ N", not just "pay whoever the oracle signs". (Correction vs the old doc: LNURLcash is **not** rejected; in v2 it is the preferred donor-commitment path.)

Wallets with BOLT12 (Nov 2026): Phoenix yes (first receipt opens a channel, ~1% + mining). Breez SDK receives in its Liquid version. Spark/WoS unconfirmed.

## Pilot: Lightning address only

In the pilot the affected person uses a **Lightning address** (`user@domain`) from a self-custodial
wallet they set up themselves (Wallet of Satoshi is the easy path: install it, copy the address,
paste it into the app). **BOLT12 offers are not paid in the pilot** (`ALLOW_BOLT12 = false` in
`tools/registro/common.mjs`; the app only accepts an address): almost no wallet supports BOLT12 over
NWC yet, and the tool cannot inspect the invoice a wallet builds from an offer, so its amount and
proof of payment would rest entirely on the wallet. BOLT12 with blinded routes stays the end-state
(better privacy, destination bound to a node), to turn on once a wallet makes it verifiable.

## What the v1 donor tool checks about a payment, and what it cannot

`tools/registro/pagos.mjs`, when the payout address is a Lightning address:

- The invoice is for exactly the person's share. It is checked when it arrives and again right before the wallet is asked to pay.
- If the invoice carries a description hash (LNURL-pay, LUD-06), it must be the hash of this address's metadata, which ties the invoice to the request. Wallets that instead put a plain text description (Wallet of Satoshi among them), as BOLT11 allows, are accepted: there is no hash to check, and the amount and the proof of payment still bind the invoice.
- The request to the recipient's server goes over one connection to a public address that was checked, with no redirects and a size limit.
- "Paid" counts only with the preimage of that invoice's payment hash. Any other answer from the wallet is recorded as unknown and is never repeated blindly.

**What it cannot check: where the provider sends the money.** A Lightning address is served by the recipient's wallet provider, and that server writes the invoice. A dishonest or compromised provider can issue an invoice that pays itself, and nothing in the invoice would show it. The person chooses that provider and trusts it, as with any hosted wallet. Sadaka adds no trust of its own here, but it cannot remove this one.

A BOLT12 offer removes that trust, because the offer names the node that must sign the invoice. But the tool hands an offer to the wallet as it is and cannot inspect the invoice the wallet then receives: for offers, the exact amount and the proof of payment rest on the wallet.
