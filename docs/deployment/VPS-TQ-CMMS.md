# Deployment VPS — tq-cmms.com

Runbook ini adalah panduan deployment dan operasional produksi **tq-cmms.com** pada VPS Ubuntu 24.04 x86_64 bersama (5 vCPU, RAM ~8,7 GB, disk 48,4 GB). **Nginx sudah berjalan langsung pada host dan melayani website lain**; seluruh resource project diisolasi dalam project Compose **`tq-cmms`** di `/opt/tq-cmms`.

Untuk eksekusi harian di VPS oleh operator, gunakan skill [`tq-cmms-ops`](../../.agents/skills/tq-cmms-ops/SKILL.md) beserta helper `dc.sh`, `maintenance.py`, dan `postgres-backup.py`. Untuk detail operasional backup/restore PostgreSQL, lihat [Operasional PostgreSQL](POSTGRESQL-OPERATIONS.md).

## 1. Topologi yang digunakan

```text
Internet / browser
  https://tq-cmms.com:443
          |
  Nginx host (publik 80/443) + sertifikat Let's Encrypt
          | HTTPS, proxy_ssl_verify aktif
  127.0.0.1:18443 -> Nginx container project (tq-cmms-nginx-1)
          | auth_request (/_verify_*) -> plant-worker (/auth/internal/verify)
          +-- API semua domain (/api/*, /auth/api/*, /auth/manage/*, /<app>/api/*)
          |     -> plant-worker (Rust; pemilik 5 pool PostgreSQL, Typst, Excel, storage Drawing RW)
          |        +-- drawings-renderer (Rust; PDFium + qpdf + WebP, storage Drawing RO)
          |        +-- meilisearch (indeks pencarian sekunder, volume tq-cmms_meili-data)
          +-- 5 stateless Next.js UI shell (nol koneksi PostgreSQL):
          |     +-- portal         /  dan /auth/login, /auth/change-password
          |     +-- bag-filter     /bag-filter
          |     +-- consumables    /consumables
          |     +-- drawings       /drawings
          |     +-- compressed-air /compressed-air
          +-- PostgreSQL 18.7 (volume tq-cmms_postgres-data):
          |     plant_auth, plant_bag_filter, plant_consumables, plant_drawings, plant_compressed_air
          +-- backup harian (01.00 WIB -> backups/plant-pg-*.tar)
```

Runtime aktif terdiri dari **11 layanan long-running** (tanpa container `auth` terpisah — autentikasi dilayani `plant-worker`) dan **5 job** (`migrate`, `bootstrap`, `drawings-ops`, `search-ops`, `restore`) yang memakai **7 image kustom `plant-*`**.

Nginx host tetap memegang port publik **80/443**. Override `infra/deploy/compose.vps.yaml` mengganti binding gateway project menjadi **`127.0.0.1:18080/18443`**; PostgreSQL, Meilisearch, `plant-worker`, `drawings-renderer`, dan kelima UI shell tidak membuka port host. Jangan menjalankan `compose.yaml` sendirian di VPS ini karena default-nya mencoba mengikat port 80/443.

Dua sertifikat mempunyai fungsi berbeda:

| Sertifikat                 | Lokasi                                                                                    | Pemakai                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Publik, Let's Encrypt      | `/etc/letsencrypt/live/tq-cmms.com/`                                                      | Browser ↔ Nginx host; renewal otomatis                                  |
| Backend lokal, self-signed | `infra/certs/tls.crt`, `tls.key`; salinan certificate di `/etc/nginx/tq-cmms/backend.crt` | Nginx host ↔ gateway Docker; dipercaya secara eksplisit oleh Nginx host |

Browser menerima sertifikat publik, bukan sertifikat backend. `proxy_ssl_verify` wajib tetap aktif. Domain/path, origin HTTPS, dan cookie host-only tetap konsisten di seluruh aplikasi.

## 2. Kapasitas dan batas resource VPS

Budget pada `infra/deploy/compose.vps.yaml` menjaga beban seluruh stack agar aman berbagi host dengan website lain:

| Layanan                                                             | `mem_limit` |         `cpus` | Catatan                                                                                      |
| ------------------------------------------------------------------- | ----------: | -------------: | -------------------------------------------------------------------------------------------- |
| `postgres`                                                          |     `1280m` |          `1.0` | PostgreSQL 18.7, `shared_buffers=256MB`, `max_connections=80`, `pg_stat_statements`          |
| `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air` |      `512m` |         `0.75` | Masing-masing `NODE_OPTIONS=--max-old-space-size=320`, stateless (0 koneksi PG)              |
| `plant-worker`                                                      |      `384m` |         `1.25` | Auth + seluruh API 5 domain + Excel + Typst + background workers + Drawing RW (≤ 12/80 PG)   |
| `drawings-renderer`                                                 |      `384m` |          `1.0` | 1 worker PDFium, `HEAVY_MEDIA_CONCURRENCY=1`, cache disk di volume `drawings-renderer-cache` |
| `meilisearch`                                                       |      `512m` |          `0.5` | `MEILI_MAX_INDEXING_MEMORY=192Mb`, `MEILI_MAX_INDEXING_THREADS=1`                            |
| `nginx`                                                             |      `128m` |          `0.5` | Binding loopback `127.0.0.1:18080/18443`, `.deploy/real-ip.conf`                             |
| `backup`                                                            |      `256m` |          `0.5` | Sidecar dump harian PostgreSQL format 2                                                      |
| `migrate` / `bootstrap` / `drawings-ops` / `search-ops`             |      `256m` | `0.75` / `0.5` | Job sementara memakai image `plant-worker`                                                   |
| `restore`                                                           |      `512m` |          `1.0` | Job sementara memakai image PostgreSQL                                                       |
| Log Docker (semua layanan)                                          |           — |              — | Driver `local`, maks. `3 × 10m` per container                                                |

