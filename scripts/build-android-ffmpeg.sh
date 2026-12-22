#!/usr/bin/env bash
# Linux üzerinde ffmpeg ve ffprobe'u Android için derler. Kullanım: build-android-ffmpeg.sh <abi> <çıktı klasörü>
set -euo pipefail
ABI=$1; OUT=$(realpath -m "$2"); VERSION=8.0.1
TC=$ANDROID_NDK_LATEST_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
case $ABI in
  arm64-v8a) ARCH=aarch64; T=aarch64-linux-android26; X=() ;;
  armeabi-v7a) ARCH=arm; T=armv7a-linux-androideabi26; X=(--cpu=armv7-a --enable-neon) ;;
  x86_64) ARCH=x86_64; T=x86_64-linux-android26; X=(--disable-x86asm) ;;
esac
W=$(mktemp -d); cd "$W"
curl -fsSL "https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz" | tar xJ --strip-components=1
./configure --target-os=android --arch=$ARCH --enable-cross-compile --cc="$TC/$T-clang" --cxx="$TC/$T-clang++" \
  --ar="$TC/llvm-ar" --nm="$TC/llvm-nm" --ranlib="$TC/llvm-ranlib" --strip="$TC/llvm-strip" "${X[@]}" \
  --disable-autodetect --disable-doc --disable-debug --disable-ffplay --disable-avdevice --disable-indevs --disable-outdevs \
  --disable-encoders --enable-encoder=aac,webvtt --disable-muxers --enable-muxer=mp4,webvtt \
  --disable-filters --enable-filter=aresample,aformat,anull,null,format,scale,atrim,trim \
  --disable-hwaccels --enable-pic --enable-small --extra-ldflags="-Wl,-z,max-page-size=16384"
make -j"$(nproc)" ffmpeg ffprobe
mkdir -p "$OUT/$ABI"
cp ffmpeg "$OUT/$ABI/libffmpeg.so"; cp ffprobe "$OUT/$ABI/libffprobe.so"
"$TC/llvm-strip" "$OUT/$ABI"/*.so; ls -la "$OUT/$ABI"
