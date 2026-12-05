# Builds the Sadaka app always the same way, so that anyone can check that a signed APK holds
# exactly the published code. See README.md in this folder.
#
# PINNED on 5 December 2026. Every piece of the toolchain is named by its exact content, not by a
# moving tag: that is what makes two people on different days build the same thing. To move any of
# them, download it, check it by hand and change the lines below in a commit of their own (and note
# it in HUELLAS.md, because the fingerprint of the APK will change).
#
# The container is the ONLY thing that decides which JDK and which Gradle compile the app. The
# published project carries no Gradle wrapper and no daemon-JVM criteria, because both of those are
# ways for the build to fetch a toolchain from the network at build time. (It did: before this was
# fixed, Gradle downloaded an "any vendor" JDK 25 from foojay in the middle of the build.)

# JDK 21, by digest. AGP 9 needs 17 or newer.
#
# The registry is written out on purpose. Docker assumes docker.io when it is missing; podman does
# not, and on Fedora it stops to ask the person building which of three registries they meant,
# which is a question a build recipe should never ask. The digest is what pins the image — any
# registry serving that digest serves the same bytes — but the recipe should not depend on who is
# running it or on how their machine is configured.
FROM docker.io/library/eclipse-temurin:21-jdk-jammy@sha256:d8f38a1b0dd10ea48bfdd161614157d29ef6154ca86371446dcd54cadcda8faf

# Gradle, by checksum. This is the same version and the same SHA-256 that the project's wrapper
# used to pin (gradle-9.6.0-bin.zip); Gradle publishes it at
# https://gradle.org/release-checksums/ and anyone can check this line against it.
ARG GRADLE_VERSION=9.6.0
ARG GRADLE_SHA256=bbaeb2fef8710818cf0e261201dab964c572f92b942812df0c3620d62a529a01

# The command-line tools of the Android SDK. Google serves them under a name that says "latest",
# so the NAME pins nothing: the checksum does. Downloaded and measured on 5 December 2026
# (164.1 MB). If Google replaces the file, this build stops with a checksum error instead of
# quietly using another toolchain — which is the point.
ARG CMDLINE_TOOLS_ZIP=commandlinetools-linux_latest.zip
ARG CMDLINE_TOOLS_SHA256=c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3
# The SDK pieces the build needs, by exact version. They are installed HERE, not left to Gradle:
# that pins them (Gradle would take whatever is newest) and it is also what avoids the licence
# prompt, since a package already installed is not installed again.
ARG ANDROID_PLATFORM="platforms;android-37.0"
ARG ANDROID_BUILD_TOOLS="build-tools;36.0.0"

ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    GRADLE_USER_HOME=/home/build/.gradle \
    PATH=/opt/gradle/bin:$PATH \
    LANG=C.UTF-8 \
    TZ=UTC \
    SOURCE_DATE_EPOCH=0

RUN apt-get update && apt-get install -y --no-install-recommends unzip ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# A fixed user and a fixed path: build paths can end up inside compiled output, so everyone must
# build as the same user, in the same directory. The user is created HERE, before anything is
# installed, because GRADLE_USER_HOME is inside its home: if root touched that directory first,
# Gradle would not be able to unpack its native library there and the build would not even start.
RUN useradd -m -u 1000 build && mkdir -p /src && chown build:build /src

RUN set -eu; \
    curl -fsSL -o /tmp/gradle.zip "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip"; \
    echo "${GRADLE_SHA256}  /tmp/gradle.zip" | sha256sum -c -; \
    unzip -q /tmp/gradle.zip -d /opt; \
    mv "/opt/gradle-${GRADLE_VERSION}" /opt/gradle; \
    rm /tmp/gradle.zip; \
    GRADLE_USER_HOME=/tmp/gradle-smoke-test gradle --version; \
    rm -rf /tmp/gradle-smoke-test

RUN set -eu; \
    mkdir -p "$ANDROID_HOME/cmdline-tools"; \
    curl -fsSL -o /tmp/tools.zip "https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}"; \
    echo "${CMDLINE_TOOLS_SHA256}  /tmp/tools.zip" | sha256sum -c -; \
    unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools"; \
    mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"; \
    rm /tmp/tools.zip

# Install them with the old tool (which still answers the licence prompt) and, if that is gone,
# with the new Android CLI. Then check they are really there: a half-installed SDK would only
# show up much later, in the middle of the build.
RUN set -eu; \
    BIN="$ANDROID_HOME/cmdline-tools/latest/bin"; \
    (yes | "$BIN/sdkmanager" "$ANDROID_PLATFORM" "$ANDROID_BUILD_TOOLS") \
      || "$BIN/android" sdk install "$ANDROID_PLATFORM" "$ANDROID_BUILD_TOOLS"; \
    ls "$ANDROID_HOME/platforms" "$ANDROID_HOME/build-tools"; \
    test -n "$(ls -A "$ANDROID_HOME/platforms")"; \
    test -n "$(ls -A "$ANDROID_HOME/build-tools")"

# Nothing root did along the way may be left owning anything the build writes to.
RUN chown -R build:build /home/build
USER build
WORKDIR /src
