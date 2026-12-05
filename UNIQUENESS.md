# UNIQUENESS.md — Proof of uniqueness / anti-sybil (v2)

> Current. Supersedes the earlier model (per-device nullifier on an own backend + economic caps). See PROTOCOL.md §5.

We do not seek global cryptographic uniqueness (that drags in biometric registration, KYC or a token oracle: rejected). What is scarce and non-biometric is **the body in space-time**: a person can only attend to one thing at a time.

- **One phone does one challenge at a time** (single sensor and screen).
- **One person handles one phone** (the challenge requires both hands per phone: tilt + two fingers in opposite corners, in time). Tested: with two phones one person CANNOT.
- **Only challenges at the announced event instant count.** Reinstalling the app gives another key and another device fingerprint, but it's useless: there is no second instant to exploit. Tested.
- The **device fingerprint** (chip intermediate certificate) persists across new keys and changes on reinstall; it expires in ~2 weeks. It helps remove duplicates, it is not the basis.
- Two real people at the same instant = two legitimate payouts. The goal is "one person, one payout", not to prevent people from being paid.

## What counts as "one phone" (declared limits)

The device fingerprint is the phone's attestation key, and Android has two kinds:

- **Phones launched with Android 13 or later:** Google issues each phone an individual, short-lived attestation key (Remote Key Provisioning). The verifier recognises these chains by the Google root they end in. A second valid record with the same fingerprint is a duplicate and is not paid.
- **Phones launched with Android 12 or earlier:** the attestation key was burnt in at the factory and is **shared by a whole production batch** (100,000 phones or more). Neighbours with the same model look identical, so the fingerprint cannot tell them apart. Rule: **up to 200 payouts per shared key and per event** (`MAX_PAYOUTS_PER_SHARED_KEY` in `tools/registro/common.mjs`). The cap is high on purpose and will be tuned with pilot data. It cuts both ways, and both are accepted: if more than 200 people with phones of the same batch take part in one event, those beyond the cap are left out (the order is deterministic: challenge instant, then record key); and a leaked factory key that Google has not yet revoked can fabricate at most 200 payouts per event. The two can combine: whoever holds a leaked key of a batch can choose keys that sort first and take that batch's places ahead of its real owners. Google's revocation list is what closes that door.
- **iPhones are not supported.** The proof rests on Android hardware key attestation. Apple's App Attest is a possible later path; it has not been studied.

None of this replaces the basis above: what stops double payouts is the single instant and the two-hands challenge. The fingerprint rules are the backstop.

Honest limit: a **farm with real bodies** in the zone (hired people, present, at the instant) can indeed multi-claim; it costs on the order of the payment itself, and the equal split (total ÷ N) bounds the incentive. It is the accepted residual, measurable in the pilot.
