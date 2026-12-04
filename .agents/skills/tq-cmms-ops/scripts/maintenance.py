#!/usr/bin/env python3
"""Penanda maintenance tq-cmms.com beserta perkiraan selesai (root).

Nginx host memberi 503 + halaman maintenance selama /var/lib/tq-cmms/maintenance ada.
Isi file itu (JSON) dibaca halaman lewat /__maintenance.json untuk menampilkan ETA.

  maintenance.py on <menit> [alasan]  aktifkan / perbarui ETA (mulai & alasan lama dipertahankan)
  maintenance.py off                  buka kembali domain
  maintenance.py status               tampilkan isi penanda
  maintenance.py --self-test
Alasan tampil ke publik: tulis singkat, tanpa detail teknis/rahasia.
Override: TQ_STATE_DIR (bawaan /var/lib/tq-cmms).
"""
import datetime as dt
import json
import os
import pathlib
import sys

FLAG = pathlib.Path(os.environ.get("TQ_STATE_DIR", "/var/lib/tq-cmms")) / "maintenance"
DEFAULT_REASON = "Pembaruan sistem"


def status_doc(minutes, reason, old_text, now):
    """Isi penanda baru; `since` dan alasan lama dipertahankan saat ETA diperpanjang."""
    old = {}
    try:
        old = json.loads(old_text or "{}")
    except ValueError:
        pass  # penanda lama dari `touch` / isi rusak
    iso = lambda t: t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"since": old.get("since") or iso(now), "until": iso(now + dt.timedelta(minutes=minutes)),
            "reason": (reason or old.get("reason") or DEFAULT_REASON)[:200]}


def write(doc):
    tmp = FLAG.with_name(".maintenance.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.chmod(0o644)  # dibaca worker Nginx host
    os.replace(tmp, FLAG)


def self_test():
    now = dt.datetime(2026, 12, 5, 13, 0, tzinfo=dt.timezone.utc)
    d = status_doc(45, "", "", now)
    assert d == {"since": "2026-12-05T13:00:00Z", "until": "2026-12-05T13:45:00Z", "reason": DEFAULT_REASON}
    later = now + dt.timedelta(minutes=40)
    e = status_doc(30, "Migrasi data", json.dumps(d), later)
    assert e["since"] == d["since"] and e["until"] == "2026-12-05T14:10:00Z" and e["reason"] == "Migrasi data"
    assert status_doc(20, "", json.dumps(e), later)["reason"] == "Migrasi data"
    assert status_doc(10, None, "bukan json", now)["since"] == "2026-12-05T13:00:00Z"
    print("self-test OK")


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "status"
    if cmd == "--self-test":
        self_test()
    elif cmd == "on" and len(argv) in (3, 4) and argv[2].isdigit() and 0 < int(argv[2]) <= 24 * 60:
        old = FLAG.read_text(encoding="utf-8") if FLAG.exists() else ""
        write(status_doc(int(argv[2]), argv[3] if len(argv) == 4 else "", old, dt.datetime.now(dt.timezone.utc)))
        print(FLAG.read_text(encoding="utf-8"), end="")
    elif cmd == "off" and len(argv) == 2:
        FLAG.unlink(missing_ok=True)
        print("maintenance off")
    elif cmd == "status" and len(argv) <= 2:
        print(FLAG.read_text(encoding="utf-8") or "(aktif, tanpa ETA)" if FLAG.exists() else "maintenance off")
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
