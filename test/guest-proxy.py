#!/usr/bin/env python3
"""Run with python3 test/guest-proxy.py; requires curl, Git and OpenSSL. Pass the unpacked browser directory to exercise the launchers too."""
import concurrent.futures
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import socket
import ssl
import threading
from urllib.parse import urlsplit


repo = Path(__file__).resolve().parents[1]
source = (repo / 'src/guest-proxy.py').read_text()


def start():
    process = subprocess.Popen([sys.executable, '-I', '-c', source], stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, cwd=root, pass_fds=(sock.fileno(), browser_sock.fileno()))
    assert process.stdout.read(9) == struct.pack('!IIc', 5, 0, b'Y')
    return process


def run(*args, data=None, env=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, check=True, cwd=root,
                          env=env or client, timeout=20).stdout


def send(number, kind, data=b''):
    with sending:
        process.stdin.write(struct.pack('!IIc', len(data) + 5, number, kind) + data)
        process.stdin.flush()


def pour(number):
    """A body that keeps coming after its client has gone, as an upstream's does until the relay hears of it."""
    gone.wait()
    burst = struct.pack('!IIc', 1005, number, b'D') + b'x' * 1000
    for _ in range(200):
        with sending:
            process.stdin.write(burst)
            process.stdin.flush()


def worker():
    global endless
    pending = {}
    while header := process.stdout.read(9):
        length, number, kind = struct.unpack('!IIc', header)
        payload = process.stdout.read(length - 5)
        if kind == b'Q':
            pending[number] = json.loads(payload), bytearray()
        elif kind == b'T':
            assert payload == 'héllo'.encode()
            send(number, b'T', payload)
        elif kind == b'B':
            assert payload == bytes(range(256)) * 2048
            send(number, b'b', payload[:262144])
            send(number, b'B', payload[262144:])
            send(number, b'C', struct.pack('!H', 1000) + b'done')
        elif kind == b'C':
            assert payload[:2] == struct.pack('!H', 1000)
        elif kind == b'D':
            assert len(payload) <= 256 * 1024
            pending[number][1].extend(payload)
        elif kind == b'X':
            pending.pop(number, None)
            if number == endless:
                stopped.set()
        else:
            assert kind == b'E'
            request, body = pending.pop(number)
            target = urlsplit(request['url'])
            headers = [['Set-Cookie', 'x=1'], ['Set-Cookie', 'y=2']]
            if target.path == '/socket':
                assert ('authorization', 'Bearer test') in [(k.lower(), v) for k, v in request['headers']]
                send(number, b'H', json.dumps(dict(status=101, headers=[])).encode())
                continue
            if running_browser:
                assert any(k.lower() == 'sec-fetch-site' for k, _ in request['headers'])
                headers = [['Content-Type', 'text/html']]
                body = f'<title>{target.hostname}</title>'.encode()
            elif target.path == '/browser':
                body = json.dumps([v for k, v in request['headers'] if k.lower() == 'sec-fetch-site']).encode()
            elif target.path.startswith('/repo.git/'):
                env = dict(client, GIT_PROJECT_ROOT=root, GIT_HTTP_EXPORT_ALL='1',
                           PATH_INFO=target.path, REQUEST_METHOD=request['method'],
                           CONTENT_TYPE=dict(request['headers']).get('Content-Type', ''),
                           CONTENT_LENGTH=str(len(body)), QUERY_STRING=target.query)
                raw = run('git', 'http-backend', data=body, env=env)
                fields, body = raw.split(b'\r\n\r\n', 1)
                headers = [line.split(': ', 1) for line in fields.decode().splitlines()]
            elif target.path == '/echo':
                assert request['body'] and request['method'] == 'POST'
                assert [v for k, v in request['headers'] if k == 'X-Test'] == ['a', 'b']
                assert dict(request['headers'])['Transfer-Encoding'] == 'chunked'
            elif target.path == '/fixed':
                assert request['body'] and int(dict(request['headers'])['Content-Length']) == len(body)
            elif target.path == '/fail':
                send(number, b'X')
                continue
            elif target.path == '/endless':
                endless = number
                send(number, b'H', json.dumps(dict(status=200, headers=[])).encode())
                threading.Thread(target=pour, args=(number,)).start()
                continue
            else:
                assert not request['body'] and not body
                body = request['url'].encode()
            send(number, b'H', json.dumps(dict(status=200, headers=headers)).encode())
            for offset in range(0, len(body), 65536):
                send(number, b'D', body[offset:offset + 65536])
            send(number, b'E')
    assert not pending


