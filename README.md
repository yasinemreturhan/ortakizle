# Ortak İzle

Uzaktaki kişilerle aynı anda film, YouTube, Twitch, Vimeo ve Kick izleme uygulaması. Windows, Mac ve Android'de çalışır. Odayı açan kişinin uygulaması yayını yapar; katılan kişi uygulamayla ya da yalnızca tarayıcıyla girebilir.

## Kullanım
1. Uygulamayı aç, adını yaz, **Oda aç**'a bas.
2. Bilgisayarda filmleri `Videolar/Ortak İzle` klasörüne at. Telefonda filmi seç.
3. **Davet et** ile linki paylaş. Karşı taraf aynı ağdaysa bağlantı kendiliğinden ev ağına geçer.

Tarayıcının açamadığı görüntü ve ses türleri ffmpeg ile dönüştürülür.

## Ayarlar
- **Röle (TURN)**: kamera farklı ağlarda bağlanamıyorsa `sunucu:port|gizli-anahtar` yazılır (coturn `use-auth-secret`).
- **Sabit adres**: kendi alan adını uygulamanın portuna yönlendirdiysen yazılır; boşsa geçici Cloudflare linki açılır.

## Geliştirme
```
npm ci
node scripts/fetch-binaries.js     # ffmpeg, ffprobe, cloudflared
npm start
node --test test/core.test.js
node tools/e2e.js --quick
npx electron-builder --win --publish never
node tools/smoke.js dist/win-unpacked/OrtakIzle.exe
```
Mac paketi GitHub Actions'ta derlenir (`.github/workflows/mac.yml`).

### Android
`android/app/src/main/jniLibs/<abi>/` içine `libffmpeg.so` ve `libffprobe.so` (`android-ffmpeg.yml` çıktısı) ile `libcloudflared.so` konur:
```
GOFLAGS=-mod=readonly CGO_ENABLED=1 GOOS=android GOARCH=arm64 CC=<ndk>/aarch64-linux-android26-clang \
  go build -ldflags "-s -w" -o libcloudflared.so ./cmd/cloudflared
cd android && ./gradlew :app:assembleRelease
```
Diğer ABI'ler: `GOARCH=arm GOARM=7` + `armv7a-linux-androideabi26-clang`, `GOARCH=amd64` + `x86_64-linux-android26-clang`.

### Penceresiz sunucu
`config.ornek.json` dosyasını `config.json` olarak kopyala, doldur, `node server.js`.

## Lisans notu
ffmpeg GPL ile, cloudflared Apache 2.0 ile lisanslıdır. Uygulamayı dağıtırken ffmpeg'in kaynak bağlantısını da ver: https://ffmpeg.org
