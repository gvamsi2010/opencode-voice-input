#!/bin/zsh
# Builds the on-device speech helper. Needs macOS 26+ and the Xcode Command Line Tools.
set -euo pipefail
cd "${0:A:h}"
swiftc -O -o voice-stream.tmp main.swift \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist
codesign --force --sign - --identifier dev.opencode-voice-input.voice-stream voice-stream.tmp
mv voice-stream.tmp voice-stream
