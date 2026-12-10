# Program Ekle Kaldır

Windows için program ekleme / kaldırma aracı.

- **Yüklü Programlar:** Kurulu programları simge, yayıncı, sürüm, tarih ve boyutla listeler; arama, sıralama, kurulum klasörünü açma ve kaldırma.
- **Mağaza Uygulamaları:** Microsoft Store uygulamalarını listeler ve kaldırır.
- **Program Ekle:** Bir `.exe` / `.msi` kurulum dosyasını çalıştırır ya da `winget` ile internetten arayıp kurar.

## Kurulum

[Releases](https://github.com/serkandemir-sketch/program-ekle-kaldir/releases/latest) sayfasından `Program-Ekle-Kaldir-Kurulum-x.y.z.exe` dosyasını indirip çalıştırın. Masaüstüne kısayol eklenir. Yeni sürümler uygulama açılınca otomatik indirilir.

## Geliştirme

```
npm install
npm start        # geliştirme modunda çalıştır
npm run dist     # dist/ altına kurulum exe'si üret
```

Yeni sürüm: `package.json` içindeki `version` değerini artırın, ardından `git tag vX.Y.Z && git push --tags`. GitHub Actions derleyip Release'e yükler.