def browser_smoke(runtime):
    local = Path(root)
    for name in ['google-chrome', 'agent-browser']:
        launcher = (repo / 'scripts/guest-browser' / name).read_text()
        for old, new in [('/usr/local/libexec/ensure-guest-browser', 'true'),
                         ('/opt/remote-browser', str(runtime)), ('/usr/bin/google-chrome', str(local / 'google-chrome')),
                         ('/etc/cloudflare/certs/cloudflare-containers-ca.crt', str(ca)), ('18444', str(browser_port))]:
            launcher = launcher.replace(old, new)
        (local / name).write_text(launcher)
        (local / name).chmod(0o755)
    client.update(CHROME_PATH=str(local / 'google-chrome'), HTTP_PROXY=proxy, HTTPS_PROXY=proxy,
                  NO_PROXY='localhost,127.0.0.1,::1', NODE_USE_ENV_PROXY='1', NODE_EXTRA_CA_CERTS=str(ca))
    run('node', '--input-type=module', '-e', f"""
        import {{ createServer }} from 'node:http';
        import {{ openInChrome, closeChrome }} from '{repo.as_uri()}/test/chrome.ts';
        const server = createServer((_, res) => res.end('<title>loopback</title>'));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        try {{
            const page = await openInChrome(`http://keys.localhost:${{server.address().port}}`, {{width: 400, height: 600}});
            const title = await page.run(`new Promise(resolve => document.readyState === 'complete' ?
                resolve(document.title) : addEventListener('load', () => resolve(document.title)))`);
            if (title.value !== 'loopback') throw new Error(`Expected local page, got ${{title.value}}`);
        }} finally {{ await closeChrome(); server.close(); }}
    """)
    cli = local / 'agent-browser'
    try:
        run(cli, 'open', 'https://two.test/')
        assert run(cli, 'get', 'title').strip() == b'two.test'
        run(cli, 'screenshot', 'page.png')
        assert (local / 'page.png').read_bytes().startswith(b'\x89PNG')
    finally:
        run(cli, 'close')


