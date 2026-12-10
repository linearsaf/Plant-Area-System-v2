#!/usr/bin/env python3
"""Select a recent PostgreSQL backup or verify its members without extracting them."""

import argparse
import hashlib
import json
import os
import re
import stat
import tarfile
import time
from pathlib import Path


BUNDLE_NAME = re.compile(r"plant-pg-[0-9]{8}T[0-9]{6}Z\.tar")
DUMPS = ("plant_auth.dump", "plant_bag_filter.dump", "plant_consumables.dump", "plant_drawings.dump", "plant_compressed_air.dump")
DRAWINGS = "drawings-files.tar.gz"
HASHES = "SHA256SUMS"
BASE_MEMBERS = ("manifest", *DUMPS)
MANIFESTS = {b"format=2\nstorage=fs\n": "fs", b"format=2\nstorage=s3\n": "s3"}
CHUNK_SIZE = 1024 * 1024


class InvalidBundle(ValueError):
    pass


def select_backup(directory: Path):
    newest = None
    for path in directory.iterdir():
        if not BUNDLE_NAME.fullmatch(path.name):
            continue
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        candidate = (info.st_mtime_ns, path.name)
        if newest is None or candidate > newest:
            newest = candidate
    if newest is None:
        raise InvalidBundle("Paket backup PostgreSQL tidak ditemukan.")
    modified_ns, name = newest
    age_hours = (time.time_ns() - modified_ns) / (3600 * 10**9)
    if age_hours > 26:
        raise InvalidBundle("Paket backup PostgreSQL terbaru berumur lebih dari 26 jam.")
    return {"file": name, "path": str(directory / name), "ageHours": round(age_hours, 2)}


def verify_backup(path: Path):
    if not BUNDLE_NAME.fullmatch(path.name) or not stat.S_ISREG(path.lstat().st_mode):
        raise InvalidBundle("Pilih paket plant-pg-YYYYMMDDTHHMMSSZ.tar yang sudah dipublikasikan.")

    with path.open("rb") as source, tarfile.open(fileobj=source, mode="r:") as archive:
        size = os.fstat(source.fileno()).st_size
        allowed = {*BASE_MEMBERS, DRAWINGS, HASHES}
        indexed = {}
        for member in archive:
            if (
                member.name not in allowed
                or member.name in indexed
                or not member.isfile()
                or member.sparse is not None
                or member.size <= 0
            ):
                raise InvalidBundle("Struktur paket backup PostgreSQL tidak sesuai.")
            indexed[member.name] = member

        manifest = indexed.get("manifest")
        if manifest is None or manifest.size not in {len(text) for text in MANIFESTS}:
            raise InvalidBundle("Manifest paket backup tidak sesuai.")
        with archive.extractfile(manifest) as payload:
            storage = MANIFESTS.get(payload.read())
        names = BASE_MEMBERS + ((DRAWINGS,) if storage == "fs" else ())
        if storage is None or set(indexed) != {*names, HASHES}:
            raise InvalidBundle("Manifest dan anggota paket backup tidak sesuai.")

        # An indexed TAR reader can accept EOF after its last member. Require the full TAR terminator.
        block = tarfile.BLOCKSIZE
        end = max(
            member.offset_data + ((member.size + block - 1) // block) * block
            for member in indexed.values()
        )
        source.seek(end)
        if size % block or size - end < 2 * block:
            raise InvalidBundle("Paket backup PostgreSQL terpotong atau memiliki trailer tidak valid.")
        for data in iter(lambda: source.read(CHUNK_SIZE), b""):
            if data.strip(b"\0"):
                raise InvalidBundle("Trailer paket backup PostgreSQL tidak valid.")

        lines = []
        for name in names:
            signature = b"PGDMP" if name in DUMPS else b"\x1f\x8b" if name == DRAWINGS else b""
            with archive.extractfile(indexed[name]) as payload:
                header = payload.read(len(signature))
                if header != signature:
                    raise InvalidBundle("Format dump atau arsip Drawing tidak sesuai.")
                digest = hashlib.sha256(header)
                for data in iter(lambda: payload.read(CHUNK_SIZE), b""):
                    digest.update(data)
            lines.append(f"{digest.hexdigest()}  {name}\n")
        expected = "".join(lines).encode("ascii")
        if indexed[HASHES].size != len(expected):
            raise InvalidBundle("Checksum anggota paket backup berbeda.")
        with archive.extractfile(indexed[HASHES]) as payload:
            if payload.read() != expected:
                raise InvalidBundle("Checksum anggota paket backup berbeda.")
    return {"file": path.name, "storage": storage, "databases": len(DUMPS), "bytes": size}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("select", help="Pilih paket terbaru dari direktori backup.").add_argument("path", type=Path)
    commands.add_parser("verify", help="Verifikasi isi satu paket backup.").add_argument("path", type=Path)
    args = parser.parse_args()
    try:
        result = select_backup(args.path) if args.action == "select" else verify_backup(args.path)
    except InvalidBundle as error:
        parser.exit(1, f"{error}\n")
    except (OSError, tarfile.TarError):
        parser.exit(1, "Paket atau direktori backup PostgreSQL tidak dapat dibaca.\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
