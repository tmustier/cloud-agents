"""Fetches a file in ranges, several at once, from the host that answers this machine alone."""

import http.client
import os
import ssl
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# agent-default (not a user rule): 2027-01-01 — eight ranges at once; the same as in the measurements of docs/machines-design.md.
LANES = 8
RANGE = 1 << 24
# agent-default (not a user rule): 2027-01-01 — seconds between tries: a paused E2B machine's proxy was gone for 5 to 20 s.
WAITS = (1, 3, 9, 15)


def fetch(url, size, path, ca):
    trust = ssl.create_default_context(cafile=ca)
    target = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.ftruncate(target, size)

    def part(start):
        end = min(start + RANGE, size)
        request = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end - 1}"})
        for wait in (*WAITS, None):
            try:
                at = start
                with urllib.request.urlopen(request, timeout=60, context=trust) as answer:
                    if answer.status != 206:
                        raise OSError(f"answered {answer.status} instead of a range")
                    while block := answer.read(1 << 20):
                        os.pwrite(target, block, at)
                        at += len(block)
                if at != end:
                    raise OSError(f"got {at - start} bytes of {end - start}")
                return
            except (OSError, http.client.HTTPException):
                if wait is None:
                    raise
                time.sleep(wait)

    with ThreadPoolExecutor(LANES) as lanes:
        list(lanes.map(part, range(0, size, RANGE)))
    os.close(target)


fetch(sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4])
