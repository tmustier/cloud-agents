"""Run on a fresh desktop. Set AGENT_BROWSER to test a checkout and PROOF to save screenshots."""
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading
import time
import urllib.request


class Hotel(BaseHTTPRequestHandler):
    def do_GET(self):
        hotel = self.path[1:]
        if hotel not in ('Juniper', 'Coral'):
            self.send_error(404)
            return
        color, price = ('#10665d', 125) if hotel == 'Juniper' else ('#ae413b', 245)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(f'''<title>{hotel}</title><style>
            body {{ background:{color};color:white;font:64px sans-serif;margin:0;
                   display:grid;place-content:center;text-align:center;height:100vh }}
            strong {{font-size:108px;margin:22px}}</style>Hotel {hotel}<strong>£{price}</strong>'''.encode())


def browser(*args, session=None, fails=False):
    env = os.environ.copy()
    if session:
        env['AGENT_BROWSER_SESSION'] = session
    result = subprocess.run([os.getenv('AGENT_BROWSER', 'agent-browser'), *args], env=env,
                            text=True, capture_output=True, timeout=30)
    assert bool(result.returncode) == fails, (args, result.stdout, result.stderr)
    return (result.stderr if fails else result.stdout).strip()


def pages():
    with urllib.request.urlopen('http://127.0.0.1:9222/json/list') as response:
        return {t['id']: t['url'] for t in json.load(response) if t['type'] == 'page'}


def remaining(expected, *, all_closed=False):
    until = time.monotonic() + 5
    while True:
        current = pages()
        records = list(Path(sockets).rglob('*.desktop')) if all_closed else []
        if current == expected and not records:
            return
        assert time.monotonic() < until, (current, expected, records)
        time.sleep(.05)


def pair():
    def open_hotel(hotel):
        return browser('--session', hotel, 'open', root + hotel)

    hotels = ['Juniper', 'Coral']
    with ThreadPoolExecutor(2) as pool:
        print(list(pool.map(open_hotel, hotels)))
    read = [browser('--session', hotel, 'get', 'title') for hotel in hotels]
    if folder := os.getenv('PROOF'):
        for hotel in hotels:
            browser('--session', hotel, 'screenshot', str(Path(folder) / f'{hotel}.png'))
    print('Juniper, Coral read:', read)
    assert read == hotels, read


def check():
    browser('open', root + 'Juniper')
    browser('eval', 'document.cookie="shared=yes"')
    initial = pages()
    default = next(key for key, url in initial.items() if url == root + 'Juniper')
    assert browser('--session', 'tab', 'session') == 'tab'
    assert 'Invalid session name' in browser('--session', 'bad.name', 'get', 'url', fails=True)
    assert pages() == initial
    pair()
    assert len(pages()) == len(initial) + 2
    assert browser('get', 'title', '--session', 'Juniper') == 'Juniper'
    assert browser('--session=Coral', 'get', 'title') == 'Coral'
    assert 'shared=yes' in browser('eval', 'document.cookie', session='Coral')
    assert browser('--session', 'Juniper', 'get', 'title', session='Coral') == 'Juniper'
    assert browser('--session', 'default', 'get', 'url') == root + 'Juniper'
    coral = next(key for key, url in pages().items() if url == root + 'Coral')
    assert 'tab_locked' in browser('--session', 'Juniper', 'tab', coral, fails=True)
    browser('--session', 'Juniper', 'tab', 'new', root + 'Coral')
    browser('--session', 'Juniper', 'tab', default)
    browser('--session', 'Juniper', 'close')
    remaining({**initial, coral: root + 'Coral'})
    assert browser('get', 'url', session='Coral') == root + 'Coral'
    browser('--session', 'Coral', 'tab', default)
    info = json.loads(browser('--session', 'Coral', 'session', 'info', '--json'))['data']
    os.kill(info['pid'], signal.SIGKILL)
    browser('--session', 'Coral', 'open', root + 'Coral')
    assert pages().get(default) == root + 'Juniper', pages()
    assert browser('get', 'url') == root + 'Juniper', pages()
    assert browser('get', 'url', session='Coral') == root + 'Coral'
    browser('--session', 'Coral', 'close')
    remaining(initial)
    browser('--session', 'short', '--idle-timeout', '1s', 'open', root + 'Coral')
    remaining(initial)
    browser('--session', 'short', 'tab', 'new', root + 'Coral')
    browser('--session', 'short', 'tab', 'close')
    assert 'tab_gone' in browser('--session', 'short', 'get', 'url', fails=True)
    browser('--session', 'short', 'tab', 'new', root + 'Juniper')
    browser('--session', '短', '--namespace', 'other', 'open', root + 'Coral')
    browser('--namespace', 'other', 'close', '--all')
    browser('close', '--all')
    remaining(initial, all_closed=True)
    print('Session tabs, shared cookie, switching, daemon kill, idle, close and close --all passed')


with tempfile.TemporaryDirectory() as sockets, ThreadingHTTPServer(('127.0.0.1', 0), Hotel) as server:
    os.environ['AGENT_BROWSER_SOCKET_DIR'] = sockets
    root = f'http://127.0.0.1:{server.server_port}/'
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        check()
    finally:
        browser('close', '--all')
        server.shutdown()
