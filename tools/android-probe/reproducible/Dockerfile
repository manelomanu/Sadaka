# Builds the Sadaka app always the same way, so that anyone can check that a signed APK holds
# exactly the published code. See README.md in this folder.
#
# PIN BEFORE TRUSTING IT. The two lines marked PIN decide what goes into the build. Until they
# name an exact digest and an exact checksum, two people running this on different days can get
# different toolchains, and then a difference between their APKs proves nothing. The first real
# release fills them in (the procedure is in README.md).

# PIN: replace with  eclipse-temurin:21-jdk-jammy@sha256:<digest>  once you have run it once.
FROM eclipse-temurin:21-jdk-jammy

# PIN: the command-line tools of the Android SDK. Their build number changes with every release
# and "latest" is not a version, so both the file name and its SHA-256 must be written down here
# by whoever prepares the first release (README.md says how). They are left EMPTY on purpose: a
# checksum nobody checked is worse than none, because it looks like a guarantee and is not one.
ARG CMDLINE_TOOLS_ZIP=
ARG CMDLINE_TOOLS_SHA256=

ENV ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    GRADLE_USER_HOME=/home/build/.gradle \
    LANG=C.UTF-8 \
    TZ=UTC \
    SOURCE_DATE_EPOCH=0

RUN apt-get update && apt-get install -y --no-install-recommends unzip ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    if [ -z "${CMDLINE_TOOLS_ZIP}" ] || [ -z "${CMDLINE_TOOLS_SHA256}" ]; then \
      echo "This image is not pinned yet: fill CMDLINE_TOOLS_ZIP and CMDLINE_TOOLS_SHA256"; \
      echo "(reproducible/README.md, 'Pinning the toolchain'). Until then a build here proves nothing."; \
      exit 1; \
    fi; \
    mkdir -p "$ANDROID_HOME/cmdline-tools"; \
    curl -fsSL -o /tmp/tools.zip "https://dl.google.com/android/repository/${CMDLINE_TOOLS_ZIP}"; \
    echo "${CMDLINE_TOOLS_SHA256}  /tmp/tools.zip" | sha256sum -c -; \
    unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools"; \
    mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"; \
    rm /tmp/tools.zip; \
    yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses > /dev/null

# A fixed user and a fixed path: build paths can end up inside compiled output.
RUN useradd -m -u 1000 build
USER build
WORKDIR /src
