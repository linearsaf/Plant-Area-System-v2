#!/usr/bin/env python3
"""Uji regresi health-check.sh (pemeriksaan port + kontrak laporan) dengan fixture, tanpa Docker/VPS.

  python3 .agents/skills/tq-cmms-ops/scripts/health-check.test.py

`docker` palsu melayani `compose ps`, `ps --filter label=...` dan `inspect` dari fixture; `ss` palsu
memuat listener host milik layanan lain (127.0.0.1:3001/3306) yang dulu memberi false positive.
Fixture gateway yang lulus diturunkan dari infra/deploy/compose.vps.yaml, jadi file itu tetap acuan.
"""
import json
import io
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import tarfile
from datetime import datetime, timedelta, timezone

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[3]

FAKE_DOCKER = r'''#!/usr/bin/env bash
case "$1" in
  compose) cat "$FX/compose_ps.json" ;;
  ps) [ "$*" = "ps -aq --no-trunc --filter label=com.docker.compose.project=tq-cmms" ] || { echo "filter salah: $*" >&2; exit 9; }
      [ -e "$FX/ps.fail" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
      cat "$FX/ids" ;;
  inspect) [ -e "$FX/inspect.fail" ] && { echo "permission denied" >&2; exit 1; }
      cat "$FX/inspect.json" ;;
  *) exit 2 ;;
esac
'''
FAKE_SS = ("#!/bin/sh\nprintf 'LISTEN 0 511 127.0.0.1:3001 0.0.0.0:*\\nLISTEN 0 151 127.0.0.1:3306 0.0.0.0:*\\n"
           "LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*\\n'\n")  # format `ss -lntH`
FAKE_CURL = r"""#!/bin/sh
for arg do
    case "$arg" in
        */gateway-health) printf 204; exit 0 ;;
        */auth/login) printf 200; exit 0 ;;
    esac
done
exit 1
"""
SERVICES = ["postgres", "auth", "portal", "bag-filter", "consumables", "drawings", "compressed-air", "drawings-renderer", "plant-worker", "meilisearch", "nginx", "backup"]


def gateway_ports():
    text = (REPO / "infra/deploy/compose.vps.yaml").read_text(encoding="utf-8")
    block = re.search(r"^  nginx:\n(.*?)(?=^  \S)", text, re.M | re.S).group(1)
    found = re.findall(r"-\s*'([\d.]+):(\d+):(\d+)'", block)
    assert len(found) == 2, found
    return {f"{t}/tcp": [{"HostIp": ip, "HostPort": hp}] for ip, hp, t in found}


def container(svc, ports=None, running=True, bindings=None, restarts=0):
    return {"Name": f"/tq-cmms-{svc}-1", "RestartCount": restarts,
            "Config": {"Labels": {"com.docker.compose.project": "tq-cmms", "com.docker.compose.service": svc}},
            "State": {"Running": running, "OOMKilled": False},
            "NetworkSettings": {"Ports": (ports or {}) if running else {}},
            "HostConfig": {"PortBindings": bindings if bindings is not None else {
                k: v for k, v in (ports or {}).items() if v}}}


def base():
    internal = {"postgres": {"5432/tcp": None}, "auth": {"3000/tcp": None}}
    cs = [container(s, gateway_ports() if s == "nginx" else internal.get(s), restarts=5 if s == "auth" else 0)
          for s in SERVICES]
    return {c["Config"]["Labels"]["com.docker.compose.service"]: c for c in cs}


def run(case, cs=None, fail=None, raw_inspect=None, storage="s3", bundle=None, offsite=None, drawing_state=None):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        root, fx, bin_dir, state = tmp / "root", tmp / "fx", tmp / "bin", tmp / "state"
        for d in (root / "infra/deploy", root / ".deploy", root / "backups", fx, bin_dir, state):
            d.mkdir(parents=True)
        (root / ".env").write_text(f"RELEASE_TAG=test\nDRAWINGS_STORAGE_DRIVER={storage}\n")
        (root / "backups/plant-20261208T180000Z.sql.gz").write_text("legacy")
        if bundle is not None:
            with tarfile.open(root / "backups/plant-pg-20261210T180000Z.tar", "w") as archive:
                for entry in bundle:
                    info = tarfile.TarInfo(entry)
                    info.size = 1
                    archive.addfile(info, io.BytesIO(b"x"))
        (root / "compose.yaml").touch()
        (root / "infra/deploy/compose.vps.yaml").touch()
        now = datetime.now(timezone.utc).isoformat()
        (state / "drawings-offsite.json").write_text(json.dumps(
            drawing_state if drawing_state is not None else
            {"status": "OK", "completedAt": now, "sourceObjects": 3, "destObjects": 3, "destBytes": 10}))
        if offsite is not None:
            batch = root / ".deploy/offsite-test"
            batch.mkdir()
            (root / ".deploy/active-offsite-path").write_text(str(batch) + "\n")
            (batch / "state.json").write_text(json.dumps(offsite))
        for name, body in (("docker", FAKE_DOCKER), ("ss", FAKE_SS), ("curl", FAKE_CURL)):
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        cs = list((base() if cs is None else cs).values())
        (fx / "compose_ps.json").write_text("\n".join(json.dumps(
            {"Name": c["Name"][1:], "Service": c["Config"]["Labels"]["com.docker.compose.service"],
             "State": "running", "Health": "", "ExitCode": 0}) for c in cs) + "\n")
        (fx / "ids").write_text("".join(f"id{i}\n" for i in range(len(cs))) if cs else "")
        (fx / "inspect.json").write_text(raw_inspect if raw_inspect is not None else json.dumps(cs))
        if fail:
            (fx / f"{fail}.fail").touch()
        env = dict(os.environ, TQ_ROOT=str(root), TQ_DOCKER=str(bin_dir / "docker"), TQ_STATE_DIR=str(state),
                   FX=str(fx), PATH=f"{bin_dir}:{os.environ['PATH']}")
        out = subprocess.run(["bash", str(HERE / "health-check.sh")], env=env, capture_output=True, text=True)
        assert out.returncode == 0, (case, out.stderr)
        return json.loads(out.stdout)


