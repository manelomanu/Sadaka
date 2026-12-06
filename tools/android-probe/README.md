# Challenge app (Android prototype)

**This folder is the Android project**, package `org.sadaka.probe`: the sources are in
`app/src/main/java/org/sadaka/probe/`, and the gradle files, the manifest and the resources are
here beside them. There is no second copy anywhere, which is the point: what is published is what
is compiled, so the fingerprints in `reproducible/HUELLAS.md` mean something.

To build it:

- **as it is distributed**: `reproducible/construir.sh` (a pinned container, no arguments needed);
- **in Android Studio**: open this folder. It carries no Gradle wrapper on purpose — a wrapper
  downloads a Gradle of its own, which is one more thing the build would take from the network —
  so either point Studio at a Gradle 9.6.0 of your own, or make the wrapper yourself with
  `gradle wrapper --gradle-version 9.6.0` (it stays out of git). For a release APK, copy
  `keystore.properties.example` to `keystore.properties` and fill it in; it is git-ignored, and
  without it the project still builds in debug.

No library is added: signatures (Ed25519, BIP340), the Roughtime check, the small Nostr client and
the rules of the challenge — and the check of a Bitcoin block header — are in five Java files,
with no Android dependency.

## What the app enforces (record version 8)

- The event (instant and zone) comes from an **opening signed by an operator key** compiled into
  the app (`SadakaConfig.kt`); the relays only carry it. The app no longer picks its own zone or instant.
- The **block header travels inside the record** (80 bytes), and the app checks it before using
  it: that its double SHA-256 is the hash the explorer claims, and that it meets its own
  difficulty with a floor (`SadakaConfig.MAX_BLOCK_TARGET`). So an explorer that lies cannot feed
  the app an invented block to derive the gestures from — before, any hash would do — and the
  donor can check the same thing without asking anyone. Forging it is not lying, it is mining.
- Everything is published on a **regular Nostr kind** (`SadakaConfig.KIND`), which relays keep and
  nobody can replace. On the addressable kind this prototype started with, the operator could have
  published a second opening and the relays would have dropped the first, changing the instant or
  the zone of an event after the fact with nothing public to show it.
- Every Roughtime answer is **checked on the phone** before its time is used, and a time counts
  only if servers of **two different operators** agree — not just two different names. Who
  publishes each server is declared in the list, by its domain of record, and the same list and
  the same rule live on the donor's side; a selftest keeps them identical. Declared limit: two
  different domains could still be the same people, and that cannot be checked from here, so the
  rule is a floor, not a guarantee of two independent parties.
- The challenge is refused while **USB or wireless debugging** is on, and a touch counts only if it
  is a finger on the phone's **own** touchscreen (nothing external, nothing virtual).
- The gestures use **three axes** (roll left/right, upright, screen to the ceiling/floor). A gesture
  counts only while its axis carries most of gravity, so no fixed position satisfies two gestures:
  a phone on a stand, or a rig that only rocks sideways, cannot follow the sequence.
- The **two thumbs do not leave the screen** between the first gesture and the last (a second and
  a half of grace to reposition). Letting go is what one person needs in order to do the same on a
  second phone, so this is what stops one person from collecting twice. External pointing devices
  (a touchscreen, mouse or pen over USB or Bluetooth) and split screen are refused as well.
- The challenge may only **start within 10 seconds of the instant**. That number is what stops the
  attack the two-thumbs rule does not cover: doing the two phones ONE AFTER THE OTHER instead of
  at the same time. The second phone cannot start before the first is finished, because it demands
  the same two thumbs, so the rule holds exactly while

      window to start  <  time to complete a challenge

  Measured, not estimated. Three complete challenges by the author, who has done dozens, on
  different events and blocks: **34.538 s, 34.382 s, 36.817 s** — three and a half times the
  window, with 2.4 s of spread. The arithmetic alone misleads (5 holds of 1.2 s are only 6 s of
  holding): the rest goes on reading a sequence you do not know, turning the phone through four
  poses with both thumbs on targets that move, and starting a hold again whenever the pose breaks.
  And the second phone's sequence is not this one's — the seed carries its own public key — so
  having practised here does not help there.

  Why ten seconds and not fewer: in those same challenges the honest start arrived **2.335 s,
  3.908 s and 4.126 s** after the instant. A window of five seconds would begin shutting out
  people who are doing it right. What lies between four and ten is the honest person's margin, not
  a gift to the cheat, who needs thirty-four.

  **Anyone who changes `HOLD_MS`, `COUNT`, the poses or this window has to measure again and put
  the numbers here.** The inequality breaks silently by making the challenge EASIER, which is
  exactly what gets asked for when people complain that it fails.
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
passwords stay out of the repo: copy `keystore.properties.example` to `keystore.properties`, point
it at the keystore (kept outside the project) and fill in the passwords. Without that file the
project still builds in debug. The release procedure itself — build in the container, then sign —
is in `reproducible/README.md`.

## Reproducible build

The signature proves WHO built the APK; what proves WHAT is inside it is being able to build this
source and get the same APK. `reproducible/` has the recipe (a pinned container), the comparison
tool and the fingerprint of each release:

    node reproducible/comparar-apk.mjs --huella <apk>          # fingerprint of an APK
    node reproducible/comparar-apk.mjs <built.apk> <signed.apk>  # are they the same code?

Signing does not change the entries of an APK, so a build with no key can be compared with the
distributed signed one. The build already avoids what would make it differ from machine to machine
(`dependenciesInfo` and `vcsInfo` off, no R8), and every input is pinned by its content: the base
image by digest, Gradle and the Android command-line tools by SHA-256, the SDK pieces by exact
version, and all 544 library artifacts in `gradle/verification-metadata.xml`.

**The recipe has been reproduced on a second machine** — another distribution, another container
engine, SELinux enforcing, another user and another path, with the code taken by cloning this
repository — and versionCode 7 came out the same APK, entry by entry. Each release says in
`reproducible/HUELLAS.md` how many times its own APK was built, which is a separate question, and
what all of it still leaves open is there too.
