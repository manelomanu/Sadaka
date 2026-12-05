#!/bin/sh
# Builds the UNSIGNED release APK inside the container, always the same way.
#
#   ./construir.sh [<project>] [<output folder>]
#
# With no arguments it builds the project published in this repository (tools/android-probe),
# which is the one the fingerprints in HUELLAS.md refer to. A path can be given to build another
# copy of it.
#
# NOTHING of the host's disk is mounted into the container: the project goes IN through standard
# input and the APK comes OUT through standard output, both as tar. That is not a flourish — a
# bind mount is the part of a container recipe that behaves differently on every system, and this
# recipe has to run on anybody's machine to be worth anything:
#   - Fedora and friends run SELinux in enforcing mode, where a plain bind mount is denied unless
#     it is labelled, and labelling it RELABELS the files on the host;
#   - rootless podman maps users, so files written through a mount come out owned by somebody else;
#   - and a mount is a door: with none, nothing of yours can be touched by the build, by accident
#     or otherwise.
# It also means `keystore.properties` never enters the container at all (it is excluded below,
# and deleted again inside, belt and braces).
#
# Works the same with docker or podman; override with CONTENEDOR=... if you have both.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
PROJECT=${1:-$(dirname "$HERE")}
OUT=${2:-$(pwd)/salida}
IMAGE=sadaka-build

RT=${CONTENEDOR:-}
if [ -z "$RT" ]; then
  if command -v docker >/dev/null 2>&1; then RT=docker
  elif command -v podman >/dev/null 2>&1; then RT=podman
  else echo "no hay ni docker ni podman: instala uno de los dos" >&2; exit 1; fi
fi
command -v "$RT" >/dev/null 2>&1 || { echo "no se encuentra $RT" >&2; exit 1; }
echo "contenedores: $RT" >&2

"$RT" build -t "$IMAGE" "$HERE" >&2
mkdir -p "$OUT"
# Todo lo que el build dice va por la salida de errores: la salida estándar lleva solo el tar con
# el APK, y una línea de más ahí lo corrompe.
tar -C "$PROJECT" -cf - \
  --exclude=./keystore.properties --exclude=./local.properties \
  --exclude=./build --exclude=./app/build --exclude=./.gradle --exclude=./.idea --exclude=./.git \
  . | "$RT" run --rm -i "$IMAGE" sh -eu -c '
    mkdir -p /src/p
    tar -C /src/p -xf -
    cd /src/p
    # Nothing of the builder gets in: no key, no local paths, no leftovers. And nothing that
    # could fetch a toolchain from the network: the wrapper (which downloads a Gradle of its
    # own) and the daemon-JVM criteria (which download a JDK) are removed, so the build uses
    # the Gradle and the JDK of this image and no others.
    rm -rf build app/build .gradle local.properties keystore.properties \
           gradlew gradlew.bat gradle/wrapper gradle/gradle-daemon-jvm.properties
    echo "--- toolchain of this build" >&2
    java -version 2>&1 | head -2 >&2
    gradle --version | grep -E "^(Gradle|Launcher JVM|Daemon JVM)" >&2
    echo "---" >&2
    gradle --no-daemon clean :app:assembleRelease >&2
    tar -C app/build/outputs/apk/release -cf - app-release-unsigned.apk
  ' | tar -C "$OUT" -xf -

echo
echo "Built: $OUT/app-release-unsigned.apk"
echo "Fingerprint of its content:"
node "$HERE/comparar-apk.mjs" --huella "$OUT/app-release-unsigned.apk"
