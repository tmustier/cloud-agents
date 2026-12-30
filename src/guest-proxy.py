#!/usr/bin/env python3
import asyncio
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


class Response:
    def __init__(self, writer, method):
        self.writer = writer
        self.started = False
        self.body = method != 'HEAD'

    def receive(self, kind, data):
        if kind == b'H':
            head = json.loads(data)
            status = head['status']
            self.body = self.body and status not in (204, 205, 304)
            headers = ''.join(f'{k}: {v}\r\n' for k, v in head['headers'])
            if self.body:
                headers += 'Transfer-Encoding: chunked\r\n'
            self.writer.write(f'HTTP/1.1 {status} \r\n{headers}Connection: close\r\n\r\n'.encode('latin1'))
            self.started = True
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
        requests[number] = Response(writer, method)
        # Chrome's background services can omit both Sec-Fetch-Site and Origin.
        if browser and 'Sec-Fetch-Site' not in headers:
            headers['Sec-Fetch-Site'] = 'none'
        request = dict(url=url, method=method, headers=headers.items(), body=bool(length or encoding))
        await send(number, b'Q', json.dumps(request).encode())
        await upload(reader, number, length, bool(encoding))
        await reader.read(1)
    except (OSError, EOFError, asyncio.LimitOverrunError, http.client.HTTPException,
            subprocess.CalledProcessError, ValueError):
        if number not in requests and not writer.is_closing():
            writer.write(b'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    finally:
        writer.close()
        if requests.pop(number, None):
            await send(number, b'X')


async def replies(reader):
    while True:
        try:
            length, number, kind = struct.unpack('!IIc', await reader.readexactly(9))
            data = await reader.readexactly(length - 5)
        except asyncio.IncompleteReadError:
            return
        response = requests.get(number)
        if response:
            try:
                response.receive(kind, data)
                await response.writer.drain()
            except (OSError, UnicodeError):
                response.writer.close()
            if kind in (b'E', b'X'):
                requests.pop(number, None)
                response.writer.close()


async def main():
    global output
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout.buffer)
    output = asyncio.StreamWriter(transport, protocol, None, loop)
    with take_over():
        ensure_ca()
        # agent-default (not a user rule): 2026-12-30 — adjacent loopback port for browser traffic.
        async with (await asyncio.start_server(proxy, '127.0.0.1', 18443),
                    await asyncio.start_server(functools.partial(proxy, browser=True), '127.0.0.1', 18444)):
            await send(0, b'Y')
            await replies(reader)


if __name__ == '__main__':
    asyncio.run(main())
