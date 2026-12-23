# Ortak İzle

Uzaktaki arkadaşlarınla aynı anda film ve yayın izleme uygulaması. Windows, Mac ve Android'de çalışır. Odayı açan kişinin cihazı yayını yapar; diğerleri uygulamayla ya da yalnızca tarayıcıyla katılır. Hesap açmak gerekmez.

![Oda ekranı](docs/oda.png)

**İndir:** https://ortakizle-indir.yasinemreturhan.com (Windows, Mac, Android)

## Özellikler
- Kendi film dosyaların, YouTube, Twitch, Vimeo ve Kick (Kick deneysel)
- Oynatma, duraklatma ve sarma herkeste eşit
- Görüntülü ve sesli sohbet, yazışma, tepkiler, altyazı
- Tarayıcının açamadığı görüntü ve ses türlerini kendiliğinden dönüştürme
- Farklı ağlar için otomatik davet linki (Cloudflare Tunnel), aynı ağda doğrudan bağlantı

## Kullanım
1. Uygulamayı aç, adını yaz, **Oda aç**'a bas.
2. Bilgisayarda filmleri `Videolar/Ortak İzle` klasörüne at. Telefonda filmi seç. Yayın için linki yapıştır.
3. **Davet et** ile linki paylaş. Aynı ağdaki odalar ana ekranda kendiliğinden görünür.

Paketler ücretli sertifikayla imzalanmadığı için Windows ve Mac ilk açılışta uyarı gösterir.

## Bilinen sınırlar
- Geçici Cloudflare linkleri garantisizdir; kısa sürede çok link açılırsa Cloudflare bir süre bekletir.
- Bazı ağlarda kamera doğrudan bağlanamaz, röle (TURN) sunucusu gerekir.
- Netflix ve Disney+ gibi korumalı servisler desteklenmez.
- Android sürümü şimdilik yalnızca emülatörde denendi.

## Ayarlar
- **Kamera rölesi**: `sunucu:port|gizli-anahtar` (coturn, `use-auth-secret`).
- **Sabit adres**: kendi alan adını 3080 portuna yönlendirdiysen yaz; boşsa geçici link açılır.

## Güvenlik
Davet linkinde her oda için rastgele bir anahtar bulunur. Linki alan herkes odaya girebilir, bu yüzden yalnızca davet ettiğin kişilerle paylaş. "Aynı ağdaki cihazlar odamı görsün ve linksiz girsin" ayarı açıkken aynı ağdaki uygulamalar odaya linksiz girebilir; ortak ağlarda kapat.

## Geliştirme
Node.js 22 veya üstü gerekir.
```
npm ci
npm run binaries        # ffmpeg, ffprobe, cloudflared
npm start
npm test
npm run dist:win        # Mac'te: npm run dist:mac
```

| Klasör | İçerik |
|---|---|
| `core/` | Sunucu: odalar, film dönüştürme, tünel, ağ keşfi |
| `desktop/` | Electron uygulaması |
| `home/`, `web/` | Ana ekran ve oda arayüzü (masaüstü ve Android ortak) |
| `android/` | Kotlin uygulaması |
| `tools/` | Uçtan uca denemeler |
| `site/` | İndirme sayfası ve yayınlama betiği |

### Android
JDK, Android SDK ve NDK gerekir. `android/app/src/main/jniLibs/<abi>/` içine şunları koy:
- `libffmpeg.so`, `libffprobe.so`: `scripts/build-android-ffmpeg.sh` ya da "Android ffmpeg" iş akışının çıktısı
- `libcloudflared.so`: cloudflared kaynağından
```
GOFLAGS=-mod=readonly CGO_ENABLED=1 GOOS=android GOARCH=arm64 CC=<ndk>/aarch64-linux-android26-clang \
  go build -ldflags "-s -w" -o libcloudflared.so ./cmd/cloudflared
cd android && ./gradlew :app:assembleDebug
```
32 bit ARM için `GOARCH=arm GOARM=7` ve `armv7a-linux-androideabi26-clang` kullan.

### Penceresiz sunucu
`config.ornek.json` dosyasını `config.json` olarak kopyala, uzun bir `roomPassword` yaz, `node server.js` çalıştır.

## Lisans
Kod [MIT](LICENSE) lisanslıdır. Paketlere giren diğer yazılımlar: [THIRD_PARTY.md](THIRD_PARTY.md).