Build **satu image setiap kali** secara serial (jangan `docker compose build` paralel). Saat upgrade, aktifkan maintenance dan hentikan layanan aplikasi sebelum build agar RAM tidak berebut dengan layanan lain di host. Sasaran ambang: ≥ 15 GiB disk kosong sebelum build pertama, ≥ 8 GiB setelah deployment, dan ≥ 3 GiB RAM tersedia sebelum build serial. Batas memori runtime tidak membatasi BuildKit.

## 3. Informasi yang harus tersedia

Siapkan sebelum eksekusi tanpa mengarang nilai:

- IPv4 publik VPS (IPv6 hanya jika routing dan Nginx IPv6 benar-benar berfungsi).
- Akun SSH/sudo deployment, port SSH aktual, dan akses pemulihan panel VPS.
- Email dan nama Admin sistem pertama (untuk instalasi kosong).
- Email kontak ACME/Let's Encrypt yang dipantau.
- Pemilik DNS/provider serta jadwal propagasi record.
- Tujuan backup offsite (`onedrive:backup-vps`), public recipient `age` milik pemilik (private key tetap di luar VPS), dan konfigurasi rclone.
- Full commit SHA di `origin/main` yang lulus CI serta daftar website lain di host untuk smoke test sebelum/sesudah.

Generate semua rahasia langsung di VPS, simpan privat, dan serahkan kredensial awal melalui kanal privat/password manager — jangan mencetak rahasia ke log atau chat.

## 4. Preflight VPS dan perlindungan layanan lama

Perintah server dalam dokumen ini memakai **Bash**. Semua perubahan Nginx host dibatasi pada vhost domain `tq-cmms.com`; jangan mengubah `nginx.conf`, default site, atau sertifikat website lain.

```bash
hostnamectl
uname -m
free -h
df -h / /var /opt /var/lib/docker
df -i / /var
swapon --show
sudo ss -lntp
sudo systemctl is-active nginx
sudo nginx -v
sudo nginx -t
sudo ufw status verbose
sudo systemctl list-timers --all
command -v docker || true
command -v certbot || true
```

Pastikan port `18080`/`18443` kosong dan catat status website lain sebelum perubahan. Backup konfigurasi `/etc/nginx` sebelum modifikasi pertama:

```bash
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
sudo sh -c 'umask 077; tar -C /etc -czf "$1" nginx' sh "/root/nginx-before-tq-cmms-$STAMP.tar.gz"
```

Jangan mereset UFW atau mengubah aturan SSH secara membabi buta. Perlindungan backend berasal dari binding loopback `127.0.0.1:18080/18443`, bukan asumsi UFW.

## 5. Instal Docker Engine dari repository resmi

