# Fingerprints of each release

For every APK that is distributed: its `versionCode`, the fingerprint of its content
(`node reproducible/comparar-apk.mjs --huella <apk>`), the commit it was built from, and the
pinned toolchain. Anyone can recompute the fingerprint and compare.

| versionCode | Fingerprint | Commit | Toolchain | Reproducible |
|---|---|---|---|---|
| 4 | `080ccd43b90029ffd6a8f2d6284b6bdac2265d158ebfb0ce01aab1cc410e1646` (859 entries) | see "Commit" below | `construir.sh`: image `sha256:d8f38a1b…`, cmdline-tools `c71a5ad0…`, platform 37.0, build-tools 36.0.0, Gradle 9.6.0, AGP 9.5.3 | **On one machine**: built twice on the author's laptop (5-dic-2026), same fingerprint both times; signing the second one changed no entry. Not yet reproduced on a second machine |
| 4 (not distributed) | `417cb4b626fd5ca439c273f1b008d8aabe5f241e45a2d8dfa59ef596d4a47aa4` | (built before this was set up) | Android Studio on the author's laptop | **No**: built by hand, with `dependenciesInfo` and `vcsInfo` still in. It only ever ran on the author's own phone, during the pilot test of 5-dic-2026, and was replaced by the row above. It is written down so that an APK with versionCode 4 and this fingerprint is recognizable as what it is: not the release |

The distributed APK of versionCode 4 is the first row. The release certificate is
`5474337067eec75983539d030c3290790eb333003ecafbf5c28a72c9a0381ea0`
(`VHQzcGfux1mDU50DDDKQeQ6zMwA+yvv1wopyyaA4HqA=`, which is what `APP_SIGNATURE_DIGESTS_B64` holds
and what the chip attests inside every record).

**Commit**: the fingerprint of an APK does not depend on the commit it was built from (`vcsInfo`
is off on purpose, so that two checkouts of the same code give the same APK). What it does depend
on is the content of `SadakaProbe/`. The commit written in this column is the one whose
`tools/android-probe/` sources were copied into that project; for versionCode 4 that is the commit
that adds this row.

## Two builds, one machine: what that is worth and what it is not

Building twice in the same container on the same laptop rules out the usual accidents: a
timestamp, a path, a file order, a random seed baked into the APK. It does **not** rule out
anything that comes from this machine in particular — a cached artifact, a local Gradle setting, a
library that resolved to something else that day. Only a second person, on another machine,
getting `080ccd43…` turns this recipe into a checked property. Until then the honest claim is:
*the build is deterministic here, and the signed APK holds exactly what the container built*.
