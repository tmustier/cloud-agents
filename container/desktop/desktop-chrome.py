import os
from pathlib import Path
import select
import signal
import sys


def owner(profile):
    # Linux Chrome's SingletonLock is a symlink to hostname-pid. A restored lock can name a reused PID.
    lock = profile / 'SingletonLock'
    if not lock.is_symlink():
        return None
    number = os.readlink(lock).rpartition('-')[2]
    if not number.isdecimal() or not 0 < int(number) < 2**31:
        return None
    process = Path('/proc') / number
    handle = os.pidfd_open(int(number))
    if Path(os.readlink(process / 'exe')).name != 'chrome':
        return None
    # Chrome rewrites argv as one space-separated process title after startup.
    args = (process / 'cmdline').read_bytes().replace(b'\0', b' ').split()
    if (os.fsencode(f'--user-data-dir={profile}') not in args or
            b'--remote-debugging-port=9222' not in args or any(a.startswith(b'--type=') for a in args)):
        return None
    return process, handle


def listening(process):
    # A different Chrome can already be listening on the port agent-browser connects to.
    with open('/proc/net/tcp') as sockets:
        for fields in map(str.split, sockets):
            if fields[1] == f'0100007F:{9222:04X}' and fields[3] == '0A':
                for fd in (process / 'fd').iterdir():
                    try:
                        if os.readlink(fd) == f'socket:[{fields[9]}]':
                            return True
                    except FileNotFoundError:
                        continue
    return False


def main(action, profile):
    try:
        found = owner(profile)
        if found:
            process, handle = found
            if action == 'ready':
                return 0 if listening(process) else 1
            if action == 'close':
                signal.pidfd_send_signal(handle, signal.SIGTERM)
                stopped = select.poll()
                stopped.register(handle, select.POLLIN)
                stopped.poll()
            elif action == 'status':
                print('running')
            return 0
    except (ProcessLookupError, FileNotFoundError):
        pass
    if action == 'status':
        print('stopped')
    return 1 if action == 'ready' else 0


sys.exit(main(sys.argv[1], Path(sys.argv[2])))
