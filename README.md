# IMRAN MAPS

Aplikasi navigasi GPS pintar (**Bahasa Melayu** & **English**) dengan panduan suara tepat, kompas masa nyata, Street View 360°, serta sokongan binaan automatik **ZIP**, **APK**, dan **APK ZIP** melalui **GitHub Actions**.

## Muat Turun ZIP, APK & APK ZIP (Ekstrak) di GitHub

1. Tolak (push) projek ini ke repositori GitHub anda.
2. Pergi ke tab **Actions** pada GitHub → pilih workflow **Build ZIP & Android APK**.
   - Binaan akan berjalan secara automatik setiap kali ada `push` ke branch `main`/`master`, atau tekan **Run workflow** secara manual.
3. Selepas selesai, muat turun ketiga-tiga fail di bahagian **Artifacts**:
   - `imran-maps-web-zip` — fail `imran-maps-web.zip` (ekstrak untuk hos web / PWA).
   - `imran-maps-apk` — fail `imran-maps-debug.apk` (pasang terus pada telefon Android / Android Box).
   - `imran-maps-apk-zip-extract` — fail `imran-maps-apk-extracted.zip` (ekstrak dahulu untuk mendapatkan `imran-maps-debug.apk`).

Jika anda ingin menerbitkan terus di bahagian **Releases**, cipta tag versi bermula dengan `v` (contoh: `v1.0.0`) dan push ke GitHub.

## GitHub Secrets (Pilihan)

Di GitHub **Settings → Secrets and variables → Actions**, anda boleh menambah:
- `VITE_GOOGLE_MAPS_API_KEY` — kunci Google Maps untuk peta Google & Google Street View dalam binaan web/APK.
- `SERVER_URL` — URL HTTPS pelayan backend anda (untuk ciri `/api/*` seperti laluan OSRM/Valhalla, trafik & suara AI di dalam APK).
