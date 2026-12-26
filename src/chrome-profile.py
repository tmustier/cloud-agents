import contextlib
import os
import pathlib
import shutil
import sqlite3
import sys
import tarfile
import tempfile


DATABASES = {"Cookies", "Login Data"}
STORES = {"IndexedDB", "Local Storage", "WebStorage", "File System"}


def database(source, target):
    # Chrome's exclusive lock on Login Data makes SQLite's online backup wait until Chrome exits.
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = pathlib.Path(tmp) / source.name
        before = source.stat().st_mtime_ns
        for suffix in ("", "-journal", "-wal"):
            file = source.with_name(source.name + suffix)
            if file.is_file() and not file.is_symlink():
                shutil.copyfile(file, snapshot.with_name(snapshot.name + suffix))
        if before != source.stat().st_mtime_ns:
            raise RuntimeError("Chrome was writing to the database")
        with (contextlib.closing(sqlite3.connect(snapshot)) as saved,
              contextlib.closing(sqlite3.connect(target)) as copy):
            if saved.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise RuntimeError("Inconsistent Chrome database")
            saved.backup(copy)
            if source.name == "Cookies":
                copy.execute("PRAGMA secure_delete = ON")
                copy.execute("""DELETE FROM cookies WHERE lower(name) GLOB 'cf_authorization*'
                             OR lower(name) GLOB 'cf_appsession*'
                             OR lower(host_key) LIKE '%.cloudflareaccess.com'""")
                copy.commit()
                copy.execute("VACUUM")


def save(folder, output):
    if not (folder / "Cookies").is_file():
        return 0
    with tempfile.TemporaryDirectory() as tmp, tarfile.open(output, "w:gz", compresslevel=1) as archive:
        for name in DATABASES:
            path = folder / name
            if not path.is_file() or path.is_symlink():
                continue
            target = pathlib.Path(tmp) / name
            database(path, target)
            archive.add(target, name)
        for name in STORES:
            root = folder / name
            if root.is_symlink():
                continue
            for path in root.rglob("*"):
                if path.is_file() and not path.is_symlink() and path.name != "LOCK":
                    archive.add(path, path.relative_to(folder), recursive=False)
    return output.stat().st_size


def restore(folder, source):
    folder.mkdir(parents=True, exist_ok=True)
    # Chrome discards session cookies on startup without this preference, even with --restore-last-session.
    (folder / "Preferences").write_text('{"session":{"restore_on_startup":1}}')
    if source is None:
        return
    with tarfile.open(fileobj=source, mode="r|gz") as archive:
        for member in archive:
            path = pathlib.PurePosixPath(member.name)
            if (not member.isfile() or not path.parts or ".." in path.parts or
                    (member.name not in DATABASES and path.parts[0] not in STORES)):
                raise ValueError("Unexpected profile file")
            target = folder / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as data, target.open("xb") as file:
                shutil.copyfileobj(data, file)


if __name__ == "__main__":
    os.umask(0o077)
    profile = pathlib.Path(sys.argv[2]) / "Default"
    if sys.argv[1] == "save":
        print(save(profile, pathlib.Path(sys.argv[3])))
    else:
        restore(profile, sys.stdin.buffer if sys.argv[1] == "restore" else None)
