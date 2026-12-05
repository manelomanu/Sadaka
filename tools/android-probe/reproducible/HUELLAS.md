# Fingerprints of each release

For every APK that is distributed: its `versionCode`, the fingerprint of its content
(`node reproducible/comparar-apk.mjs --huella <apk>`), the commit it was built from, and the
pinned toolchain. Anyone can recompute the fingerprint and compare.

The toolchain is the same for every row below, and it is the one `construir.sh` pins: image
`sha256:d8f38a1b…` (JDK 21), Gradle 9.6.0 (`bbaeb2fe…`), cmdline-tools `c71a5ad0…`, platform 37.0,
build-tools 36.0.0, AGP 9.5.3, and every library artifact by SHA-256
(`gradle/verification-metadata.xml`).

| versionCode | Fingerprint | What it is | Reproduced |
|---|---|---|---|
| **5** (current) | `a886c1b84cca98ebe42d14aec4183c98bf5c24460c5ecf486ab4cbd98f3f6e3e` (859 entries) | Openings, closings and records on a regular Nostr kind, which nobody can rewrite. The release donors require (`APP_MIN_VERSION`) | **Built once** (5-dic-2026), signed and compared against the unsigned APK: identical. The recipe is the one that gave the same fingerprint three times for versionCode 4, but that was not re-checked here |
| 4 | `080ccd43b90029ffd6a8f2d6284b6bdac2265d158ebfb0ce01aab1cc410e1646` (859 entries) | Superseded by 5. Published on an addressable kind, where the operator could have replaced an opening after the fact | **Three times on one machine, with different inputs** (5-dic-2026): see below |
| 4 (never distributed) | `417cb4b626fd5ca439c273f1b008d8aabe5f241e45a2d8dfa59ef596d4a47aa4` | Built by hand in Android Studio, with `dependenciesInfo` and `vcsInfo` still in. It only ever ran on the author's own phone, during the pilot test of 5-dic-2026 | **No.** It is written down so that an APK with versionCode 4 and this fingerprint is recognizable as what it is: not a release |

The release certificate is
`5474337067eec75983539d030c3290790eb333003ecafbf5c28a72c9a0381ea0`
(`VHQzcGfux1mDU50DDDKQeQ6zMwA+yvv1wopyyaA4HqA=`, which is what `APP_SIGNATURE_DIGESTS_B64` holds
and what the chip attests inside every record).

**There is no commit column on purpose**: the fingerprint of an APK does not depend on the commit
it was built from (`vcsInfo` is off, so that two checkouts of the same code give the same APK).
What it depends on is the content of `tools/android-probe/`, which is published in full. To find
the commit for a fingerprint, look for the one that added its row here.

**Not yet tested end to end.** versionCode 5 changed where everything is published. The tools and
the app agree on the new kind (checked by `selftest.mjs` and by the Java cross-check), and the
relays were measured to accept it (`probar-kind.mjs`), but no event has been opened, challenged,
closed and paid on it yet. Until one has, treat this release as built and not proven.

## What was actually checked, and what it leaves open

`080ccd43…` came out of three builds whose inputs differed on purpose:

1. From a separate Android Studio project directory, with the JDK that Gradle downloaded from
   foojay at build time (`OpenJDK25U-jdk_x64_linux_hotspot_25-any-vendor-25.0.3_9`) and the Gradle
   that the project's wrapper downloaded.
2. The same again, to see whether anything in the build was recording a time, a path or an order.
3. From the project as published in this repository, with the JDK 21 of the container and the
   Gradle installed in the container by checksum — the two downloads of (1) removed, which is what
   `construir.sh` now does.

So: nothing in the APK depends on the time of the build, on the JDK version, on where the project
sits, or on how Gradle got there. And the project published here builds the APK that is
distributed, which before (3) nobody outside could have checked, because the project was not
published — only the sources and four templates were.

Then the APK of (3) was signed with the release key and compared against the unsigned one,
entry by entry: identical. Signing adds its own block and changes no file inside.

A fourth build, with the libraries pinned by SHA-256, gave the same fingerprint again — and
altering one of those checksums on purpose stopped the build ("Dependency verification failed for
configuration ':app:releaseRuntimeClasspath'"), which is how we know the pinning is enforced and
not just a file sitting there.

What this still does not rule out: anything specific to this laptop — a Docker layer built from a
mirror, or a library that was already something other than what Google published on the day its
checksum was measured here. That is what a second machine would rule out, and nobody has run
`construir.sh` on one yet. Until then the honest claim
is *deterministic here, across different toolchains, and the signed APK holds exactly what the
container built* — not *reproducible*.
