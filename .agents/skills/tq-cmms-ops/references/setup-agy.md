# Setup awal Antigravity CLI di VPS

Dikerjakan sekali oleh pemilik, atau oleh agy dengan persetujuan pemilik di setiap langkah `sudo`. Prasyaratnya: checkout `/opt/tq-cmms` berada pada SHA yang sudah memuat `.agents/skills/tq-cmms-ops/` dan sudah ada di `origin/main`. Penggantian SHA mengikuti [update-release.md](update-release.md). Bila hanya skill yang berubah, tidak perlu build.

## 1. Agy dan workspace

- Agy dipasang dan login di **akun deployment** (pemilik `/opt/tq-cmms`), bukan root. Catat `command -v agy`.
- Agy selalu dijalankan dari `/opt/tq-cmms`. Skill workspace dibaca dari `.agents/skills/`, dan `AGENTS.md` di root mengarahkan ke skill ini.
- Cek dengan `/skills`: `tq-cmms-ops` harus tampil. Setelah `git checkout` SHA baru, jalankan `/skills reload`.

## 2. Izin

1. Backup settings lama bila ada: `cp ~/.gemini/antigravity-cli/settings.json{,.bak-$(date +%F)}`.
2. Gabungkan isi `assets/agy-settings.example.json` ke `~/.gemini/antigravity-cli/settings.json` di bawah `permissions`. Kunci lain yang sudah ada tetap dipertahankan.
3. Urutan prioritas Antigravity adalah Deny > Ask > Allow. Karena `command(sudo)` dan `command(regex:.*docker .*)` ada di `ask`, setiap perintah Docker/sudo tetap meminta persetujuan dalam sesi interaktif. Inilah yang dimaksud: operasi yang mengubah state selalu terlihat oleh pemilik.
4. Verifikasi deny tanpa efek samping: minta agy menjalankan `echo git stash`. Perintah itu harus ditolak. Bila lolos, sintaks regex atau pencocokan berbeda di versi agy terpasang. Sesuaikan aturannya dan uji lagi.
5. `--dangerously-skip-permissions` tidak dipakai di VPS ini.

Daftar deny hanyalah jaring pengaman mekanis. Batas lengkapnya tetap di SKILL.md.

## 3. Timer health read-only

```bash
cd /opt/tq-cmms
DEPLOY_USER=$(stat -c %U /opt/tq-cmms); AGY_PATH=$(sudo -u "$DEPLOY_USER" -i command -v agy)
S=.agents/skills/tq-cmms-ops/assets/systemd
sudo install -m 0644 "$S/tq-cmms-health-record.service" "$S/tq-cmms-health-record.timer" /etc/systemd/system/
sed -e "s|^User=DEPLOY_USER|User=$DEPLOY_USER|" -e "s|^Environment=TQ_AGY=.*|Environment=TQ_AGY=$AGY_PATH|" \
  "$S/tq-cmms-health-report.service" | sudo tee /etc/systemd/system/tq-cmms-health-report.service >/dev/null
sudo systemd-analyze verify /etc/systemd/system/tq-cmms-health-*.service /etc/systemd/system/tq-cmms-health-record.timer
sudo systemctl daemon-reload
sudo systemctl start tq-cmms-health-record.service      # uji sekali
sudo systemctl status --no-pager tq-cmms-health-record.service tq-cmms-health-report.service
sudo python3 -m json.tool /var/lib/tq-cmms/health/latest.json >/dev/null && echo JSON_OK
tail -n 20 .deploy/ops-log/health-$(date -u +%Y-%m).md
sudo systemctl enable --now tq-cmms-health-record.timer
systemctl list-timers --no-pager | grep tq-cmms
```

Setup selesai bila keempat hal berikut terpenuhi:

- `JSON_OK` muncul.
- Entri health ada di ops-log.
- Timer terdaftar.
- Website lain tidak terdampak (unit hanya membaca).

Bila agy gagal di unit report, misalnya karena login atau PATH, script menulis daftar mentah. Periksa `.deploy/ops-log/health-report.err`.

Timer health berjalan sekali sehari, 07:00 WIB tepat (`OnCalendar=*-*-* 07:00:00 Asia/Jakarta`).

## 4. Telegram, file drawing ke OneDrive, retensi 90 hari

Keputusan pemilik (Desember 2026): ringkasan health 07:00 dan alert perubahan status dikirim ke Telegram; file drawing R2 disalin harian ke OneDrive tanpa enkripsi; batch DB terenkripsi di OneDrive disimpan 90 hari. Langkah `sudo` dan pembuatan kredensial dikerjakan pemilik.

