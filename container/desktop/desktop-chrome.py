import os
import sys

PORT = 9222


def owner(profile):
    # Linux Chrome's SingletonLock is a symlink to hostname-pid. A restored lock can name a reused PID.
    lock = f'{profile}/SingletonLock'
    if not os.path.islink(lock):
        return None
    number = os.readlink(lock).rpartition('-')[2]
    if not number.isdecimal() or not 0 < int(number) < 2**31:
        return None
    process = f'/proc/{number}'
    handle = os.pidfd_open(int(number))
    if os.path.basename(os.readlink(f'{process}/exe')) != 'chrome':
        return None
    # Chrome rewrites argv as one space-separated process title after startup.
    with open(f'{process}/cmdline', 'rb') as cmdline:
        args = cmdline.read().replace(b'\0', b' ').split()
    if (os.fsencode(f'--user-data-dir={profile}') not in args or
            os.fsencode(f'--remote-debugging-port={PORT}') not in args or any(a.startswith(b'--type=') for a in args)):
        return None
    return process, handle


def listening(process):
    # A different Chrome can already be listening on the port agent-browser connects to.
    with open('/proc/net/tcp') as sockets:
        for fields in map(str.split, sockets):
            if fields[1] == f'0100007F:{PORT:04X}' and fields[3] == '0A':
                for fd in os.listdir(f'{process}/fd'):
                    try:
                        if os.readlink(f'{process}/fd/{fd}') == f'socket:[{fields[9]}]':
                            return True
                    except FileNotFoundError:
                        continue
    return False


def ask_to_close():
    import base64
    import json
    import socket
    import urllib.request

    # On SIGTERM Chrome quits as if the computer were shutting down, without waiting for its cookie store: on a busy
    # machine, 4 times out of 5 a cookie set just before was lost. Browser.close waits for it.
    local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with local.open(f'http://127.0.0.1:{PORT}/json/version', timeout=5) as reply:
        path = json.load(reply)['webSocketDebuggerUrl'].split(str(PORT), 1)[1]
    message = b'{"id":1,"method":"Browser.close"}'
    with socket.create_connection(('127.0.0.1', PORT), timeout=5) as chrome:
        chrome.sendall((f'GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nUpgrade: websocket\r\n'
                        f'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n'
                        f'Sec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\n\r\n').encode())
        answer = b''
        while b'\r\n\r\n' not in answer:
            part = chrome.recv(4096)
            if not part:
                raise ConnectionError('Chrome refused the connection')
            answer += part
        # A client's frames are masked; a mask of zeroes leaves the message as it is.
        chrome.sendall(bytes([0x81, 0x80 | len(message)]) + bytes(4) + message)
        # Chrome drops the command if its sender leaves before it has read it.
        chrome.recv(4096)


def close(process, handle):
    import contextlib
    import select
    import signal

    stopped = select.poll()
    stopped.register(handle, select.POLLIN)
    if listening(process):
        with contextlib.suppress(OSError, ValueError, KeyError):
            ask_to_close()
            # agent-default (not a user rule): 2026-12-29 — leaves the callers' 15 s time for the harder way.
            if stopped.poll(10_000):
                return
    signal.pidfd_send_signal(handle, signal.SIGTERM)
    stopped.poll()


def main(action, profile):
    try:
        found = owner(profile)
        if found:
            process, handle = found
            if action == 'ready':
                return 0 if listening(process) else 1
            if action == 'close':
                close(process, handle)
            elif action == 'status':
                print('running')
            return 0
    except (ProcessLookupError, FileNotFoundError):
        pass
    if action == 'status':
        print('stopped')
    return 1 if action == 'ready' else 0


sys.exit(main(sys.argv[1], sys.argv[2]))