running_browser = False
endless = None
sending = threading.Lock()
gone = threading.Event()
stopped = threading.Event()
with tempfile.TemporaryDirectory() as root:
    ca = Path(root) / 'certs/ca.crt'
    with socket.socket() as sock, socket.socket() as browser_sock:
        sock.bind(('127.0.0.1', 0))
        browser_sock.bind(('127.0.0.1', 0))
        proxy = f'http://127.0.0.1:{sock.getsockname()[1]}'
        browser_port = browser_sock.getsockname()[1]
        source = 'import socket\n' + source
        # As with real ports, the first tries find them still held by the proxy that is ending.
        source = source.replace("return await asyncio.start_server(handler, '127.0.0.1', port)", """if not hasattr(listen, 'tried'):
                listen.tried = True
                raise OSError(errno.EADDRINUSE, 'address already in use')
            return await asyncio.start_server(handler, sock=socket.socket(fileno=port))""")
        for old, new in [('/etc/cloudflare/certs/cloudflare-containers-ca.crt', str(ca)),
                         ('/var/lib/guest-proxy', root + '/private'),
                         ('proxy, 18443', f'proxy, {sock.fileno()}'),
                         ('browser=True), 18444', f'browser=True), {browser_sock.fileno()}')]:
            assert source.count(old) == 1
            source = source.replace(old, new)
        stale = start()
        original = ca.read_bytes()
        process = start()
    client = dict(PATH=os.environ['PATH'], HOME=root, CURL_CA_BUNDLE=str(ca), GIT_SSL_CAINFO=str(ca),
                  http_proxy=proxy, https_proxy=proxy, GIT_CONFIG_NOSYSTEM='1')
    assert stale.wait(timeout=5) < 0 and ca.read_bytes() == original
    assert (Path(root) / 'private/ca.key').stat().st_mode & 0o077 == 0
    with concurrent.futures.ThreadPoolExecutor() as pool:
        tunnel = pool.submit(worker)
        try:
            run('node', '--input-type=module', '-e', """
                import assert from 'node:assert/strict';
                const ws = new WebSocket('wss://two.test/socket', {headers:{authorization:'Bearer test'}});
                ws.binaryType = 'arraybuffer';
                const binary = Uint8Array.from({length:524288}, (_, i) => i % 256);
                const replies = [];
                ws.onopen = () => { ws.send('héllo'); ws.send(binary); };
                ws.onmessage = ({data}) => replies.push(typeof data === 'string' ? data : new Uint8Array(data));
                const close = await new Promise((resolve, reject) => { ws.onclose = resolve; ws.onerror = reject; });
                assert.equal(close.code, 1000);
                assert.equal(close.reason, 'done');
                assert.deepEqual(replies, ['héllo', binary]);
            """, env=dict(client, HTTPS_PROXY=proxy, NODE_USE_ENV_PROXY='1', NODE_EXTRA_CA_CERTS=str(ca)))
            browser = ['curl', '-fsS', '--proxy', f'http://127.0.0.1:{browser_port}']
            for site in ['http://one.test/browser', 'https://two.test/browser']:
                assert json.loads(run('curl', '-fsS', site)) == []
                assert json.loads(run(*browser, site)) == ['none']
                assert json.loads(run(*browser, '-H', 'sec-fetch-site: cross-site', site)) == ['cross-site']
            urls = ['http://one.test/a', 'https://two.test:8443/b?foo=bar', 'https://127.0.0.2/c']
            calls = [pool.submit(run, 'curl', '-fsS', url) for url in urls]
            for url, call in zip(urls, calls):
                assert call.result().decode().replace(':443/', '/') == url
            data = os.urandom(1024 * 1024)
            reply = run('curl', '-fsiS', '-H', 'Transfer-Encoding: chunked', '-H', 'X-Test: a',
                        '-H', 'X-Test: b', '-H', 'Expect: 100-continue', '--data-binary', '@-',
                        'https://two.test/echo', data=data)
            assert reply.endswith(data) and reply.count(b'Set-Cookie:') == 2
            assert run('curl', '-fsS', '--data-binary', '@-', 'http://one.test/fixed', data=data) == data
            form = run('curl', '-fsS', '-F', 'file=@-;filename=a', 'http://one.test/fixed', data=data)
            assert data in form and b'filename="a"' in form
            assert run('curl', '-sS', '-w', '%{http_code}', 'http://one.test/fail') == b'502'
            run('git', 'init', '-q', '--bare', 'repo.git')
            run('git', '--git-dir=repo.git', 'config', 'http.receivepack', 'true')
            run('git', 'init', '-q', 'work')
            (Path(root) / 'work/file').write_bytes(data)
            run('git', '-C', 'work', 'add', 'file')
            run('git', '-C', 'work', '-c', 'user.name=test', '-c', 'user.email=test@example.org',
                'commit', '-qm', 'test')
            run('git', '-C', 'work', '-c', 'http.postBuffer=65536', 'push', '-q',
                'https://git.test/repo.git', 'HEAD:refs/heads/test')
            run('git', 'clone', '-qb', 'test', 'https://git.test/repo.git', 'copy')
            assert (Path(root) / 'copy/file').read_bytes() == data
            dropped = socket.create_connection(('127.0.0.1', urlsplit(proxy).port))
            dropped.sendall(b'CONNECT two.test:443 HTTP/1.1\r\nHost: two.test:443\r\n\r\n')
            assert dropped.recv(4096).startswith(b'HTTP/1.1 200')
            trust = ssl.create_default_context(cafile=str(ca))
            trust.verify_flags &= ~ssl.VERIFY_X509_STRICT
            download = trust.wrap_socket(dropped, server_hostname='two.test')
            download.sendall(b'GET /endless HTTP/1.1\r\nHost: two.test\r\n\r\n')
            assert download.recv(4096).startswith(b'HTTP/1.1 200')
            download.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
            download.close()
            gone.set()
            stopped.wait(timeout=20)
            assert run('curl', '-fsS', 'http://one.test/after') == b'http://one.test/after'
            if len(sys.argv) > 1:
                running_browser = True
                browser_smoke(Path(sys.argv[1]).resolve())
        finally:
            process.stdin.close()
            assert process.wait(timeout=5) == 0
            tunnel.result()
