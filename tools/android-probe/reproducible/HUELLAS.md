# Fingerprints of each release

For every APK that is distributed: its `versionCode`, the fingerprint of its content
(`node reproducible/comparar-apk.mjs --huella <apk>`), the commit it was built from, and the
pinned toolchain. Anyone can recompute the fingerprint and compare.

| versionCode | Fingerprint | Commit | Toolchain | Reproducible |
|---|---|---|---|---|
| 4 | `417cb4b626fd5ca439c273f1b008d8aabe5f241e45a2d8dfa59ef596d4a47aa4` | (built before this was set up) | Android Studio on the author's laptop, AGP 9.5.3, Gradle 9.6.0 | **No**: built by hand, with `dependenciesInfo` and `vcsInfo` still in. Kept here only as a record of what was tested on 5-dic-2026 |

The first row is honest about what it is: the APK of the pilot test, not a reproducible build.
The first release built through `reproducible/construir.sh` goes in the next row, and that one
can be checked by anyone.