Gunakan Docker Engine stabil **≥ 28** dan Compose plugin **≥ 2.24.4** (diperlukan oleh `!override`). Jangan memasang Docker Desktop di VPS. Periksa paket berkonflik (`docker.io`, `docker-compose`, `podman-docker`) terlebih dahulu.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssl python3 dnsutils
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
UBUNTU_SUITE=$(. /etc/os-release && printf '%s' "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
ARCH=$(dpkg --print-architecture)
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $UBUNTU_SUITE
Components: stable
Architectures: $ARCH
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
sudo nginx -t
```

Tidak perlu memasang Node.js, pnpm, atau Rust di host: seluruh build, migrasi, bootstrap, dan CLI ops berjalan dalam image Docker (Node `26.12.1`, pnpm `12.14.0`, Rust `1.100.1`).

## 6. Clone, direktori, dan fungsi Compose

Gunakan akun deployment non-root yang disepakati:

```bash
DEPLOY_USER=$(id -un)
sudo install -d -m 0750 -o "$DEPLOY_USER" -g "$(id -gn)" /opt/tq-cmms
git clone https://github.com/linearsaf/Plant-Area-System-v2.git /opt/tq-cmms
cd /opt/tq-cmms
git status --short
git rev-parse HEAD
```

Jika `/opt/tq-cmms` sudah berisi checkout produksi, **jangan clone ulang atau menimpa**: gunakan prosedur upgrade di §15.

Untuk **seluruh perintah Compose produksi**, selalu muat fungsi `dc` resmi dari `.agents/skills/tq-cmms-ops/scripts/dc.sh` di setiap shell baru:

```bash
cd /opt/tq-cmms
source .agents/skills/tq-cmms-ops/scripts/dc.sh
```

Fungsi `dc` mengunci `--project-name tq-cmms`, `--env-file /opt/tq-cmms/.env`, `-f compose.yaml`, `-f infra/deploy/compose.vps.yaml`, dan otomatis menambahkan `-f infra/deploy/compose.drawings-s3.yaml` bila `DRAWINGS_STORAGE_DRIVER=s3` aktif di `.env` tanpa pernah menjalankan `source .env`. Project name wajib tetap **`tq-cmms`** sehingga volume database bernama **`tq-cmms_postgres-data`**, file Drawing **`tq-cmms_drawings-files`**, dan indeks pencarian **`tq-cmms_meili-data`**.

## 7. Rahasia, environment, dan certificate backend

Generator berikut **hanya untuk instalasi pertama** (menolak menimpa `.env` yang sudah ada). Seluruh rahasia digenerate lokal tanpa dicetak ke terminal:

```bash
cd /opt/tq-cmms
umask 077
python3 - <<'PY'
from pathlib import Path
import secrets, subprocess

email = input('Email admin bootstrap: ').strip().lower()
name = input('Nama admin: ').strip()
if '@' not in email or '.' not in email.split('@')[-1] or not name or len(name) > 100:
    raise SystemExit('Email/nama belum valid')
if any(c in email + name for c in '\r\n\\'):
    raise SystemExit('Email/nama tidak boleh multi-baris atau mengandung backslash')

yolo_emails = input('YOLO_ADMIN_EMAILS (kosongkan untuk nonaktif): ').strip().lower()
if any(c in yolo_emails for c in '\r\n\\*'):
    raise SystemExit('YOLO_ADMIN_EMAILS tidak valid')

values = {
    'PUBLIC_ORIGIN': 'https://tq-cmms.com',
    'HTTP_PORT': '18080',
    'HTTPS_PORT': '18443',
    'RELEASE_TAG': subprocess.check_output(['git', 'rev-parse', '--short=12', 'HEAD'], text=True).strip(),
    **{k: secrets.token_hex(32) for k in (
        'POSTGRES_PASSWORD',
        'PLANT_POSTGRES_MIGRATION_PASSWORD',
        'PLANT_POSTGRES_BACKUP_PASSWORD',
        'AUTH_DB_PASSWORD',
        'BAG_DB_PASSWORD',
        'CONSUMABLES_DB_PASSWORD',
        'DRAWINGS_DB_PASSWORD',
        'COMPRESSED_AIR_DB_PASSWORD',
        'SERVICE_TOKEN',
        'MEILISEARCH_MASTER_KEY',
    )},
    'DRAWINGS_STORAGE_DRIVER': 'fs',
    'DRAWINGS_MAX_PDF_MB': '25',
    'DRAWINGS_PDF_COMPRESSION': 'on',
    'YOLO_ADMIN_EMAILS': yolo_emails,
    'ALLOW_PORTAL_ADMIN_APP_STATUS': 'no',
    'BOOTSTRAP_EMAIL': email,
    'BOOTSTRAP_NAME': name,
    'BOOTSTRAP_PASSWORD': secrets.token_hex(24),
}

def quote(v):
    return "'" + v.replace('\\', '\\\\').replace("'", "\\'") + "'"

with Path('.env').open('x') as f:
    for k, v in values.items():
        f.write(f'{k}={quote(v) if k in ("BOOTSTRAP_NAME", "BOOTSTRAP_EMAIL") else v}\n')

Path('.env').chmod(0o600)
Path('.deploy').mkdir(mode=0o700, exist_ok=True)
Path('.deploy/real-ip.conf').write_text('# Trust list will be populated after network creation.\n')
print('Environment dan placeholder Real-IP tersimpan; rahasia tidak dicetak.')
PY
```

Jangan pernah menjalankan `source .env`, `cat .env`, `set -x`, atau `dc config` tanpa `--quiet`. Jika mengaktifkan driver S3 (`DRAWINGS_STORAGE_DRIVER=s3`), tambahkan `DRAWINGS_S3_*` dan kredensial baca saja `DRAWINGS_RENDERER_S3_ACCESS_KEY_ID` / `DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY`.

Buat pasangan certificate backend tanpa menimpa file yang sudah ada, dan siapkan direktori runtime/maintenance:

```bash
if test -e infra/certs/tls.key || test -e infra/certs/tls.crt; then
  printf '%s\n' 'Certificate/key sudah ada; periksa sebelum melanjutkan.' >&2
  exit 1
fi
mkdir -p infra/certs backups
chmod 700 infra/certs backups
openssl req -x509 -newkey rsa:3072 -nodes -days 365 \
  -keyout infra/certs/tls.key -out infra/certs/tls.crt \
  -subj '/CN=tq-cmms.com' -addext 'subjectAltName=DNS:tq-cmms.com'
chmod 600 infra/certs/tls.key
chmod 644 infra/certs/tls.crt
sudo install -d -m 0755 /etc/nginx/tq-cmms /var/lib/tq-cmms
sudo install -m 0644 infra/certs/tls.crt /etc/nginx/tq-cmms/backend.crt
sudo install -m 0644 infra/deploy/maintenance.html /etc/nginx/tq-cmms/maintenance.html
dc config --quiet
```

Simpan `.env` dan `infra/certs/` secara terenkripsi di luar VPS untuk pemulihan; keduanya tidak pernah masuk Git/image.

## 8. Build serial, database, migrasi, bootstrap

Build **7 service unik secara serial** (satu per satu). Job `migrate`, `bootstrap`, `drawings-ops`, dan `search-ops` berbagi image `plant-worker` sehingga tidak perlu dibuild terpisah:

```bash
for service in plant-worker drawings-renderer portal bag-filter consumables drawings compressed-air; do
  dc build "$service" || { printf 'Build %s gagal; berhenti.\n' "$service" >&2; exit 1; }
done
```

Lanjutkan hanya jika ketujuh build sukses. Catat image ID ketujuh image `plant-*`.

Untuk **instalasi database kosong**:

```bash
dc up -d --no-deps --wait --wait-timeout 180 postgres meilisearch
dc up --no-deps --force-recreate --exit-code-from migrate migrate
# Pastikan exit code = 0 sebelum melanjutkan.
dc --profile setup run --rm --no-deps bootstrap
dc up -d --no-deps --wait --wait-timeout 180 drawings-renderer plant-worker
dc up -d --no-deps --wait --wait-timeout 180 portal bag-filter consumables drawings compressed-air
dc up -d --no-deps --wait --wait-timeout 120 nginx backup
dc ps -a
dc exec -T nginx nginx -t
```

(Untuk pemulihan dari arsip backup PostgreSQL, jalankan job `restore` pada volume kosong sebelum `migrate`, lalu cabut sesi dan jangan jalankan `bootstrap`; lihat [Operasional PostgreSQL](POSTGRESQL-OPERATIONS.md).)

Job `migrate` (`sqlx::migrate!`) membuat skema lima database, katalog 4 aplikasi, 6 equipment Bag Filter (18.784 koordinat), 10 area / 78 aset Compressed Air Supply, dan master Discipline Drawing Control. Job `bootstrap` hanya membuat akun Admin sistem saat tabel `users` masih kosong dan mewajibkan ganti password pada login pertama.

Pastikan seluruh **11 layanan runtime** healthy dan `migrate` keluar dengan kode `0`.

## 9. Real-IP dan verifikasi lokal sebelum DNS siap

Nginx host menimpa `X-Forwarded-For` dari browser; gateway Docker hanya mempercayai loopback dan alamat gateway kedua network project (`tq-cmms_gateway`, `tq-cmms_private`):

```bash
{
  printf 'set_real_ip_from 127.0.0.1;\n'
  for network in tq-cmms_gateway tq-cmms_private; do
    sudo docker network inspect --format '{{range .IPAM.Config}}{{println .Gateway}}{{end}}' "$network" |
      while IFS= read -r address; do
        [ -n "$address" ] && printf 'set_real_ip_from %s;\n' "$address"
      done
  done
  printf 'real_ip_header X-Forwarded-For;\nreal_ip_recursive on;\n'
} > .deploy/real-ip.conf
dc exec -T nginx nginx -t
dc exec -T nginx nginx -s reload
```

Jika network Docker dibuat ulang, generate ulang `.deploy/real-ip.conf`. Bila file diganti lewat rename atomik, recreate container `nginx` agar bind mount membaca inode baru.

Setelah recreate gateway, periksa konfigurasi efektif dengan `dc exec -T nginx nginx -T`. Cocokkan alamat `set_real_ip_from` dengan alamat gateway aktif di atas dan pastikan konfigurasi memuat `real_ip_header X-Forwarded-For`. Login memakai nilai `$remote_addr` yang sudah diproses gateway. Saat menguji rantai proxy dari dua jaringan klien yang berbeda, pastikan alamat yang tercatat berbeda dan header IP kiriman klien tidak mengubah hasil.

Verifikasi backend loopback tanpa DNS publik dan tanpa `-k`:

```bash
curl --cacert infra/certs/tls.crt \
  --resolve tq-cmms.com:18443:127.0.0.1 -H 'Host: tq-cmms.com' \
  -sS -o /dev/null -w '%{http_code}\n' https://tq-cmms.com:18443/gateway-health
# 204
curl --cacert infra/certs/tls.crt \
  --resolve tq-cmms.com:18443:127.0.0.1 -H 'Host: tq-cmms.com' \
  -sS -o /dev/null -w '%{http_code}\n' https://tq-cmms.com:18443/auth/login
# 200
dc exec -T plant-worker /usr/local/bin/plant-worker --healthcheck
dc exec -T drawings-renderer /usr/local/bin/drawings-renderer --healthcheck
sudo ss -lntp | grep -E ':(18080|18443|5432|7700|8080|3000|3002|3003|3004|3005)\b' || true
```

Hanya **`127.0.0.1:18080`** dan **`127.0.0.1:18443`** yang boleh terlihat di host. Periksa `sudo docker port tq-cmms-nginx-1`; jangan terima binding `0.0.0.0`/`[::]`.

## 10. DNS dan vhost HTTP untuk ACME

Atur DNS (TTL awal ~300 detik):

| Record | Nama                | Nilai                                                            |
| ------ | ------------------- | ---------------------------------------------------------------- |
| A      | `@` / `tq-cmms.com` | IPv4 publik VPS yang dikonfirmasi                                |
| AAAA   | `@`                 | Hanya jika IPv6 VPS aktif dan port 80/443 dapat dicapai via IPv6 |

Periksa propagasi DNS & CAA (`letsencrypt.org`):

```bash
dig +short tq-cmms.com A @1.1.1.1
dig +short tq-cmms.com A @8.8.8.8
dig +short tq-cmms.com AAAA @1.1.1.1
dig +short tq-cmms.com CAA
```

Pasang vhost HTTP ACME tanpa menyentuh konfigurasi website lain:

```bash
sudo install -d -m 0755 /var/www/letsencrypt/.well-known/acme-challenge
sudo install -m 0644 infra/deploy/nginx-host.http.conf /etc/nginx/sites-available/tq-cmms.com
sudo ln -s /etc/nginx/sites-available/tq-cmms.com /etc/nginx/sites-enabled/tq-cmms.com
sudo nginx -t && sudo systemctl reload nginx
printf 'tq-cmms-acme-check\n' | sudo tee /var/www/letsencrypt/.well-known/acme-challenge/tq-cmms-probe >/dev/null
curl -fsS http://tq-cmms.com/.well-known/acme-challenge/tq-cmms-probe
```

Pastikan probe terbaca dari jaringan luar VPS sebelum meminta certificate.

## 11. Certificate publik dan aktivasi HTTPS

Gunakan Certbot yang sudah terpasang di host (jangan memasang dua instalasi Certbot apt/snap sekaligus):

```bash
sudo apt-get install -y certbot
certbot --version
read -r -p 'Email kontak ACME: ' ACME_EMAIL
sudo certbot certonly --webroot -w /var/www/letsencrypt \
  --cert-name tq-cmms.com -d tq-cmms.com \
  --email "$ACME_EMAIL" --agree-tos --non-interactive
```

Setelah `/etc/letsencrypt/live/tq-cmms.com/` terbit, aktifkan vhost HTTPS:

```bash
sudo install -m 0644 infra/deploy/nginx-host.https.conf /etc/nginx/sites-available/tq-cmms.com
sudo install -m 0644 infra/deploy/maintenance.html /etc/nginx/tq-cmms/maintenance.html
sudo nginx -t && sudo systemctl reload nginx
curl -fsS -o /dev/null -w '%{http_code}\n' https://tq-cmms.com/gateway-health
curl -fsS -o /dev/null -w '%{http_code}\n' https://tq-cmms.com/auth/login
```

Hasilnya `204` dan `200`, tanpa `-k`. Pasang deploy hook renewal khusus `tq-cmms.com`:

```bash
sudo install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
sudo tee /etc/letsencrypt/renewal-hooks/deploy/50-tq-cmms-nginx >/dev/null <<'SH'
#!/bin/sh
set -eu
[ "${RENEWED_LINEAGE:-}" = /etc/letsencrypt/live/tq-cmms.com ] || exit 0
/usr/sbin/nginx -t
/usr/bin/systemctl reload nginx
SH
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/50-tq-cmms-nginx
sudo systemctl enable --now certbot.timer
sudo certbot renew --cert-name tq-cmms.com --dry-run
sudo env RENEWED_LINEAGE=/etc/letsencrypt/live/tq-cmms.com \
  /etc/letsencrypt/renewal-hooks/deploy/50-tq-cmms-nginx
```

Certificate backend self-signed 365 hari **tidak** diperbarui Certbot. Pantau sisa masa berlakunya (`openssl x509 -checkend 2592000 -noout -in infra/certs/tls.crt`) dan rotasi saat maintenance dengan mengganti `infra/certs/tls.{key,crt}` beserta `/etc/nginx/tq-cmms/backend.crt`, recreate `nginx`, uji loopback, lalu `sudo nginx -t && sudo systemctl reload nginx`.

## 12. Penerimaan publik dan akun admin

Saat maintenance aktif, nonaktifkan setelah pemeriksaan backend/TLS lulus dengan:

```bash
sudo python3 .agents/skills/tq-cmms-ops/scripts/maintenance.py off
```

Uji dari jaringan luar VPS:

| Pemeriksaan tanpa sesi                                                              | Hasil yang diterima                      |
| ----------------------------------------------------------------------------------- | ---------------------------------------- |
| `http://tq-cmms.com/`                                                               | `308` menuju `https://tq-cmms.com/`      |
| `/gateway-health` HTTPS                                                             | `204`                                    |
| `/auth/login` HTTPS                                                                 | `200`, certificate dipercaya browser     |
| `/`, `/bag-filter`, `/consumables`, `/drawings`, `/compressed-air`                  | Redirect ke login pada domain yang sama  |
| `/bag-filter/api/equipment`, `/consumables/api/inventory`, `/drawings/api/drawings` | `401` dan `application/json`, bukan HTML |
| `/auth/internal/session`, `/drawings/internal/verify/x`, `/_verify_portal`          | `404`                                    |
| `/auth/health/ready`, `/consumables/health/ready`, `/drawings/health/ready`         | `404` publik                             |
| Port `18080`/`18443`/`5432`/`7700`/`8080` pada IP publik                            | Tidak terekspos                          |

Uji penolakan header identitas palsu:

```bash
curl -sS -D - -H 'X-User-Role: admin' -H 'X-User-Id: forged' \
  https://tq-cmms.com/bag-filter/api/equipment
```

Wajib `401` JSON. Setelah pemilik login pertama kali dan mengganti password sementara (instalasi kosong), hapus nilai `BOOTSTRAP_PASSWORD` dari `.env` dan verifikasi SSO lintas Beranda, Bag Filter, Consumable Room R22, Drawing Control, dan Compressed Air Supply, serta logout dan kesehatan website lain di host.

## 13. Impor Consumables: jalur privat terpisah

Hanya untuk instalasi baru tanpa database hasil restore. Katalog master privat tidak ikut Git/image; letakkan di `/srv/tq-cmms-private/catalog.json` (mode `0400`, pemilik `1000:1000` agar terbaca `USER worker` UID 1000 di `plant-worker`):

```bash
sudo install -d -m 0700 /srv/tq-cmms-private
# Transfer file pemilik melalui kanal privat, lalu catat checksum tanpa mencetak isi:
sudo sha256sum /srv/tq-cmms-private/catalog.json
sudo chown 1000:1000 /srv/tq-cmms-private/catalog.json
sudo chmod 0400 /srv/tq-cmms-private/catalog.json

dc run --rm --no-deps \
  --volume /srv/tq-cmms-private/catalog.json:/imports/catalog.json:ro \
  plant-worker ops consumables import /imports/catalog.json --dry-run

# Lanjutkan --apply hanya bila --dry-run valid dan pemilik mengonfirmasi file sumber:
dc run --rm --no-deps \
  --volume /srv/tq-cmms-private/catalog.json:/imports/catalog.json:ro \
  plant-worker ops consumables import /imports/catalog.json --apply

dc run --rm --no-deps plant-worker ops consumables reconcile
```

Setelah impor selesai, Admin mendaftarkan material yang disimpan ke stok R22 dan mengonfirmasi saldo awal hasil hitung fisik. Jangan menjalankan suite uji atau reset di produksi.

## 14. Backup, pemulihan, dan pemantauan

### Backup harian dan offsite

Sidecar `backup` membuat paket TAR PostgreSQL format 2 (`backups/plant-pg-YYYYMMDDTHHMMSSZ.tar`) setiap hari pukul 01.00 WIB (retensi lokal 14 hari). Untuk backup sesuai permintaan dan verifikasi:

```bash
dc run --rm --no-deps -e RUN_ONCE=true backup
F=$(sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py select backups | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py verify "$F"
sudo sha256sum "$F"
```

Di VPS produksi, jadwal harian (WIB) menjalankan:

1. `01:00` — sidecar `backup` menulis `backups/plant-pg-<UTC>.tar`.
2. `±01:30` — runner offsite mengenkripsi paket dengan `age` (recipient publik pemilik; private key di luar VPS) dan mengunggahnya ke `onedrive:backup-vps/tq-cmms-<stamp>Z` disertai verifikasi readback.
3. `02:00` — `tq-cmms-drawings-offsite` (`drawings-offsite.py`) menyalin objek S3 Drawing (`r2:<bucket>/files` → `onedrive:backup-vps/drawings-files`) dengan `rclone copy --immutable --size-only` bila driver `s3` aktif.
4. `02:30` — `tq-cmms-offsite-prune` (`offsite-prune.py`) menjaga retensi 90 hari dan selalu menyisakan 7 batch terbaru.
5. `07:00` — health check terjadwal (`/var/lib/tq-cmms/health/latest.json`) dan laporan Telegram.

Arsip konfigurasi terenkripsi (`.env`, `infra/certs/`, `.deploy/`) wajib ikut disalin ke offsite setelah perubahan rahasia atau sertifikat.

### Restore drill pada project terpisah

Uji backup pada project Compose terpisah dengan volume kosong (lihat juga [Operasional PostgreSQL](POSTGRESQL-OPERATIONS.md#restore-drill-pada-project-terpisah)). Jangan pernah menjalankan restore di atas database produksi yang berjalan:

```bash
# Pilih paket plant-pg-*.tar yang sudah lulus postgres-backup.py verify
ARCHIVE="plant-pg-YYYYMMDDTHHMMSSZ.tar"
# Siapkan checkout/env drill terpisah (.deploy/restore.env) dengan password DB dari .env
restore_dc=(sudo docker compose --env-file .deploy/restore.env -p tq-cmms-pg-restore-check -f compose.yaml)
"${restore_dc[@]}" up -d --wait postgres
"${restore_dc[@]}" --profile restore run --rm --no-deps restore "$ARCHIVE"
"${restore_dc[@]}" --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash
```

Verifikasi jumlah baris kunci pada kelima database (`users`, `app_grants`, `coordinates`, `replacement_batches`, `installations`, `batch_cancellations`, `materials`, `inventory`, `stock_movements`, `stock_documents`, `drawings`, `drawing_files`, `cas_areas`, `cas_observations`, `cas_breakdowns`), cek rekonsiliasi saldo R22 (`ops consumables reconcile`, selisih harus 0), catat durasi, lalu bersihkan hanya resource project drill (`"${restore_dc[@]}" down -v` **khusus** project `tq-cmms-pg-restore-check`, bukan `tq-cmms`).

Pada **pemulihan bencana sebenarnya**:

1. Pulihkan arsip ke instance PostgreSQL kosong (role dibuat `infra/postgres/init.sh`).
2. Cabut seluruh sesi lama pada target `plant_auth`:
   ```bash
   dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c "DELETE FROM public.sessions;"
   ```
3. Untuk driver `s3`, verifikasi atau pulihkan objek Drawing dari OneDrive ke bucket lalu jalankan `dc --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash`.
4. Jalankan `migrate` hanya bila image target memerlukannya, start seluruh 11 layanan runtime berurutan, lalu bangun ulang indeks Meilisearch:
   ```bash
   dc --profile ops run --rm --no-deps search-ops ops search reindex
   ```
5. Lakukan smoke test sebelum membuka maintenance.

### Monitoring

```bash
dc ps -a
sudo TQ_DOCKER=docker bash .agents/skills/tq-cmms-ops/scripts/health-check.sh
sudo docker stats --no-stream
df -h / /var/lib/docker /opt/tq-cmms
sudo docker system df
dc logs --tail=80 plant-worker drawings-renderer portal bag-filter consumables drawings compressed-air meilisearch nginx backup
sudo tail -n 80 /var/log/nginx/tq-cmms.error.log
openssl x509 -checkend 2592000 -noout -in infra/certs/tls.crt
```

Periksa koneksi PostgreSQL secara read-only bila perlu memastikan tidak ada kebocoran koneksi:

```bash
dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c \
  "BEGIN READ ONLY; SELECT datname, application_name, count(*) FROM pg_stat_activity WHERE datname LIKE 'plant_%' GROUP BY 1,2 ORDER BY 1,2; COMMIT;"
```

## 15. Upgrade dan rollback

Alur dari branch fitur dan CI sampai pengiriman SHA ke operator ada di [Pengembangan lokal sampai pembaruan VPS](DEVELOPMENT-TO-VPS.md). Database produksi dan volume data selalu dipertahankan; jangan menjalankan `down -v`, `docker system prune`, atau bootstrap ulang.

Urutan upgrade:

1. **Kunci release & verifikasi target:** catat `OLD_SHA=$(git rev-parse HEAD)`, `OLD_TAG` dari `.env`, dan image ID ketujuh image `plant-*`. Pastikan `git status --short` bersih, `<SHA>` adalah ancestor `origin/main`, CI lulus 100% untuk SHA persis itu, serta disk (≥ 8 GiB kosong) dan RAM (≥ 3 GiB tersedia) memadai.
2. **Maintenance & hentikan penulis:**
   ```bash
   sudo python3 .agents/skills/tq-cmms-ops/scripts/maintenance.py on 20 "Pembaruan sistem"
   dc stop nginx portal bag-filter consumables drawings compressed-air plant-worker drawings-renderer backup
   ```
   (Gunakan `maintenance.py on <menit> "<alasan>"` kembali jika ETA molor; periksa status dengan `maintenance.py status`.)
3. **Backup pra-perubahan & offsite:**
   ```bash
   dc run --rm --no-deps -e RUN_ONCE=true backup
   F=$(sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py select backups | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
   sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py verify "$F" && sudo sha256sum "$F"
   ```
   Jalankan mekanisme offsite yang tercatat di `.deploy/HANDOVER-RESULT.md` dan verifikasi readback.
4. **Checkout & `RELEASE_TAG`:** `git fetch origin && git checkout --detach <SHA>`, ubah hanya baris `RELEASE_TAG` menjadi 12 karakter SHA target, tambahkan variabel env baru bila ada catatan rilis, lalu `dc config --quiet`.
5. **Build serial 7 image unik:**
   ```bash
   for service in plant-worker drawings-renderer portal bag-filter consumables drawings compressed-air; do
     dc build "$service" || { printf 'Build %s gagal; berhenti.\n' "$service" >&2; exit 1; }
   done
   ```
   (Build sebagian hanya jika diff terbatas pada satu `apps/<app>/` tanpa menyentuh `packages/`, `services/`, `infra/`, atau lockfile.)
6. **Migrasi:** `dc up --no-deps --force-recreate --exit-code-from migrate migrate`. Hentikan urutan jika exit code ≠ `0`.
7. **Start berurutan:**
   ```bash
   dc up -d --no-deps --wait --wait-timeout 120 postgres meilisearch
   dc up -d --no-deps --wait --wait-timeout 180 drawings-renderer plant-worker
   dc up -d --no-deps --wait --wait-timeout 180 portal bag-filter consumables drawings compressed-air
   dc up -d --no-deps --wait --wait-timeout 120 nginx backup
   dc exec -T nginx nginx -t
   ```
   Gunakan `--force-recreate nginx` bila template/include gateway berubah. Bila `infra/deploy/nginx-host.https.conf` atau `maintenance.html` berubah, salin ke `/etc/nginx/...` (setelah backup file lama), lalu `sudo nginx -t && sudo systemctl reload nginx`.
8. **Verifikasi backend loopback:** uji `/gateway-health` (`204`), `/auth/login` (`200`), `dc ps -a` (11 layanan healthy), `--healthcheck` Rust, `pg_stat_activity` (≤ 12 koneksi dari `plant-worker`), dan `health-check.sh`. Generate ulang `.deploy/real-ip.conf` (§9) jika network berubah.
9. **Buka maintenance & QA publik:** `sudo python3 .agents/skills/tq-cmms-ops/scripts/maintenance.py off`. Uji HTTPS publik, API tanpa sesi (`401` JSON), website lain di host, dan serahkan QA login/SSO kepada pemilik.

**Rollback:**

- **Gagal sebelum migrasi atau migrasi aditif kompatibel:** `git checkout --detach "$OLD_SHA"`, kembalikan `RELEASE_TAG=$OLD_TAG`, lalu jalankan start berurutan (langkah 7) memakai image lama dengan `--no-deps`. Jangan menjalankan down migration otomatis.
- **Skema/data tidak kompatibel:** pertahankan maintenance, ambil backup kondisi saat ini, lalu ajukan perbaikan maju atau restore terencana ke target terpisah setelah keputusan pemilik.

## 16. Troubleshooting

| Gejala                                            | Pemeriksaan dan tindakan                                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `bind: address already in use` untuk 80/443       | Pastikan memakai fungsi `dc` dari `scripts/dc.sh` (memuat `compose.vps.yaml`); jangan stop Nginx host                                        |
| Port backend terbuka publik                       | Hentikan `nginx` project, periksa `docker port tq-cmms-nginx-1`; pastikan hanya `127.0.0.1:18080/18443`                                      |
| `502` dari Nginx host                             | Periksa `127.0.0.1:18443`, health `plant-worker` & UI shell, `/etc/nginx/tq-cmms/backend.crt`, log domain; jangan matikan `proxy_ssl_verify` |
| Redirect loop / cookie login hilang               | Pastikan `PUBLIC_ORIGIN=https://tq-cmms.com`, header `Host`/`X-Forwarded-Proto` utuh, dan upstream host ke HTTPS `18443`                     |
| API mengirim `<!DOCTYPE`                          | Periksa routing `/api/*` dan `/<app>/api/*` menuju `plant_worker_upstream` serta `proxy_pass` tanpa suffix                                   |
| `403` sesudah login                               | Periksa status akun/aplikasi dan grant modul di **Kelola akses**; jangan memalsukan header role                                              |
| `503` pada tile/upload Drawing Control            | Cek health & log `drawings-renderer`, volume `drawings-renderer-cache`, serta kredensial/akses S3 (jika `DRAWINGS_STORAGE_DRIVER=s3`)        |
| Pencarian lambat atau status Meilisearch fallback | Cek `dc ps meilisearch`, `search-ops ops search status`, dan bangun ulang dengan `search-ops ops search reindex`                             |
| Rate limiting menganggap semua klien sama         | Verifikasi overwrite `X-Forwarded-For` di Nginx host dan trust list `.deploy/real-ip.conf` (§9)                                              |
| ACME gagal                                        | Cek A/AAAA/CAA, port 80, probe webroot dari luar, izin direktori; perbaiki akar masalah sebelum retry                                        |
| Unhealthy / OOM                                   | Cek `docker inspect` (`OOMKilled`), `dc logs`, `free -h`; pastikan tidak ada build paralel                                                   |
| Disk hampir penuh                                 | Cek `df -h` & `docker system df`; hapus image `plant-*` lama di luar release aktif/rollback; jangan jalankan `docker system prune`           |
| Migrasi gagal                                     | Pertahankan maintenance, simpan `dc logs --no-color migrate` & daftar `public._sqlx_migrations` ke evidence; jangan reset DB                 |

## 17. Bukti penyelesaian dan referensi

Setiap pekerjaan di VPS dicatat pada `.deploy/ops-log/YYYY-MM.md` dan status deployment diperbarui di `.deploy/HANDOVER-RESULT.md` (mencakup SHA/tag sebelum → sesudah, tindakan, bukti HTTP/backup+SHA-256/jumlah baris, status domain, pekerjaan tertunda, dan langkah rollback).

Referensi primer:

- [Docker Engine pada Ubuntu](https://docs.docker.com/engine/install/ubuntu/) & [binding port loopback](https://docs.docker.com/engine/network/port-publishing/).
- [Merge dan override Compose](https://docs.docker.com/reference/compose-file/merge/), [batas memori service](https://docs.docker.com/reference/compose-file/services/#mem_limit), [log driver local](https://docs.docker.com/engine/logging/drivers/local/).
- [Nginx HTTPS upstream](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_ssl_verify) & [Real-IP trust](https://nginx.org/en/docs/http/ngx_http_realip_module.html).
- [Certbot webroot dan renewal](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot) & [PostgreSQL SQL dump](https://www.postgresql.org/docs/18/backup-dump.html).