def port_issues(r):
    return [i for i in r["issues"] if "port publikasi" in i or "metadata Docker" in i]


def expect_flag(case, r, *needles):
    issues = port_issues(r)
    assert r["status"] == "CRIT" and len(issues) == 1, (case, r["issues"])
    for n in needles:
        assert n in issues[0] and any(n in b for b in r["listeners_flagged"]), (case, n, issues)


def offsite_state(bundle="plant-pg-20261210T180000Z.tar", age=0):
    name = bundle + ".age"
    remote = f"onedrive:backup-vps/tq-cmms-fixture/{name}"
    return {
        "status": "OFFSITE_TRANSFER_VERIFIED_OWNER_RECOVERY_PENDING",
        "completedAt": (datetime.now(timezone.utc) - timedelta(hours=age)).isoformat(),
        "objects": [{
            "plaintextPath": f"/opt/tq-cmms/backups/{bundle}",
            "ciphertextPath": f"/opt/tq-cmms/.deploy/offsite-test/{name}",
            "remotePath": remote,
        }],
        "transferEvidence": [{
            "remoteName": name, "remotePath": remote, "result": "MATCH",
            "sha256BeforeUpload": "a" * 64, "sha256ActualDownload": "a" * 64,
            "remoteSize": 123, "downloadBytes": 123,
        }],
    }


