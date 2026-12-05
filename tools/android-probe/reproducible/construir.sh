#!/bin/sh
# Builds the UNSIGNED release APK inside the container, always the same way.
#
#   ./construir.sh <path to the Android Studio project>  [<output folder>]
#
# The project is mounted read-only and the build happens in a copy, so nothing of yours is
# touched and nothing of yours (a keystore.properties, a local.properties, a build/ of your own)
# can get into the result.
set -eu
PROJECT=${1:?usage: ./construir.sh <project> [output]}
OUT=${2:-$(pwd)/salida}
IMAGE=sadaka-build
HERE=$(cd "$(dirname "$0")" && pwd)

docker build -t "$IMAGE" "$HERE"
mkdir -p "$OUT"
docker run --rm \
  -v "$(cd "$PROJECT" && pwd)":/project:ro \
  -v "$OUT":/out \
  "$IMAGE" sh -eu -c '
    cp -r /project /src/p
    cd /src/p
    # Nothing of the builder gets in: no key, no local paths, no leftovers.
    rm -rf build app/build .gradle local.properties keystore.properties
    ./gradlew --no-daemon --offline=false clean :app:assembleRelease
    cp app/build/outputs/apk/release/app-release-unsigned.apk /out/
  '
echo
echo "Built: $OUT/app-release-unsigned.apk"
echo "Fingerprint of its content:"
node "$HERE/comparar-apk.mjs" --huella "$OUT/app-release-unsigned.apk"
