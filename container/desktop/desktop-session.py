import fcntl
import json
import os
from pathlib import Path
import resource
import select
import subprocess
import sys
import urllib.request

CLI = '/usr/local/bin/agent-browser'
CDP = 'http://127.0.0.1:9222/json/'
local = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def arguments(args):
    forwarded, identity, command = [], [], []
    it = iter(args)
    for arg in it:
        if arg == '--':
            forwarded.extend([arg, *it])
            break
        if arg.startswith('--session='):
            forwarded.extend(['--session', arg.split('=', 1)[1]])
            identity.extend(forwarded[-2:])
        elif arg in ('--session', '--namespace', '--config'):
            forwarded.extend([arg, next(it, '')])
            identity.extend(forwarded[-2:])
        else:
            forwarded.append(arg)
            command.append(arg)
    return forwarded, identity, command


def pages():
    with local.open(CDP + 'list', timeout=5) as response:
        return {t['id'] for t in json.load(response) if t['type'] == 'page'}


def daemon(pidfile):
    try:
        pid = int(pidfile.read_text())
        if os.path.samefile(f'/proc/{pid}/exe', CLI):
            return pid
    except (FileNotFoundError, ProcessLookupError, ValueError):
        pass
    return None


def cleanup(binding, record, owned):
    # agent-browser 0.45.1 releases the pin on close, but keeps both the target and its binding.
    binding.unlink(missing_ok=True)
    if owned:
        try:
            for target in owned & pages():
                with local.open(CDP + 'close/' + target, timeout=5):
                    pass
        except OSError as error:
            print(f'Could not close desktop session tabs: {error}', file=sys.stderr)
    record.unlink(missing_ok=True)


def watch(pid, lock, binding, record):
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        cleanup(binding, record, set(json.loads(record.read_text())['tabs']))
        return
    if os.fork():
        os.close(fd)
        return
    os.setsid()
    with open(os.devnull, 'r+') as null, open('/var/log/desktop/sessions.log', 'a') as log:
        os.dup2(null.fileno(), 0)
        os.dup2(log.fileno(), 1)
        os.dup2(log.fileno(), 2)
    # flock locks the open file description, shared after fork. Reopen before waiting.
    lock.close()
    os.closerange(3, fd)
    os.closerange(fd + 1, resource.getrlimit(resource.RLIMIT_NOFILE)[0])
    stopped = select.poll()
    stopped.register(fd, select.POLLIN)
    stopped.poll()
    with open(lock.name, 'a') as fresh:
        fcntl.flock(fresh, fcntl.LOCK_EX)
        if record.exists():
            current = json.loads(record.read_text())
            if current['pid'] == pid:
                cleanup(binding, record, set(current['tabs']))
    os._exit(0)


def run(args, identity, command, base, lock):
    pidfile, binding, record = (base.with_suffix(ext) for ext in ('.pid', '.target', '.desktop'))
    old = json.loads(record.read_text()) if record.exists() else None
    pid = daemon(pidfile)
    owned = set(old['tabs']) if old else set()
    if not pid or not old or old['pid'] != pid:
        cleanup(binding, record, owned)
        owned.clear()
        old = None
    before = pages()
    # A fresh --pin-tab attach creates a blank tab before executing a tab switch or tab new.
    if not pid and 'tab' in command and '--help' not in command:
        result = subprocess.run([CLI, *identity, 'tab', 'list'], stdout=subprocess.DEVNULL)
        if result.returncode:
            return result.returncode
        target = json.loads(binding.read_text())['targetId']
        if target not in before:
            owned.add(target)
    # On Wayland, Page.captureScreenshot can wait indefinitely for a background tab to paint.
    if 'screenshot' in command and binding.exists():
        target = json.loads(binding.read_text())['targetId']
        if target in before:
            with local.open(CDP + 'activate/' + target, timeout=5):
                pass
    result = subprocess.run([CLI, *args])
    pid = daemon(pidfile)
    if binding.exists():
        target = json.loads(binding.read_text())['targetId']
        if target not in before:
            owned.add(target)
    if not pid:
        cleanup(binding, record, owned)
    else:
        temp = record.with_suffix('.desktop-tmp')
        temp.write_text(json.dumps({'pid': pid, 'tabs': sorted(owned)}))
        temp.replace(record)
        if not old or pid != old['pid']:
            watch(pid, lock, binding, record)
    return result.returncode


def main():
    args, identity, command = arguments(sys.argv[1:])
    info = subprocess.run([CLI, *identity, 'session', 'info', '--json'], capture_output=True)
    if info.returncode:
        if '--json' in command:
            sys.stdout.buffer.write(info.stdout)
            sys.stderr.buffer.write(info.stderr)
        else:
            sys.stderr.buffer.write(info.stderr or info.stdout)
        return info.returncode
    data = json.loads(info.stdout)['data']
    if data['session'] == 'default':
        os.execv(CLI, [CLI, *args])
    # agent-default (not a user rule): 2026-12-30 — distinct tabs in the same signed-in desktop Chrome.
    os.environ['AGENT_BROWSER_PIN_TAB'] = '1'
    base = Path(data['socketDir']) / data['session']
    base.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with base.with_suffix('.desktop-lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return run(args, identity, command, base, lock)


sys.exit(main())
