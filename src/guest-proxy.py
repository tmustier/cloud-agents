#!/usr/bin/env python3
import asyncio
import base64
import errno
import hashlib
from email.errors import MultipartInvariantViolationDefect
from email.parser import HeaderParser
import fcntl
import functools
import http.client
import ipaddress
import itertools
import json
import os
from pathlib import Path
import re
import signal
import ssl
import struct
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


CERT = Path('/etc/cloudflare/certs/cloudflare-containers-ca.crt')
PRIVATE = Path('/var/lib/guest-proxy')
KEY = PRIVATE / 'ca.key'
CHUNK = 256 * 1024
# agent-default (not a user rule): 2027-01-01 — what may be on its way to the relay unacknowledged before senders wait,
# how long they wait, and what is kept after that. Sailbox's output has stood still for 20 to 40 seconds at a time.
WINDOW = 32 * 1024 * 1024
WAIT_SECONDS = 60
KEEP = 64 * 1024 * 1024
ids = itertools.count(1)
requests = {}


def take_over():
    PRIVATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = (PRIVATE / 'pid').open('a+')
    try:
        fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.seek(0)
        try:
            os.kill(int(lock.read()), signal.SIGTERM)
        except ProcessLookupError:
            pass
        fcntl.lockf(lock, fcntl.LOCK_EX)
    lock.truncate(0)
    lock.write(str(os.getpid()))
    lock.flush()
    return lock


def issue(cert, key, *options):
    subprocess.run(['openssl', 'req', '-x509', '-nodes', '-newkey', 'ec', '-pkeyopt',
                    'ec_paramgen_curve:P-256', '-out', cert, '-keyout', key, *options],
                   check=True, stdin=subprocess.DEVNULL, stderr=subprocess.PIPE)


def ensure_ca():
    if not KEY.exists() or not CERT.exists():
        CERT.parent.mkdir(parents=True, exist_ok=True)
        # agent-default (not a user rule): 2026-12-30 — keep the trust anchor across pauses.
        issue(PRIVATE / 'ca.crt', KEY, '-days', '3650', '-subj', '/CN=Guest proxy',
              '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0')
        CERT.write_bytes((PRIVATE / 'ca.crt').read_bytes())
        CERT.chmod(0o644)


@functools.lru_cache()
def context(host):
    try:
        name = 'IP:' + str(ipaddress.ip_address(host))
    except ValueError:
        if not re.fullmatch(r'[a-z0-9.-]+', host):
            raise ValueError('Invalid proxy host')
        name = 'DNS:' + host
    with tempfile.TemporaryDirectory(dir=PRIVATE) as directory:
        cert, key = Path(directory) / 'site.crt', Path(directory) / 'site.key'
        issue(cert, key, '-CA', CERT, '-CAkey', KEY, '-subj', '/CN=Guest proxy site',
              '-addext', 'subjectAltName=' + name, '-addext', 'basicConstraints=CA:FALSE')
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        return tls


def close_once(writer):
    # A second close() of asyncio's TLS transport drops its protocol, and the next write() raises AttributeError:
    # https://github.com/python/cpython/blob/v3.11.6/Lib/asyncio/sslproto.py#L98-L112
    if not writer.is_closing():
        writer.close()


class KeptOutput:
    """
    Keeps what it writes until the relay has it, as the provider can lose output on the way. While its connection is
    interrupted it takes all that is written and drops most of it, so writers wait once enough is unacknowledged.
    """

    def __init__(self, writer):
        self.writer = writer
        self.kept = bytearray()
        self.start = 0
        self.overdue = False
        self.room = asyncio.Event()
        self.room.set()
        self.close = writer.close

    def write(self, data):
        self.kept += data
        self.forget(self.start + len(self.kept) - KEEP)
        if len(self.kept) > WINDOW and not self.overdue:
            self.room.clear()
        self.writer.write(data)

    async def drain(self):
        await self.writer.drain()
        try:
            await asyncio.wait_for(self.room.wait(), WAIT_SECONDS)
        except asyncio.TimeoutError:
            # An acknowledgement waits behind a response that its client doesn't read, perhaps until it has sent all.
            self.overdue = True
            self.room.set()

    def forget(self, until):
        if until > self.start:
            del self.kept[:until - self.start]
            self.start = until

    def acknowledge(self, until):
        self.forget(until)
        self.overdue = False
        if len(self.kept) <= WINDOW:
            self.room.set()

    def resend(self, start, mark):
        if not self.start <= start <= self.start + len(self.kept):
            sys.exit(f'Cannot send again from byte {start}: kept from {self.start}')
        self.writer.write(mark + self.kept[start - self.start:])


