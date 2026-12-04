# UNIQUENESS.md — Proof of uniqueness / anti-sybil (v2)

> Current. Supersedes the earlier model (per-device nullifier on an own backend + economic caps). See PROTOCOL.md §5.

We do not seek global cryptographic uniqueness (that drags in biometric registration, KYC or a token oracle: rejected). What is scarce and non-biometric is **the body in space-time**: a person can only attend to one thing at a time.

- **One phone does one challenge at a time** (single sensor and screen).
- **One person handles one phone** (the challenge requires both hands per phone: tilt + two fingers in opposite corners, in time). Tested: with two phones one person CANNOT.
- **Only challenges at the announced event instant count.** Reinstalling the app gives another key and another device fingerprint, but it's useless: there is no second instant to exploit. Tested.
- The **device fingerprint** (chip intermediate certificate) persists across new keys and changes on reinstall; it expires in ~2 weeks. It helps remove duplicates, it is not the basis.
- Two real people at the same instant = two legitimate payouts. The goal is "one person, one payout", not to prevent people from being paid.

Honest limit: a **farm with real bodies** in the zone (hired people, present, at the instant) can indeed multi-claim; it costs on the order of the payment itself, and the equal split (total ÷ N) bounds the incentive. It is the accepted residual, measurable in the pilot.
