#!/bin/sh
# Builds the UNSIGNED release APK inside the container, always the same way.
#
#   ./construir.sh [<project>] [<output folder>]
#
# With no arguments it builds the project published in this repository (tools/android-probe),
# which is the one the fingerprints in HUELLAS.md refer to. A path can be given to build another
# copy of it; the project is mounted read-only and the build happens in a copy, so nothing of
# yours is touched and nothing of yours (a keystore.properties, a local.properties, a build/ of
# your own) can get into the result.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
PROJECT=${1:-$(dirname "$HERE")}
OUT=${2:-$(pwd)/salida}
IMAGE=sadaka-build

docker build -t "$IMAGE" "$HERE"
mkdir -p "$OUT"
docker run --rm \
  -v "$(cd "$PROJECT" && pwd)":/project:ro \
  -v "$OUT":/out \
  "$IMAGE" sh -eu -c '
    cp -r /project /src/p
    cd /src/p
    # Nothing of the builder gets in: no key, no local paths, no leftovers. And nothing that
    # could fetch a toolchain from the network: the wrapper (which downloads a Gradle of its
    # own) and the daemon-JVM criteria (which download a JDK) are removed, so the build uses
    # the Gradle and the JDK of this image and no others.
    rm -rf build app/build .gradle local.properties keystore.properties \
           gradlew gradlew.bat gradle/wrapper gradle/gradle-daemon-jvm.properties
    echo "--- toolchain of this build"
    java -version 2>&1 | head -2
    gradle --version | grep -E "^(Gradle|Launcher JVM|Daemon JVM)"
    echo "---"
    gradle --no-daemon clean :app:assembleRelease
    cp app/build/outputs/apk/release/app-release-unsigned.apk /out/
  '
echo
echo "Built: $OUT/app-release-unsigned.apk"
echo "Fingerprint of its content:"
node "$HERE/comparar-apk.mjs" --huella "$OUT/app-release-unsigned.apk"