1. **Kredensial Telegram**: `notify.py` menumpang bot agy-telegram dan membaca `/root/.config/agy-telegram/.env` (0600, root): `TELEGRAM_BOT_TOKEN`, lalu `TELEGRAM_CHAT_ID` bila diisi, selain itu ID pertama `TELEGRAM_ALLOWED_USER_IDS`. Hanya `sendMessage`, jadi tidak bentrok dengan long polling bot; rotasi token cukup di file itu. File itu milik bot yang sudah terpasang; nilainya tidak ditempel ke chat. Cukup cek izinnya:
   ```bash
   sudo stat -c '%a %U' /root/.config/agy-telegram/.env   # harus 600 root
   ```
   Path lain: `Environment=TQ_TELEGRAM_ENV=...` pada `tq-cmms-health-notify.service` dan `tq-cmms-alert@.service`.
2. **Remote rclone `r2:`** untuk root, dengan token R2 **Object Read only** khusus bucket drawing (bukan token aplikasi):
   ```bash
   # Interaktif agar secret tidak masuk riwayat shell: n → name r2 → Storage s3 → provider Cloudflare
   # → env_auth false → access_key_id/secret_access_key → region auto
   # → endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com → advanced n → y
   sudo rclone config
   sudo rclone lsf "r2:$(grep -E '^DRAWINGS_S3_BUCKET=' .env | cut -d= -f2-)/files" --max-depth 1 | head -3
   ```
3. **Pasang unit** dan drop-in alert:
   ```bash
   S=.agents/skills/tq-cmms-ops/assets/systemd
   sudo install -m 0644 "$S"/tq-cmms-health-record.{service,timer} "$S"/tq-cmms-health-notify.service      "$S"/tq-cmms-alert@.service "$S"/tq-cmms-drawings-offsite.{service,timer} "$S"/tq-cmms-offsite-prune.{service,timer}      /etc/systemd/system/
   # Report service memakai template DEPLOY_USER/agy seperti langkah 3.
   sed -e "s|^User=DEPLOY_USER|User=$DEPLOY_USER|" -e "s|^Environment=TQ_AGY=.*|Environment=TQ_AGY=$AGY_PATH|"      "$S/tq-cmms-health-report.service" | sudo tee /etc/systemd/system/tq-cmms-health-report.service >/dev/null
   for u in tq-cmms-monitor tq-cmms-offsite-monitor tq-cmms-drawings-offsite tq-cmms-offsite-prune; do
     sudo install -D -m 0644 "$S/50-tq-cmms-alert.conf" "/etc/systemd/system/$u.service.d/50-tq-cmms-alert.conf"
   done
   sudo systemd-analyze verify /etc/systemd/system/tq-cmms-{health-*,alert@,drawings-offsite,offsite-prune}.service
   sudo systemctl daemon-reload
   ```
4. **Uji sekali**, berurutan:
   ```bash
   P=.agents/skills/tq-cmms-ops/scripts
   python3 $P/notify.py --self-test && python3 $P/offsite-prune.py --self-test
   sudo python3 $P/offsite-prune.py --dry-run          # hanya folder tq-cmms-* > 90 hari, di luar 7 terbaru
   sudo systemctl start tq-cmms-drawings-offsite.service   # salinan pertama ~400 MB
   sudo cat /var/lib/tq-cmms/drawings-offsite.json         # status OK, destObjects >= sourceObjects
   sudo systemctl start tq-cmms-offsite-prune.service
   sudo systemctl start tq-cmms-health-record.service      # pesan harian harus tiba di Telegram
   ```
5. **Aktifkan**: `sudo systemctl enable --now tq-cmms-drawings-offsite.timer tq-cmms-offsite-prune.timer`, lalu `systemctl list-timers --no-pager | grep tq-cmms`.
6. **Container `backup`** perlu dibuat ulang agar `backup.sh` baru (dump 01:00 WIB, tanpa tar saat driver `s3`) dan env `DRAWINGS_STORAGE_DRIVER` terpakai: `dc up -d --no-deps --force-recreate backup`. Ini memicu satu dump langsung saat start.

Alert hanya dikirim saat status unit berubah (OK→GAGAL dan pulih). State tersimpan di `/var/lib/tq-cmms/alerts/`. Bila Telegram gagal, state tidak diperbarui sehingga percobaan berikutnya mengirim lagi.

## 5. Catat di HANDOVER-RESULT

Tambahkan ke `.deploy/HANDOVER-RESULT.md`:

- Operator: Antigravity CLI.
- Akun deployment.
- Path agy dan versinya (`agy --version`).
- Lokasi settings.
- Nama timer.
- Mekanisme offsite yang aktif (DB: `tq-cmms-offsite`; file drawing: `tq-cmms-drawings-offsite`; retensi: `tq-cmms-offsite-prune`).
- Release rollback yang tersedia.
