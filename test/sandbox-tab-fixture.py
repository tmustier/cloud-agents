"""Run desktop-session.py with a browser that stays up across daemon deaths and tab switches."""
import contextlib
import itertools
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace


source = Path('container/desktop/desktop-session.py')
helper = {}
exec(compile(source.read_text().removesuffix('sys.exit(main())\n'), source, 'exec'), helper)

tabs = {'original', 'another'}
next_id = itertools.count(1)
pid = None
opened = []


def request(url, timeout):
    action, target = url.removeprefix(helper['CDP']).split('/')
    assert target in tabs
    if action == 'close':
        tabs.remove(target)
    elif action == 'activate':
        opened.append(target)
    else:
        raise AssertionError(url)
    return contextlib.nullcontext()


def browser(args, **kwargs):
    global pid
    command = args[1:]
    assert command[:2] == ['--session', 'garden']
    if command[2:] == ['close']:
        pid = None
        return SimpleNamespace(returncode=0)
    if not pid:
        pid = next(next_id)
    if not binding.exists() or command[2:] == ['tab', 'new']:
        target = f'tab-{next(next_id)}'
        tabs.add(target)
        binding.write_text(json.dumps({'targetId': target}))
    if command[2:] in (['tab', 'original'], ['tab', 'another']):
        binding.write_text(json.dumps({'targetId': command[3]}))
    return SimpleNamespace(returncode=0)


helper.update(pages=lambda: tabs.copy(), local=SimpleNamespace(open=request),
              subprocess=SimpleNamespace(run=browser, DEVNULL=None),
              daemon=lambda path: pid, watch=lambda *args: None)
with tempfile.TemporaryDirectory() as root:
    base = Path(root) / 'garden'
    binding = base.with_suffix('.target')
    for action in json.load(sys.stdin):
        if action == 'kill':
            pid = None
            continue
        before = None
        if action == 'screenshot' and pid and binding.exists():
            before = json.loads(binding.read_text())['targetId']
        opened.clear()
        args, identity, command = helper['arguments'](['--session=garden', *action.split()])
        assert helper['run'](args, identity, command, base, None) == 0
        assert opened == ([] if before is None else [before])
        assert {'original', 'another'} <= tabs
        if action == 'close':
            assert not binding.exists()
            assert not base.with_suffix('.desktop').exists()
            assert tabs == {'original', 'another'}, tabs
print(json.dumps(sorted(tabs)))
