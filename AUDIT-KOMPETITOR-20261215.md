# Long Tail audit — 15 Dec 2026 (standar 1–12 + G9)

Deadline 16 Dec 2026 06:59 WIB. Submitted 12 Dec, winners 22 Dec.
Deploy v2 disetujui Andrean 15 Dec 2026 — ke demo live yang sama
(https://solana-dd-agent-five.vercel.app), link submission tidak berubah.

## Kriteria juri resmi (listing Superteam)
Usefulness · CoinGecko data at work · Execution (judge runs from README) ·
Solana integration · Design/demo 3 menit. Lens: acts reliably on its own,
answers grounded in data.

## Audit lawan benchmark
- Ide kita = ide #1 listing (DD agent) + #2 (why did it move) digabung —
  kuat tapi persis prompt, jadi pembeda harus bukti, bukan fitur.
- Kelemahan lama: layar pertama generik tanpa angka, watchlist+wallet
  mendominasi sebelum verdict (kepadatan, aturan 12), klaim autonomy
  terjadwal belum terbukti saat video dibuat.
- Bukti baru: GitHub Actions run history event `schedule` hijau
  12–14 Dec (terbaru 14 Dec 15:41 UTC, run 49324883794) — scheduled
  autonomy sekarang terbukti, tapi cron hourly di-throttle GitHub
  (run jarang), klaim disesuaikan jujur di README.
- File watch-alerts live basi (12 Dec) karena commit bot belum ditarik;
  sudah fast-forward ke c71f517 (14 Dec).

## Perbaikan lokal
- Hero hook + proof strip: 8 sections · 0–100 score weights published ·
  538 fixture checks · 0 signatures wallet read-only.
- Proof flow 1–4 + panduan judge 60 detik (JUP listed vs bob unlisted).
- Watchlist + Wallet turun ke bawah memo: verdict dulu.
- README: blok proof 60 detik + klaim scheduled jujur.
- Build hijau, test:phase11 106/106.

## Gap jujur
- Video demo lama masih narasi scheduled watchlist (sekarang terbukti,
  tapi video tidak menunjukkan proof strip baru).
- Belum audit buta G9 lawan entri kompetitor asli (submission lain
  tidak publik sebelum deadline).
- Screenshot README belum retake dengan hero baru.
