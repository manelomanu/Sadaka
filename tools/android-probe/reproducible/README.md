# Reproducible build

The donor tool only pays records made by an app signed with Sadaka's release key
(`APP_SIGNATURE_DIGESTS_B64` in `tools/registro/common.mjs`). That proves **who built the APK**,
not **what is inside it**: the same key could sign an app that lies about the location, or that
skips the challenge. What closes that gap is being able to take this public source, build it, and
get exactly the APK that people install.

This folder has what that takes, and it has been done: versionCode 7 was built on two machines
that share almost nothing and gave the same APK entry by entry (`HUELLAS.md`). Both machines are
still the author's, which is the main thing **not finished**: see "What is still missing".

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
    ./construir.sh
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
3. Align it and sign the aligned copy with the release key:

       zipalign -p -f 4 salida/app-release-unsigned.apk alineado.apk
       apksigner sign --ks ~/sadaka-release.jks --out app-release.apk alineado.apk

   Type the password at the prompt; never on the command line, where it stays in the shell history.

   **`zipalign` and `apksigner` come from outside the container, on purpose.** Everything else in
   this folder exists so the build touches nothing of the machine it runs on — but the release key
   must never enter the container, so the one step that uses it is the one step that runs outside.
   They are not usually on the PATH: they live in the Android SDK's build-tools, which for an
   Android Studio install is `~/Android/Sdk/build-tools/<version>/`, and they are run by their full
   path (`find ~ -name apksigner -type f` finds them). Use the same build-tools version the
   container pins — today 36.0.0 — so that the tool that signs the APK is the one that built it.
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
| JDK 21 | image digest `sha256:d8f38a1b…` | `Dockerfile` |
| Gradle 9.6.0 | SHA-256 `bbaeb2fe…` (Gradle publishes it at gradle.org/release-checksums) | `Dockerfile` |
| Android command-line tools | SHA-256 `c71a5ad0…` (measured 5-dic-2026) | `Dockerfile` |
| Android plugin 9.5.3 and the libraries | exact versions | `gradle/libs.versions.toml` |
| Every library artifact that is downloaded | SHA-256 of each file (319 components, 544 artifacts) | `gradle/verification-metadata.xml` |
| Android platform 37.0 and build-tools 36.0.0 | installed by exact version inside the image | `Dockerfile` |

**The container decides the toolchain, and the project cannot override it.** This is not a detail:
until 5-dic-2026 the build quietly downloaded its own JDK. Android Studio had left a
`gradle/gradle-daemon-jvm.properties` in the project asking for Java 25, with foojay URLs to fetch
it, so Gradle pulled `OpenJDK25U-jdk_x64_linux_hotspot_25-any-vendor-25.0.3_9.tar.gz` mid-build and
compiled with that — not with the JDK in the image, whose digest this README claimed pinned the
compiler. "Any vendor", resolved on the day of the build, is the opposite of pinned. Three things
were changed: that file is not published, the Gradle wrapper is not published either (it downloads
a Gradle of its own the same way), and `construir.sh` deletes both from its copy in case a project
passed on the command line still carries them. The build log now prints the JDK and the Gradle it
is using, so nobody has to take this paragraph's word for it.

**The libraries are pinned by content, not only by version.** `gradle/verification-metadata.xml`
holds the SHA-256 of every file Gradle downloads, and Gradle refuses to build if one of them does
not match — checked by altering one checksum, which fails the build with "Dependency verification
failed for configuration ':app:releaseRuntimeClasspath'". What this does *not* prove is that those
artifacts are what Google and Maven Central published: the checksums were taken from what those
servers served on 5-dic-2026, on this machine. It is trust-on-first-use. What it gives is that
every build from now on, here or anywhere, uses exactly those bytes — so a republished artifact,
or a mirror serving something else, stops the build instead of silently changing the APK. To add a
library on purpose: `gradle --write-verification-metadata sha256 :app:assembleRelease`, then read
the diff before committing it.

Google serves the command-line tools under a name that says "latest", so the name pins nothing
and the checksum does all the work. If Google replaces that file, the build **stops** with a
checksum error rather than quietly using another toolchain. To move it on purpose: download it,
check it by hand, change the two lines in a commit of their own, and note it in `HUELLAS.md` —
the fingerprint of the APK will change.

To move the base image: `docker pull eclipse-temurin:21-jdk-jammy` and then
`docker inspect --format='{{index .RepoDigests 0}}' eclipse-temurin:21-jdk-jammy`.

## What this source already does to help

- **The whole project is published**, in standard layout, with one copy of each source. Before
  5-dic-2026 the repository held the seven source files and four templates, and a builder had to
  assemble a Studio project around them — which means the `settings.gradle.kts`, the
  `gradle.properties`, the library catalogue and every resource that went into the released APK
  were not published at all, and nobody outside could have reproduced anything.
- `dependenciesInfo` off: AGP otherwise puts a blob in the APK that depends on the machine (and
  tells Google what libraries the app uses).
- `vcsInfo` off: otherwise the commit the build came from is stamped into the APK, so two
  checkouts of the same code give different APKs.
- R8 off: there is no optimizer whose version could change the bytecode.
- No code of our own is generated at build time, and no timestamp of ours goes in (AGP already
  writes a fixed date, 1981-01-01, in every zip entry).

## What is still missing

- **The second machine is the author's too.** versionCode 7 was reproduced on 5-dic-2026 on a
  different laptop, a different distribution, podman instead of Docker, SELinux enforcing, a
  different user and a different path, with the code cloned from the public repository: same
  fingerprint, entry by entry (`HUELLAS.md`). That rules out anything local to one machine. It
  does not rule out the supply chain both of them pulled from, because both sat on the same
  network and fetched the same artifacts. The check that is still owed is somebody *else*, on
  their own network, getting the same fingerprint.
- **A comment costs a release.** Measured on 6-dic-2026: adding twenty-five lines of comment to
  the middle of `MainActivity.kt` changed the fingerprint of the APK (`548c4e8f…` → `3de5e692…`,
  the same 859 entries, different content). Kotlin keeps line-number tables in the dex, so
  shifting the lines below a comment changes the compiled output. Nothing is wrong with that —
  it is the build being faithful — but it has a consequence worth knowing before you set out to
  "improve the documentation": the published source would stop building the published
  fingerprint, and `HUELLAS.md` would become false. Either the versionCode goes up with the
  comment, which also raises `APP_MIN_VERSION` and throws away records made by the previous
  build, or the comment waits and travels with the next real change. Documentation that costs
  nothing goes in these README files, which are not in the APK — which is why the numbers behind
  the ten-second window are in `../README.md` and not beside the constant.
- The build still downloads the libraries while it runs. Their content is pinned (see above), so
  nothing can change underneath, but an image that already carried them would let the build run
  with `--offline` and touch the network not at all — and would survive those servers going away.
- The build also looks for `platform-tools`, which the image does not carry and which `sdkmanager`
  can only install as "whatever is newest" — so it is left out on purpose rather than pinned
  badly. The build goes on without it (it is only needed for `adb`) and says so in the log.
- The checksums of the libraries, of the command-line tools and of the base image were all measured
  on the author's machine. They stop anything from changing from now on; they do not prove that
  what was measured was what the publishers published. Signature verification (PGP) and a second
  machine measuring the same files are what would.
- Longer term, the release key should not live on a laptop (HSM, or Play App Signing).
