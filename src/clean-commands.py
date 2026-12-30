import fcntl
import os
import shutil
import sys
import time


root, keep_seconds = sys.argv[1:]
cutoff = time.time() - int(keep_seconds)
with os.scandir(root) as commands:
    for command in commands:
        if not command.is_dir(follow_symlinks=False):
            continue
        try:
            if os.stat(f'{command.path}/pid').st_mtime >= cutoff:
                continue
            with open(f'{command.path}/lock', 'rb') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                try:
                    if os.stat(f'{command.path}/exit').st_mtime >= cutoff:
                        continue
                except FileNotFoundError:
                    pass
                shutil.rmtree(command.path)
        except (FileNotFoundError, BlockingIOError):
            continue
