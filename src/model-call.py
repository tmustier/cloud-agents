#!/usr/bin/python3 -I
import argparse
import base64
import json
import mimetypes
from pathlib import Path
import subprocess
import sys

URL = 'https://environment.cloud-agents.internal/model'
CA = '/etc/cloudflare/certs/cloudflare-containers-ca.crt'


def main():
    parser = argparse.ArgumentParser(description='One model call with just your prompt and images. Uses the same subscription or API key as agents. JSON result: text, stopReason, usage (including cost.total in USD at API prices), and limits when reported.')
    parser.add_argument('--list', action='store_true', help='list connected models and their capabilities')
    parser.add_argument('model', nargs='?', help='provider/name')
    parser.add_argument('prompt', nargs='?', help='default: read from stdin')
    parser.add_argument('--image', type=Path, action='append', help='JPEG, PNG, GIF or WebP file; repeat for multiple images')
    parser.add_argument('--thinking', help='a thinking level from --list')
    parser.add_argument('--max-tokens', type=int, help='requested output token limit')
    args = parser.parse_args()
    curl = ['curl', '-q', '-sS', '--cacert', CA, '--fail-with-body']
    body = None
    if args.list:
        if args.model or args.image or args.thinking or args.max_tokens is not None:
            parser.error('--list takes no other arguments')
    else:
        if not args.model:
            parser.error('choose a model or use --list')
        images = [{'mimeType': mimetypes.guess_type(str(path))[0], 'data': base64.b64encode(path.read_bytes()).decode()} for path in args.image or []]
        call = {'model': args.model, 'images': images, 'prompt': args.prompt if args.prompt is not None else sys.stdin.read()}
        if args.thinking is not None:
            call['thinking'] = args.thinking
        if args.max_tokens is not None:
            call['maxTokens'] = args.max_tokens
        curl.extend(['--json', '@-'])
        body = json.dumps(call).encode()
    answer = subprocess.run([*curl, URL], input=body, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        data = json.loads(answer.stdout)
    except (ValueError, UnicodeError):
        # Older Workers return shell exports at unrecognized environment paths.
        sys.exit('No model response. Check the sandbox network and Worker version (curl exit %d).' % answer.returncode)
    failed = answer.returncode or 'error' in data
    print(json.dumps(data, ensure_ascii=False), file=sys.stderr if failed else sys.stdout)
    return 1 if failed else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except OSError as error:
        sys.exit(str(error))
