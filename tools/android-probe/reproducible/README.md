# Reproducible build

The donor tool only pays records made by an app signed with Sadaka's release key
(`APP_SIGNATURE_DIGESTS_B64` in `tools/registro/common.mjs`). That proves **who built the APK**,
not **what is inside it**: the same key could sign an app that lies about the location, or that
skips the challenge. What closes that gap is being able to take this public source, build it, and
get exactly the APK that people install.

This folder has what that takes. **It is not finished**: see "What is still missing".

## The idea

Signing does not change the contents of an APK, it adds a block of its own (scheme v2/v3). So:

- anyone builds the **unsigned** APK from this source, always in the same container;
- they compare it, entry by entry, with the **signed** APK that is distributed;
- if every entry matches, the signed APK holds exactly this code.

`comparar-apk.mjs` does the comparison and prints a **fingerprint**: the hash of the list of
entries and their contents. It is the same before and after signing, and whoever signs it, so a
release can publish its fingerprint and anyone can check it with one command.

## Checking an APK (what a donor does)

    # 1. the content is the published code
    ./construir.sh /path/to/the/android/studio/project
    node comparar-apk.mjs salida/app-release-unsigned.apk /path/to/app-release.apk

    # 2. and it is signed by Sadaka's key
    apksigner verify --print-certs /path/to/app-release.apk

The first must end in `IDENTICAL`. The second prints the certificate's SHA-256, which must be the
one in `APP_SIGNATURE_DIGESTS_B64` (`tools/registro/common.mjs`), the same one the chip attests
inside every record.

Without Docker, the comparison alone is still worth something: `node comparar-apk.mjs --huella
<apk>` gives the fingerprint of an APK, which can be compared with the one published for that
release (`HUELLAS.md`) and with what someone else got.

## Making a release (what the operator does)

1. Build the unsigned APK in the container: `./construir.sh <project>`.
2. Build it a second time and compare the two: `node comparar-apk.mjs <first> <second>` must say
   `IDENTICAL`. A recipe that is not deterministic on one machine cannot be on two.
3. Align it (`zipalign -p -f 4 salida/app-release-unsigned.apk alineado.apk`) and sign the aligned
   copy with the release key, which never goes into the container:
   `apksigner sign --ks ~/sadaka-release.jks --out app-release.apk alineado.apk`
   Type the password at the prompt; never on the command line, where it stays in the shell history.
4. Check that aligning and signing changed nothing but the signature:
   `node comparar-apk.mjs salida/app-release-unsigned.apk app-release.apk`
5. Check the certificate: `apksigner verify --print-certs app-release.apk` must print the SHA-256
   that `APP_SIGNATURE_DIGESTS_B64` holds (hex there, base64 in `common.mjs`:
   `node -e "console.log(Buffer.from('<hex>','hex').toString('base64'))"`).
6. Write down in `HUELLAS.md` the `versionCode`, the fingerprint, the commit, and the pinned
   versions of the toolchain.
7. Distribute **that** APK. Any other build of the same `versionCode` — one made in Android
   Studio to try something out, say — must never leave the machine it was built on, because
   `versionCode` is what donors use to tell builds apart.

## The pinned toolchain

Everything the build uses is named by its exact content, so two people on different days get the
same thing:

| What | Pinned by | Where |
|---|---|---|
| JDK 21 (the version Android Studio ships) | image digest `sha256:d8f38a1b…` | `Dockerfile` |
| Android command-line tools | SHA-256 `c71a5ad0…` (measured 5-dic-2026) | `Dockerfile` |
| Gradle 9.6.0 | `distributionSha256Sum` | the project's `gradle/wrapper/gradle-wrapper.properties` |
| Android plugin 9.5.3 and the libraries | exact versions | the project's `gradle/libs.versions.toml` |
| Android platform 37.0 and build-tools 36.0.0 | installed by exact version inside the image | `Dockerfile` |

Google serves the command-line tools under a name that says "latest", so the name pins nothing
and the checksum does all the work. If Google replaces that file, the build **stops** with a
checksum error rather than quietly using another toolchain. To move it on purpose: download it,
check it by hand, change the two lines in a commit of their own, and note it in `HUELLAS.md` —
the fingerprint of the APK will change.

To move the base image: `docker pull eclipse-temurin:21-jdk-jammy` and then
`docker inspect --format='{{index .RepoDigests 0}}' eclipse-temurin:21-jdk-jammy`.

## What this source already does to help

- `dependenciesInfo` off: AGP otherwise puts a blob in the APK that depends on the machine (and
  tells Google what libraries the app uses).
- `vcsInfo` off: otherwise the commit the build came from is stamped into the APK, so two
  checkouts of the same code give different APKs.
- R8 off: there is no optimizer whose version could change the bytecode.
- No code of our own is generated at build time, and no timestamp of ours goes in (AGP already
  writes a fixed date, 1981-01-01, in every zip entry).

## What is still missing

- **Nobody has reproduced a build on a second machine yet.** On the author's laptop the recipe is
  deterministic (two builds, same fingerprint) and the signed APK holds exactly what the container
  built — both checked on 5-dic-2026, see `HUELLAS.md`. But the property that matters is two
  *different* machines agreeing. Until someone else runs `construir.sh` and gets the fingerprint in
  `HUELLAS.md`, nothing here rules out something specific to this laptop.
- The build still reaches the network once for `platform-tools`, which Gradle looks for and the
  image does not carry (the build goes on without it). Installing it in the `Dockerfile` would
  make the build fully offline.
- Library dependencies are pinned by version, not locked: `./gradlew :app:dependencies --write-locks`
  would freeze the whole resolved tree, and the lock file should be committed.
- Longer term, the release key should not live on a laptop (HSM, or Play App Signing).
