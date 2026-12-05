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
2. Sign it with the release key (the key never goes into the container):
   `apksigner sign --ks ~/sadaka-release.jks --out app-release.apk salida/app-release-unsigned.apk`
3. Check that signing changed nothing but the signature:
   `node comparar-apk.mjs salida/app-release-unsigned.apk app-release.apk`
4. Write down in `HUELLAS.md` the `versionCode`, the fingerprint, the commit, and the pinned
   versions of the toolchain.

## Pinning the toolchain (to be done once)

A build is only reproducible if everyone uses the same tools. The `Dockerfile` has two lines
marked `PIN` and it **refuses to build** until they are filled:

- the base image, by digest: `docker pull eclipse-temurin:21-jdk-jammy` and then
  `docker inspect --format='{{index .RepoDigests 0}}' eclipse-temurin:21-jdk-jammy`;
- the Android command-line tools: the exact zip name from
  https://developer.android.com/studio#command-line-tools-only and its SHA-256
  (`sha256sum` of the downloaded file; the page publishes it too).

Write both into the `Dockerfile` and commit it. From that moment the image is one exact thing.

The rest of the toolchain is already pinned by the project: Gradle by the wrapper and its
`distributionSha256Sum`, the Android plugin and the libraries by `gradle/libs.versions.toml`, and
the JDK by the base image.

## What this source already does to help

- `dependenciesInfo` off: AGP otherwise puts a blob in the APK that depends on the machine (and
  tells Google what libraries the app uses).
- `vcsInfo` off: otherwise the commit the build came from is stamped into the APK, so two
  checkouts of the same code give different APKs.
- R8 off: there is no optimizer whose version could change the bytecode.
- No code of our own is generated at build time, and no timestamp of ours goes in (AGP already
  writes a fixed date, 1981-01-01, in every zip entry).

## What is still missing

- **Nobody has reproduced a build yet.** The recipe is written; the proof is two different
  machines getting the same fingerprint, and that has not happened. Until it does, this folder is
  scaffolding, not a guarantee.
- The `PIN` lines are empty, so the image is not yet one exact thing.
- Library dependencies are pinned by version, not locked: `./gradlew :app:dependencies --write-locks`
  would freeze the whole resolved tree, and the lock file should be committed.
- Longer term, the release key should not live on a laptop (HSM, or Play App Signing).
