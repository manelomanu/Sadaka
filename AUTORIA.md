# Authorship

**Sadaka** (project "Ong Killer") — a protocol for direct crisis aid over Bitcoin Lightning, with no intermediaries.

Idea, design and project direction: **Manel Ruiz Planas ("Bilal")**, Catalonia / Formentera, Spain.

© 2026 Manel Ruiz Planas. Licensed under AGPL-3.0-or-later (see LICENSE).

## Proof of authorship and date

Each important repository milestone is sealed on the Bitcoin blockchain with OpenTimestamps
(the `autoria/` folder): a manifest with the commit identifier and the SHA-256 hash of all the
code at that commit, plus its `.ots` file. Anyone can check with `ots verify` that that
code existed on that date.

## Milestones

- 2026-11-27 — First end-to-end prototype on real phones: chip attestation
  (Pixel 10a and 8a with GrapheneOS), a synchronized two-handed challenge in time, time proven by
  Roughtime servers, a location verdict computed on the phone, publication to Nostr with
  anchoring to Bitcoin, and independent donor verification.
- 2026-12-05 — Complete prototype proven on a real phone and with a real Lightning payment:
  a signed event opening (instant and zone) verified on the phone; the synchronized three-axis
  two-handed challenge at the fixed instant, time proven by Roughtime (only times where two
  servers agree); a location verdict against the zone; the phone publishing its own record to
  Nostr; independent donor verification of the whole chain; and a non-custodial Lightning payout
  with a preimage. Only an app signed with the author's release key produces accepted records.