async def send(number, kind, data=b''):
    output.write(struct.pack('!IIc', 5 + len(data), number, kind) + data)
    await output.drain()


async def read_request(reader):
    raw = await reader.readuntil(b'\r\n\r\n')
    line, fields = raw.split(b'\r\n', 1)
    method, target, _ = line.decode('ascii').split()
    headers = HeaderParser(http.client.HTTPMessage).parsestr(fields.decode('iso-8859-1'))
    # Python's email parser reports this for every multipart type whose parts it was not given to read.
    if any(not isinstance(defect, MultipartInvariantViolationDefect) for defect in headers.defects):
        raise ValueError('Invalid request headers')
    return method, target, headers


async def upload(reader, number, length, chunked):
    while True:
        if chunked:
            size = (await reader.readline()).partition(b';')[0].strip()
            if not re.fullmatch(b'[0-9a-fA-F]+', size):
                raise ValueError('Invalid chunk size')
            length = int(size, 16)
            if not length:
                while await reader.readuntil(b'\r\n') != b'\r\n':
                    pass
                break
        while length:
            data = await reader.read(min(length, CHUNK))
            if not data:
                raise EOFError
            await send(number, b'D', data)
            length -= len(data)
        if not chunked:
            break
        if await reader.readexactly(2) != b'\r\n':
            raise ValueError('Invalid chunk ending')
    await send(number, b'E')


def ws_frame(opcode, payload, final=True):
    first = opcode | (128 if final else 0)
    size = len(payload)
    if size < 126:
        return bytes((first, size)) + payload
    if size < 65536:
        return struct.pack('!BBH', first, 126, size) + payload
    return struct.pack('!BBQ', first, 127, size) + payload


async def ws_upload(reader, writer, number):
    message = bytearray()
    kind = None
    while True:
        flags, length = await reader.readexactly(2)
        final, opcode = flags & 128, flags & 15
        if flags & 112 or not length & 128:
            raise ValueError('Expected masked WebSocket frame without extensions')
        length &= 127
        if opcode >= 8 and (not final or length > 125):
            raise ValueError('Invalid control frame')
        if length in (126, 127):
            length = int.from_bytes(await reader.readexactly(2 if length == 126 else 8), 'big')
        # Workers accepts WebSocket messages up to 32 MiB.
        if length + (len(message) if opcode < 8 else 0) > 32 * 1024 * 1024:
            raise ValueError('WebSocket message too large')
        mask = await reader.readexactly(4)
        data = bytearray(await reader.readexactly(length))
        for i, byte in enumerate(mask):
            data[i::4] = data[i::4].translate(bytes(x ^ byte for x in range(256)))
        if opcode == 8:
            await send(number, b'C', data)
            writer.write(ws_frame(8, data))
            await writer.drain()
            return
        if opcode == 9:
            writer.write(ws_frame(10, data))
            await writer.drain()
            continue
        if opcode == 10:
            continue
        if opcode in (1, 2) and kind is None:
            kind = b'T' if opcode == 1 else b'B'
        elif opcode != 0 or kind is None:
            raise ValueError('Invalid WebSocket continuation')
        message.extend(data)
        if final:
            await send(number, kind, message)
            kind = None
            message.clear()


