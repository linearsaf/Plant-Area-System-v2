#!/usr/bin/env python3
"""Fixture regression tests for local PostgreSQL backup selection and verification."""

import gzip
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("postgres-backup.py")
DUMPS = ("plant_auth.dump", "plant_bag_filter.dump", "plant_consumables.dump", "plant_drawings.dump", "plant_compressed_air.dump")
FILE = "plant-pg-20261210T180000Z.tar"


def add_member(archive, name, data):
    item = tarfile.TarInfo(name)
    item.size = len(data)
    archive.addfile(item, io.BytesIO(data))


def make_backup(path, storage="fs", missing=None, extra=False, duplicate=False, link=False):
    entries = {"manifest": f"format=2\nstorage={storage}\n".encode("ascii")}
    entries.update({name: b"PGDMP" + name.encode("ascii") for name in DUMPS})
    if storage == "fs":
        entries["drawings-files.tar.gz"] = gzip.compress(b"\0" * 1024)
    checksums = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in entries.items())
    with tarfile.open(path, "w") as archive:
        for name, data in entries.items():
            if name == missing:
                continue
            if link and name == "plant_auth.dump":
                item = tarfile.TarInfo(name)
                item.type = tarfile.SYMTYPE
                item.linkname = "/etc/passwd"
                archive.addfile(item)
            else:
                add_member(archive, name, data)
        add_member(archive, "SHA256SUMS", checksums.encode("ascii"))
        if extra:
            add_member(archive, "unknown", b"extra member")
        if duplicate:
            add_member(archive, "plant_auth.dump", entries["plant_auth.dump"])


class PostgresBackupTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.bundle = self.root / FILE

    def invoke(self, action, path):
        return subprocess.run([sys.executable, str(SCRIPT), action, str(path)], capture_output=True, text=True)

    def verify(self, status):
        result = self.invoke("verify", self.bundle)
        self.assertEqual(result.returncode, status, result.stderr)
        return result

    def test_select_uses_latest_postgres_mtime(self):
        first = self.root / "plant-pg-20261210T160000Z.tar"
        first.touch()
        self.bundle.touch()
        (self.root / "plant-pg-20261210T190000Z.tar.partial").touch()
        (self.root / "plant-20261210T190000Z.sql.gz").touch()
        now = time.time()
        os.utime(self.bundle, (now - 2, now - 2))
        os.utime(first, (now - 20, now - 20))
        result = self.invoke("select", self.root)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["file"], FILE)

    def test_select_rejects_stale_backup(self):
        self.bundle.touch()
        old = time.time() - (26 * 3600 + 60)
        os.utime(self.bundle, (old, old))
        result = self.invoke("select", self.root)
        self.assertEqual(result.returncode, 1)
        self.assertIn("26 jam", result.stderr)

    def test_verify_accepts_filesystem_and_s3_bundles(self):
        for storage in ("fs", "s3"):
            with self.subTest(storage=storage):
                make_backup(self.bundle, storage=storage)
                result = json.loads(self.verify(0).stdout)
                self.assertEqual(result["storage"], storage)
                self.assertEqual(result["databases"], 5)

    def test_verify_rejects_changed_dump_bytes(self):
        make_backup(self.bundle)
        with tarfile.open(self.bundle, "r:") as archive:
            offset = archive.getmember("plant_drawings.dump").offset_data + 5
        with self.bundle.open("r+b") as output:
            output.seek(offset)
            output.write(b"!")
        self.assertIn("Checksum", self.verify(1).stderr)

    def test_verify_rejects_missing_tar_terminator(self):
        make_backup(self.bundle)
        with tarfile.open(self.bundle, "r:") as archive:
            hashes = archive.getmember("SHA256SUMS")
            blocks = (hashes.size + tarfile.BLOCKSIZE - 1) // tarfile.BLOCKSIZE
            hashes_end = hashes.offset_data + blocks * tarfile.BLOCKSIZE
        with self.bundle.open("r+b") as output:
            output.truncate(hashes_end)
        self.assertIn("terpotong", self.verify(1).stderr)

    def test_verify_rejects_missing_duplicate_unknown_and_link_members(self):
        for modifiers in ({"missing": DUMPS[0]}, {"extra": True}, {"duplicate": True}, {"link": True}):
            with self.subTest(modifiers=modifiers):
                make_backup(self.bundle, **modifiers)
                self.verify(1)


if __name__ == "__main__":
    unittest.main()
