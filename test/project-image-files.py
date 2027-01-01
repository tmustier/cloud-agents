"""Fetches through src/project-image-files.py from a server that breaks off, refuses a range or answers with everything."""

import contextlib
import http.server
import os
import pathlib
import ssl
import subprocess
import sys
import tempfile
import threading

SOURCE = pathlib.Path(__file__).parent.parent / "src" / "project-image-files.py"
DATA = os.urandom((1 << 24) * 2 + 12345)
asked = {}


class Server(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        first, last = (int(n) for n in self.headers["Range"].removeprefix("bytes=").split("-"))
        tries = asked[(self.path, first)] = asked.get((self.path, first), 0) + 1
        part = DATA[first : last + 1]
        if self.path == "/whole" or (first == 0 and tries == 1):
            self.send_response(200)
            self.send_header("content-length", str(len(DATA)))
            self.end_headers()
            with contextlib.suppress(ConnectionError):
                self.wfile.write(DATA)
            return
        self.send_response(206)
        self.send_header("content-length", str(len(part)))
        self.end_headers()
        self.wfile.write(part[: len(part) // 2] if tries == 1 else part)

    def log_message(self, *_):
        pass


with tempfile.TemporaryDirectory() as folder:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    target = os.path.join(folder, "image")
    script = SOURCE.read_text().replace("WAITS = (1, 3, 9, 15)", "WAITS = (0, 0)")
    ca = ssl.get_default_verify_paths().cafile or "/etc/ssl/certs/ca-certificates.crt"

    def fetch(path):
        url = f"http://127.0.0.1:{server.server_port}{path}"
        env = {**os.environ, "no_proxy": "127.0.0.1"}
        return subprocess.run([sys.executable, "-c", script, url, str(len(DATA)), target, ca], env=env, capture_output=True)

    done = fetch("/image")
    assert done.returncode == 0, done.stderr.decode()
    assert pathlib.Path(target).read_bytes() == DATA
    assert fetch("/whole").returncode != 0
print("ok")
