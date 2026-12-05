# Builds the Sadaka app always the same way, so that anyone can check that a signed APK holds
# exactly the published code. See README.md in this folder.
#
# PINNED on 5 December 2026. Both the base image and the SDK tools are named by their exact
# content, not by a moving tag: that is what makes two people on different days build the same
# thing. To move either of them, download it, check it by hand and change the lines below in a
# commit of their own (and note it in HUELLAS.md, because the fingerprint of the APK will change).

# JDK 21, the version Android Studio itself ships (JBR 21), by digest.
FROM eclipse-temurin:21-jdk-jammy@sha256:d8f38a1b0dd10ea48bfdd161614157d29ef6154ca86371446dcd54cadcda8faf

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
    LANG=C.UTF-8 \
    TZ=UTC \
    SOURCE_DATE_EPOCH=0

RUN apt-get update && apt-get install -y --no-install-recommends unzip ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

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

# A fixed user and a fixed path: build paths can end up inside compiled output, so everyone
# must build as the same user, in the same directory.
RUN useradd -m -u 1000 build && mkdir -p /src && chown build:build /src
USER build
WORKDIR /src
