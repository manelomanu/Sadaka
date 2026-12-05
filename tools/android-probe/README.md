# Challenge app (Android prototype)

Sources of the app, package `org.sadaka.probe`. They go into an ordinary Android Studio project:

| File here | Where it goes in the project |
|---|---|
| `MainActivity.kt`, `SadakaConfig.kt`, `SadakaCrypto.java`, `Roughtime.java`, `Nostr.java`, `Challenge.java`, `Payout.java` | `app/src/main/java/org/sadaka/probe/` |
| `project/AndroidManifest.xml` | `app/src/main/AndroidManifest.xml` |
| `project/app.build.gradle.kts` | `app/build.gradle.kts` |
| `project/data_extraction_rules.xml` | `app/src/main/res/xml/data_extraction_rules.xml` |
| `project/keystore.properties.example` | copy to `keystore.properties` (project root), fill in, keep out of git |

No library is added: signatures (Ed25519, BIP340), the Roughtime check, the small Nostr client and
the rules of the challenge are in the four Java files, with no Android dependency.

## What the app enforces (record version 6)

- The event (instant and zone) comes from an **opening signed by an operator key** compiled into
  the app (`SadakaConfig.kt`); the relays only carry it. The app no longer picks its own zone or instant.
- Every Roughtime answer is **checked on the phone** before its time is used, and a time counts
  only if **two servers agree**.
- The challenge is refused while **USB or wireless debugging** is on, and a touch counts only if it
  is a finger on the phone's own touchscreen.
- The gestures use **three axes** (roll left/right, upright, screen to the ceiling/floor). A gesture
  counts only while its axis carries most of gravity, so no fixed position satisfies two gestures:
  a phone on a stand, or a rig that only rocks sideways, cannot follow the sequence.
- The phone **publishes its own record** to the relays (throwaway Nostr key): no computer is needed.
- The raw location stays in the app's private storage, **encrypted at rest** with an AES-256-GCM
  key kept in the Android Keystore (non-exportable), and backups are off. Only its salted commitment
  is ever published.

## Checking the Java code without a phone

    cd test && node run-check.mjs [<folder of a real record> ...]

It makes test vectors with independent implementations (Node's Ed25519, the secp256k1 library
used by nostr-tools, the donor-side Roughtime verifier), compiles the Java files and runs them
against the vectors and against a relay started in the same process. Needs Node 20+, a JDK and
`npm install` done in `tools/registro`.

## Signing

Release builds are signed with the key whose SHA-256 is in `APP_SIGNATURE_DIGESTS_B64`
(`tools/registro/common.mjs`); a debug or home-made build is rejected by donors. The key and its
passwords stay out of the repo: copy `project/keystore.properties.example` to
`SadakaProbe/keystore.properties`, point it at the keystore (kept outside the project) and fill the
passwords. Without that file the project still builds in debug.

## Not reproducible yet

The build is not reproducible, so a donor cannot yet confirm that this source matches the signed
APK. Pending before a real event, together with moving the key off the laptop (HSM / Play App Signing).
