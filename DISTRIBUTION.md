# DISTRIBUTION.md — Split and distribution (v2)

> Current. Supersedes the earlier model (blackout + donors grant-and-leave + executor by snapshot).

## Splitting the money
See PAYMENT.md: per-donor locks, **total ÷ number of verified recipients in equal parts**, k-of-n oracles, timelocked refund. No executor, no payer with permissions, no pooled funds. Order within each split (for the minimum floor) drawn with a block hash.

## App distribution
Several channels at once, **always signed with the same key** (the "authentic app" proof is tied to the signature, not the store): Zapstore, F-Droid, Obtainium/direct APK, Google Play while it lasts. Aurora Store is NOT independent (it downloads from Google Play). Reproducible builds so anyone can verify the binary. On GrapheneOS, installing/reinstalling turns off the app's **Network** permission: the app must detect it and explain how to enable it. To distribute an APK use the "Generate APKs"/`assembleDebug` one; the run-button one is marked test-only and won't install.
