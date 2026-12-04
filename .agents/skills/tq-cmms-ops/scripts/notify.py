#!/usr/bin/env python3
"""Notifikasi Telegram tq-cmms (root), menumpang bot agy-telegram. Kredensial dibaca dari
$TQ_TELEGRAM_ENV (bawaan /root/.config/agy-telegram/.env, 0600): TELEGRAM_BOT_TOKEN, lalu TELEGRAM_CHAT_ID bila
ada, selain itu ID pertama TELEGRAM_ALLOWED_USER_IDS (chat pribadi = user ID). Hanya sendMessage, jadi
tidak bentrok dengan long polling bot. Token tidak pernah dicetak atau masuk argumen proses.

  notify.py daily        ringkasan health 07:00 (tq-cmms-health-notify.service)
  notify.py unit UNIT    alert saat UNIT berganti OK<->GAGAL (tq-cmms-alert@UNIT.service,
                         dipicu OnFailure/OnSuccess). Status sama berturut-turut tidak dikirim ulang.
  notify.py --self-test
Pesan gagal terkirim → exit 1 dan state tidak diperbarui, jadi percobaan berikutnya mengirim lagi.
"""
import datetime as dt
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(os.environ.get("TQ_ROOT", "/opt/tq-cmms"))
STATE_DIR = pathlib.Path(os.environ.get("TQ_STATE_DIR", "/var/lib/tq-cmms"))
TELEGRAM_ENV = pathlib.Path(os.environ.get("TQ_TELEGRAM_ENV", "/root/.config/agy-telegram/.env"))
LATEST = STATE_DIR / "health" / "latest.json"
REPORT = ROOT / ".deploy" / "ops-log" / "health-latest.md"
LIMIT = 4000  # Telegram menolak teks > 4096 karakter


def credentials(env_text):
    """(token, chat_id) dari isi file env; gagal tanpa menyebut nilai."""
    env = {}
    for line in env_text.splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip().strip("\"'")
    token = env.get("TELEGRAM_BOT_TOKEN", "")
    chat = env.get("TELEGRAM_CHAT_ID") or env.get("TELEGRAM_ALLOWED_USER_IDS", "").split(",")[0].strip()
    if not token or not chat:
        raise RuntimeError(f"TELEGRAM_BOT_TOKEN atau chat ID kosong di {TELEGRAM_ENV}")
    return token, chat


def send(text):
    token, chat = credentials(TELEGRAM_ENV.read_text())
    body = urllib.parse.urlencode({"chat_id": chat, "text": text[:LIMIT]}).encode()
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        with urllib.request.urlopen(url, data=body, timeout=20) as response:
            if not json.load(response).get("ok"):
                raise RuntimeError("Telegram menolak pesan")
    except Exception as e:  # jangan cetak URL: berisi token
        raise RuntimeError(f"kirim Telegram gagal ({type(e).__name__})") from None


def daily_text(now=None):
    now = now or time.time()
    if not LATEST.exists() or now - LATEST.stat().st_mtime > 2 * 3600:
        return "⚠️ TQ-CMMS: snapshot health hari ini GAGAL dibuat. Periksa tq-cmms-health-record.service."
    report = json.loads(LATEST.read_text())
    status = report.get("status", "?")
    icon = {"OK": "✅", "WARN": "⚠️", "CRIT": "🔴"}.get(status, "❔")
    if REPORT.exists() and REPORT.stat().st_mtime >= LATEST.stat().st_mtime:
        return f"{icon} TQ-CMMS health 07:00\n{REPORT.read_text().strip()}"
    lines = [f"{icon} TQ-CMMS health 07:00: {status} (ringkasan agy tidak tersedia)"]
    lines += [f"- ISSUE: {i}" for i in report.get("issues", [])]
    lines += [f"- WARNING: {w}" for w in report.get("warnings", [])]
    return "\n".join(lines)


def transition(previous, ok):
    """(kirim?, state baru). Tanpa state sebelumnya dianggap OK: gagal pertama tetap dikirim."""
    current = "ok" if ok else "fail"
    return current != (previous or "ok"), current


def unit_alert(unit):
    result = subprocess.run(["systemctl", "show", "-p", "Result", "--value", unit],
                            capture_output=True, text=True, timeout=10).stdout.strip()
    ok = result == "success"
    state_file = STATE_DIR / "alerts" / f"{unit}.state"
    previous = state_file.read_text().strip() if state_file.exists() else None
    changed, current = transition(previous, ok)
    if not changed:
        return 0
    stamp = dt.datetime.now(dt.timezone(dt.timedelta(hours=7))).strftime("%Y-%m-%d %H:%M WIB")
    if ok:
        text = f"✅ TQ-CMMS pulih: {unit} kembali normal ({stamp})."
    else:
        tail = subprocess.run(["journalctl", "-u", unit, "-n", "5", "-o", "cat", "--no-pager"],
                              capture_output=True, text=True, timeout=10).stdout.strip()
        text = f"🔴 TQ-CMMS GAGAL: {unit} ({stamp}, Result={result})\n{tail}"
    send(text)
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(current + "\n")
    return 0


def self_test():
    assert transition(None, True) == (False, "ok")
    assert transition(None, False) == (True, "fail")
    assert transition("fail", False) == (False, "fail")
    assert transition("fail", True) == (True, "ok")
    assert transition("ok", False) == (True, "fail")
    assert credentials("TELEGRAM_BOT_TOKEN=t\nTELEGRAM_ALLOWED_USER_IDS=111, 222\n") == ("t", "111")
    assert credentials("# x\nTELEGRAM_BOT_TOKEN='t'\nTELEGRAM_ALLOWED_USER_IDS=111\nTELEGRAM_CHAT_ID=-99\n") == ("t", "-99")
    for bad in ("TELEGRAM_BOT_TOKEN=t\nTELEGRAM_ALLOWED_USER_IDS=\n", "TELEGRAM_ALLOWED_USER_IDS=1\n"):
        try:
            credentials(bad)
            raise AssertionError("harus gagal")
        except RuntimeError:
            pass
    print("self-test OK")


def main(argv):
    if argv[1:] == ["--self-test"]:
        self_test()
        return 0
    if argv[1:] == ["daily"]:
        send(daily_text())
        return 0
    if len(argv) == 3 and argv[1] == "unit":
        return unit_alert(argv[2])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception as e:
        print(json.dumps({"event": "notify.failed", "reason": str(e)[:200]}))
        sys.exit(1)
