"""Keeps a workspace's larger files apart from its archive: finds them, sends their contents, and writes them back."""

import hashlib
import json
import os
import stat
import struct
import sys
import time

CHUNK = 1 << 20
CHANGED = 1
GONE = 2
# agent-default (not a user rule): 2026-12-30 — a file changed this recently may change again within the same tick of
# the clock that stamps it, so its hash is not reused.
SETTLED_NS = 2_000_000_000


def load_cache(path):
    try:
        with open(path) as cache:
            return json.load(cache)
    except (OSError, ValueError):
        return {}


def save_cache(path, cache):
    try:
        with open(path + ".tmp", "w") as out:
            json.dump(cache, out)
        os.replace(path + ".tmp", path)
    except OSError:
        pass


def known(cache, path, info):
    entry = cache.get(path)
    if (
        isinstance(entry, list)
        and len(entry) == 6
        and entry[5] is True
        and entry[:4] == [info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]
    ):
        return entry[4]
    return None


def remember(cache, path, info, digest, settled):
    cache[path] = [info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, digest, settled]


def hash_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while block := source.read(CHUNK):
            digest.update(block)
    return digest.hexdigest()


def portable(path):
    """A name the archive's exclusions and JSON both keep exactly."""
    try:
        path.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return not any(c in path for c in "\n\\")


def scan(cache_path, smallest, most):
    """Prints the larger files as JSON; reads the folders left out, one a line, on stdin."""
    pruned = {line.rstrip("\n") for line in sys.stdin if line.strip()}
    cache = load_cache(cache_path)
    begun = time.time_ns()
    found = []
    for top, dirs, files in os.walk("."):
        dirs[:] = [d for d in dirs if f"{top}/{d}" not in pruned]
        for name in files:
            path = f"{top}/{name}"
            try:
                info = os.lstat(path)
            except OSError:
                continue
            if (
                stat.S_ISREG(info.st_mode)
                and info.st_size >= smallest
                and info.st_nlink == 1
                and portable(path)
            ):
                found.append((path, info))
    found.sort(key=lambda item: -item[1].st_size)
    found = found[:most]
    kept = {}
    files = []
    for path, info in found:
        digest = known(cache, path, info)
        if digest is None:
            try:
                digest = hash_file(path)
                after = os.lstat(path)
            except OSError:
                continue
            if after.st_mtime_ns != info.st_mtime_ns or after.st_size != info.st_size:
                continue
            remember(kept, path, info, digest, info.st_ctime_ns < begun - SETTLED_NS)
        else:
            kept[path] = cache[path]
        files.append(
            [
                path,
                info.st_size,
                digest,
                stat.S_IMODE(info.st_mode),
                info.st_uid,
                info.st_gid,
                str(info.st_mtime_ns),
            ]
        )
    save_cache(cache_path, kept)
    json.dump({"files": files}, sys.stdout, separators=(",", ":"))


def send(cache_path):
    """Writes each file named on stdin as its length, its bytes, its SHA-256 and whether it changed meanwhile."""
    cache = load_cache(cache_path)
    begun = time.time_ns()
    out = sys.stdout.buffer
    for line in sys.stdin.buffer:
        path = os.fsdecode(line.rstrip(b"\n"))
        try:
            source = open(path, "rb", buffering=0)
        except OSError:
            out.write(struct.pack(">Q", 0) + bytes(32) + bytes([GONE]))
            continue
        with source:
            before = os.fstat(source.fileno())
            left = before.st_size
            out.write(struct.pack(">Q", left))
            digest = hashlib.sha256()
            flags = 0
            while left > 0:
                block = source.read(min(CHUNK, left))
                if not block:
                    block = bytes(min(CHUNK, left))
                    flags = CHANGED
                digest.update(block)
                out.write(block)
                left -= len(block)
            after = os.fstat(source.fileno())
        if (
            after.st_mtime_ns != before.st_mtime_ns
            or after.st_ctime_ns != before.st_ctime_ns
            or after.st_size != before.st_size
        ):
            flags = CHANGED
        out.write(digest.digest() + bytes([flags]))
        if flags == 0:
            remember(cache, path, after, digest.hexdigest(), after.st_ctime_ns < begun - SETTLED_NS)
    out.flush()
    save_cache(cache_path, cache)


def read_exactly(source, count):
    data = source.read(count)
    if len(data) != count:
        raise SystemExit(f"the stream ended {count - len(data)} bytes early")
    return data


def write(cache_path):
    """Reads the files' list, then their bytes in its order, and writes each where the archive left room for it."""
    source = sys.stdin.buffer
    (length,) = struct.unpack(">Q", read_exactly(source, 8))
    files = json.loads(read_exactly(source, length))
    folders = {}
    cache = {}
    for path, size, digest, mode, uid, gid, mtime in files:
        folder = os.path.dirname(path)
        if folder not in folders:
            os.makedirs(folder, exist_ok=True)
            info = os.lstat(folder)
            folders[folder] = info
            if not os.access(folder, os.W_OK | os.X_OK):
                os.chmod(folder, stat.S_IMODE(info.st_mode) | stat.S_IRWXU)
        hashed = hashlib.sha256()
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as out:
            left = size
            while left > 0:
                block = read_exactly(source, min(CHUNK, left))
                hashed.update(block)
                out.write(block)
                left -= len(block)
        if hashed.hexdigest() != digest:
            raise SystemExit(f"{path} does not have the contents it was saved with")
        # As tar does, only root keeps who owned a file.
        if os.geteuid() == 0:
            os.chown(path, uid, gid, follow_symlinks=False)
        os.chmod(path, mode)
        os.utime(path, ns=(int(mtime), int(mtime)))
        remember(cache, path, os.lstat(path), digest, True)
    if source.read(1):
        raise SystemExit("the stream has more than its files")
    for folder in sorted(folders, key=len, reverse=True):
        info = folders[folder]
        os.chmod(folder, stat.S_IMODE(info.st_mode))
        os.utime(folder, ns=(info.st_atime_ns, info.st_mtime_ns), follow_symlinks=False)
    save_cache(cache_path, cache)


if __name__ == "__main__":
    command, cache_file, *rest = sys.argv[1:]
    if command == "scan":
        scan(cache_file, int(rest[0]), int(rest[1]))
    elif command == "send":
        send(cache_file)
    elif command == "write":
        write(cache_file)
    else:
        raise SystemExit(f"unknown command {command}")