def main():
    # Lulus: gateway loopback sesuai compose.vps.yaml; listener host lain dan expose internal di luar cakupan.
    r = run("ok")
    assert port_issues(r) == [] and r["listeners_flagged"] == [], r["issues"]
    assert {"generated_at", "host", "release", "services", "disk_used_pct", "inode_used_pct", "memory_mib",
            "backup", "offsite", "certificates", "backend_http", "listeners_flagged", "issues", "warnings",
            "status"} <= r.keys()
    assert r["offsite"]["drawings_files"]["status"] == "OK", r["offsite"]
    assert not [i for i in r["issues"] if "drawing" in i], r["issues"]
    assert r["backend_http"] == {"/gateway-health": "204", "/auth/login": "200"}
    assert "auth restart 5x" in r["warnings"], r["warnings"]
    assert not [i for i in r["issues"] if "container tidak ada" in i], r["issues"]

    cs = base(); cs["nginx"]["NetworkSettings"]["Ports"]["443/tcp"] = [{"HostIp": "0.0.0.0", "HostPort": "18443"}]
    expect_flag("ipv4-any", run("ipv4-any", cs), "nginx 0.0.0.0:18443->443/tcp (tidak diharapkan)",
                "nginx 127.0.0.1:18443->443/tcp (hilang)")

    cs = base(); cs["nginx"]["NetworkSettings"]["Ports"]["80/tcp"].append({"HostIp": "::", "HostPort": "18080"})
    expect_flag("ipv6-any", run("ipv6-any", cs), "nginx [::]:18080->80/tcp (tidak diharapkan)")

    cs = base(); ports = cs["nginx"]["NetworkSettings"]["Ports"]
    ports["8080/tcp"] = ports.pop("80/tcp")
    expect_flag("wrong-target", run("wrong-target", cs), "nginx 127.0.0.1:18080->8080/tcp (tidak diharapkan)",
                "nginx 127.0.0.1:18080->80/tcp (hilang)")

    cs = base(); cs["postgres"]["NetworkSettings"]["Ports"]["5432/tcp"] = [{"HostIp": "127.0.0.1", "HostPort": "5432"}]
    expect_flag("extra", run("extra", cs), "postgres 127.0.0.1:5432->5432/tcp (tidak diharapkan)")

    assert r["backup"]["database"] is None, "MySQL backup cannot satisfy PostgreSQL backup health"
    fs = run("fs", storage="fs", bundle=["manifest", "drawings-files.tar.gz"])
    assert fs["backup"]["database"]["file"] == "plant-pg-20261210T180000Z.tar"
    assert fs["backup"]["drawings_files"]["size_bytes"] == 1
    missing = run("fs-missing", storage="fs", bundle=["manifest"])
    assert any("arsip drawings-files" in i for i in missing["issues"])

    verified = run("postgres-readback", offsite=offsite_state())
    assert verified["offsite"]["database_file"] == "plant-pg-20261210T180000Z.tar"
    assert verified["offsite"]["database_age_hours"] == 0
    assert not [issue for issue in verified["issues"] if "offsite DB" in issue or "readback offsite" in issue]
    stale = run("stale-postgres-readback", offsite=offsite_state(age=26 + 1 / 60))
    assert any("offsite DB OneDrive" in issue and "> 26" in issue for issue in stale["issues"])

    rejected = [offsite_state("plant-20261210T180000Z.sql.gz"), []]
    for field, mismatch in (
        ("sha256ActualDownload", "b" * 64),
        ("downloadBytes", 124),
        ("remotePath", "onedrive:wrong-batch/plant-pg-20261210T180000Z.tar.age"),
        ("result", "ERROR"),
    ):
        evidence = offsite_state()
        evidence["transferEvidence"][0][field] = mismatch
        rejected.append(evidence)
    for state in rejected:
        invalid = run("invalid-postgres-readback", offsite=state)
        assert invalid["offsite"]["database_file"] is None and invalid["offsite"]["database_age_hours"] is None
        assert any("bukti readback offsite PostgreSQL" in issue for issue in invalid["issues"])

    # Container berhenti: binding terkonfigurasi tetap diperiksa (HostIp kosong = semua interface).
    cs = base(); cs["nginx"] = container("nginx", running=False, bindings={
        "80/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18080"}], "443/tcp": [{"HostIp": "", "HostPort": "18443"}]})
    expect_flag("stopped", run("stopped", cs), "nginx 0.0.0.0:18443->443/tcp (tidak diharapkan)")

    cs = base(); del cs["nginx"]
    expect_flag("no-gateway", run("no-gateway", cs), "nginx 127.0.0.1:18443->443/tcp (hilang)")

    cs = base(); del cs["plant-worker"]
    missing_worker = run("missing-plant-worker", cs)
    assert missing_worker["status"] == "CRIT"
    assert any("container tidak ada: plant-worker" in i for i in missing_worker["issues"]), missing_worker["issues"]

    for case, kw, needle in (("ps-fail", {"fail": "ps"}, "docker ps gagal: Cannot connect"),
                             ("inspect-fail", {"fail": "inspect"}, "docker inspect gagal: permission denied"),
                             ("bad-json", {"raw_inspect": "not json"}, "bukan daftar JSON"),
                             ("empty", {"cs": {}}, "tidak ada container berlabel com.docker.compose.project=tq-cmms")):
        r = run(case, **kw)
        issues = port_issues(r)
        assert r["status"] == "CRIT" and r["listeners_flagged"] is None, (case, r)
        assert len(issues) == 1 and needle in issues[0], (case, issues)
    cs = base()
    cs["backup"]["Config"]["Env"] = ["DRAWINGS_STORAGE_DRIVER=s3"]
    now = datetime.now(timezone.utc)
    current = {"status": "OK", "lastSuccessAt": now.isoformat(), "objects": 3, "bytes": 10}
    state = {"status": "OK", "sourceObjects": 3, "sourceBytes": 10,
             "destinations": {"r2": current, "onedrive": current}}
    r = run("fs-replicated", cs, storage="fs", drawing_state=state)
    assert "drawings_files" not in r["backup"]
    assert not [i for i in r["issues"] if "Drawing" in i], r["issues"]
    assert r["offsite"]["drawings_files"]["destinations"]["onedrive"]["objects"] == 3
    assert "tidak ada backup drawings-files" not in r["warnings"]

    r = run("fs-legacy-archive", storage="fs", drawing_state=state)
    assert r["backup"]["database"] is None and r["backup"]["drawings_files"] is None
    assert "tidak ada backup database" in r["issues"]

    r = run("fs-replication-missing", cs, storage="fs", drawing_state={})
    assert any("status replikasi Drawing" in i for i in r["issues"]), r["issues"]

    state["destinations"]["onedrive"] = dict(current, lastSuccessAt=(now - timedelta(hours=26, minutes=1)).isoformat())
    r = run("fs-replication-stale", cs, storage="fs", drawing_state=state)
    assert any("OneDrive" in i and "> 26" in i for i in r["issues"]), r["issues"]

    state["status"] = "PARTIAL"
    state["destinations"]["onedrive"] = dict(current, status="PENDING")
    r = run("fs-replication-partial", cs, storage="fs", drawing_state=state)
    assert any("replikasi Drawing" in i and "PARTIAL" in i for i in r["issues"]), r["issues"]
    assert any("OneDrive belum terverifikasi" in i for i in r["issues"]), r["issues"]
    print("health-check.test OK")


if __name__ == "__main__":
    sys.exit(main())
