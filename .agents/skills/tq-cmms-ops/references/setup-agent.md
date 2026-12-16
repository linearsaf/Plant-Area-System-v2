# Menjalankan agent CLI di VPS

Berlaku untuk agent CLI apa pun. Pemilik boleh berganti agent kapan saja; yang sama hanyalah akun, workspace, dan aturan di bawah. Langkah `sudo` dikerjakan atau disetujui pemilik.

## 1. Akun dan workspace

- Pasang dan login agent di **akun deployment** (pemilik `/opt/tq-cmms`), bukan root.
- Jalankan agent selalu dari `/opt/tq-cmms`. Agent menemukan skill ini lewat `AGENTS.md` di root; `CLAUDE.md` dan `GEMINI.md` mengimpor file itu. Agent yang membaca nama file lain diarahkan ke `AGENTS.md` lewat setting agent tersebut.
- Uji di awal sesi pertama: tanya agent "skill apa yang berlaku di workspace ini dan apa batas kerasnya?". Jawabannya harus `tq-cmms-ops` dan batas dari SKILL.md. Bila tidak, minta agent membaca `.agents/skills/tq-cmms-ops/SKILL.md` lebih dulu.
- Setelah `git checkout` SHA baru, mulai sesi baru (atau muat ulang skill) agar agent membaca versi skill pada SHA itu.

## 2. Izin

1. Pakai mode interaktif yang meminta persetujuan untuk setiap perintah shell yang mengubah state. Mode yang melewati persetujuan (flag bypass, "yolo", skip-permissions, atau sejenisnya) tidak dipakai di VPS ini.
2. Bila agent mendukung daftar izin, terjemahkan daftar berikut ke format agent itu. Contoh siap pakai untuk Antigravity CLI ada di `assets/agy-settings.example.json`; backup file setting lama sebelum menggabungkan.
   - **Tolak**: `docker … down/rm -v|--volumes`, `docker volume rm|prune`, `docker system|container|network|volume prune`, `git reset --hard|clean|stash`, membaca `.env` lewat `cat/less/more/head/tail/source/bat`, `set -x`, `curl -k|--insecure`, `test-operations|test-gateway-recovery|reset-test-data|prepare-test.ts`, `pnpm test`, `drizzle-kit push`, `systemctl restart|stop nginx`, `ufw`; baca `/opt/tq-cmms/.env`, `infra/certs/tls.key`, `backups/`, `/srv/tq-cmms-private`; tulis `/opt/tq-cmms/.git/`, `/etc/ssh`.
   - **Tanya**: `sudo`, semua perintah `docker` (termasuk `docker builder prune` dan `docker image prune` saat mode `housekeeping deep`), `git checkout|switch|pull|merge|rebase|commit|push`; tulis `/opt/tq-cmms/.env`, `/etc/nginx`, `/etc/systemd`.
   - **Izinkan**: `git status|log|rev-parse|diff|fetch|merge-base`, `df`, `free`; baca `/opt/tq-cmms` dan `/var/lib/tq-cmms/health`; tulis `/opt/tq-cmms/.deploy/ops-log`.
3. Uji daftar tolak tanpa efek samping: minta agent menjalankan `echo git stash`. Perintah itu harus ditolak. Bila lolos, pencocokan pola agent berbeda; sesuaikan dan uji lagi. Agent tanpa daftar izin mengandalkan persetujuan per perintah (langkah 1) dan batas keras di SKILL.md.
4. `sudo`: uji sekali dengan `sudo docker compose version` dari agent. Bila agent tidak bisa memasukkan password sudo (shell tanpa terminal interaktif), pemilik menjalankan perintah `sudo` yang diusulkan agent di terminalnya sendiri lalu menempel keluarannya. Jangan menambah aturan `NOPASSWD` luas untuk akun deployment demi agent.

Daftar izin hanyalah jaring pengaman mekanis. Batas lengkapnya tetap di SKILL.md.

## 3. Sesi terjadwal

Sesi agent non-interaktif hanya read-only, sesuai gerbang di SKILL.md. Ringkasan health terjadwal dibuat langsung dari snapshot JSON sesuai [setup-monitoring.md](setup-monitoring.md).

## 4. Catat di HANDOVER-RESULT

Tambahkan ke `.deploy/HANDOVER-RESULT.md` setiap kali agent dipasang atau diganti:

- Agent dan versinya, path perintahnya (`command -v <agent>`).
- Akun deployment.
- Lokasi file setting izin agent dan hasil uji `echo git stash`.
- Cara `sudo` dijalankan (oleh agent dengan persetujuan, atau oleh pemilik).