class Response:
    def __init__(self, writer, method, key):
        self.key = key
        self.continuation = False
        self.writer = writer
        self.started = False
        self.body = method != 'HEAD'

    def receive(self, kind, data):
        if kind == b'H':
            head = json.loads(data)
            status = head['status']
            self.body = self.body and status not in (204, 205, 304)
            headers = ''.join(f'{k}: {v}\r\n' for k, v in head['headers'])
            if status == 101:
                digest = hashlib.sha1((self.key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii'))
                accept = base64.b64encode(digest.digest()).decode('ascii')
                self.writer.write(('HTTP/1.1 101 Switching Protocols\r\n' + headers +
                                   'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
                                   f'Sec-WebSocket-Accept: {accept}\r\n\r\n').encode('latin1'))
                self.started = True
                self.body = False
                return
            if self.body:
                headers += 'Transfer-Encoding: chunked\r\n'
            self.writer.write(f'HTTP/1.1 {status} \r\n{headers}Connection: close\r\n\r\n'.encode('latin1'))
            self.started = True
        elif kind in (b'T', b'B', b't', b'b', b'C'):
            opcode = {b'T': 1, b'B': 2, b'C': 8}[kind.upper()] if not self.continuation else 0
            self.continuation = kind.islower()
            self.writer.write(ws_frame(opcode, data, not self.continuation))
        elif kind == b'D' and data and self.body:
            self.writer.write(b'%x\r\n' % len(data) + data + b'\r\n')
        elif kind == b'E' and self.body:
            self.writer.write(b'0\r\n\r\n')
        elif kind == b'X' and not self.started:
            self.writer.write(b'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')


async def proxy(reader, writer, *, browser=False):
    number = next(ids)
    try:
        method, url, headers = await read_request(reader)
        if method == 'CONNECT':
            authority = urlsplit('//' + url)
            if not authority.hostname or authority.netloc != url or '@' in url or '%' in url:
                raise ValueError('Invalid CONNECT target')
            tls = await asyncio.to_thread(context, authority.hostname)
            writer.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
            await writer.start_tls(tls)
            method, path, headers = await read_request(reader)
            if not path.startswith('/'):
                raise ValueError('Invalid request path')
            url = 'https://' + url + path
        length = int(headers.get('Content-Length', '0'))
        encoding = headers.get('Transfer-Encoding', '').lower()
        if length < 0 or encoding not in ('', 'chunked'):
            raise ValueError('Invalid request framing')
        if headers.get('Expect', '').lower() == '100-continue':
            writer.write(b'HTTP/1.1 100 Continue\r\n\r\n')
        key = headers.get('Sec-WebSocket-Key', '')
        websocket = headers.get('Upgrade', '').lower() == 'websocket'
        if websocket and (not re.fullmatch('[A-Za-z0-9+/]{22}==', key) or method != 'GET' or
                          length or encoding or headers.get('Sec-WebSocket-Version') != '13'):
            raise ValueError('Invalid WebSocket handshake')
        requests[number] = Response(writer, method, key)
        # Chrome's background services can omit both Sec-Fetch-Site and Origin.
        if browser and 'Sec-Fetch-Site' not in headers:
            headers['Sec-Fetch-Site'] = 'none'
        request = dict(url=url, method=method, headers=headers.items(), body=bool(length or encoding))
        await send(number, b'Q', json.dumps(request).encode())
        await upload(reader, number, length, bool(encoding))
        if websocket:
            await ws_upload(reader, writer, number)
        else:
            await reader.read(1)
    except (OSError, EOFError, asyncio.LimitOverrunError, http.client.HTTPException,
            subprocess.CalledProcessError, ValueError):
        if number not in requests and not writer.is_closing():
            writer.write(b'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    finally:
        close_once(writer)
        if requests.pop(number, None):
            await send(number, b'X')


async def replies(reader):
    while True:
        try:
            length, number, kind = struct.unpack('!IIc', await reader.readexactly(9))
            data = await reader.readexactly(length - 5)
        except asyncio.IncompleteReadError:
            return
        if kind == b'A':
            output.acknowledge(int.from_bytes(data, 'big'))
            continue
        if kind == b'R':
            output.resend(int.from_bytes(data[:8], 'big'), data[8:])
            continue
        response = requests.get(number)
        if response:
            try:
                response.receive(kind, data)
                await response.writer.drain()
            except (OSError, UnicodeError):
                close_once(response.writer)
            if kind in (b'E', b'X'):
                requests.pop(number, None)
                close_once(response.writer)


async def listen(handler, port):
    loop = asyncio.get_running_loop()
    # agent-default (not a user rule): 2027-01-01 — a proxy that ends lets go of its lock before its ports.
    until = loop.time() + 10
    while True:
        try:
            return await asyncio.start_server(handler, '127.0.0.1', port)
        except OSError as error:
            if error.errno != errno.EADDRINUSE or loop.time() > until:
                raise
        await asyncio.sleep(0.02)


async def main():
    global output
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout.buffer)
    output = asyncio.StreamWriter(transport, protocol, None, loop)
    if sys.argv[1:] == ['keep-output']:
        output = KeptOutput(output)
    with take_over():
        ensure_ca()
        # agent-default (not a user rule): 2026-12-30 — adjacent loopback port for browser traffic.
        async with (await listen(proxy, 18443),
                    await listen(functools.partial(proxy, browser=True), 18444)):
            await send(0, b'Y')
            await replies(reader)
            output.close()


if __name__ == '__main__':
    asyncio.run(main())
