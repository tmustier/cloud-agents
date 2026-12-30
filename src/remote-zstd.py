#!/usr/bin/env python3
"""The E2B base image has libzstd, not its command-line client. Stream a workspace in either direction."""
import ctypes as c
import sys


class Buffer(c.Structure):
    _fields_ = [('data', c.c_void_p), ('size', c.c_size_t), ('pos', c.c_size_t)]


lib = c.CDLL('libzstd.so.1')


def call(name, *args):
    fn = getattr(lib, 'ZSTD_' + name)
    fn.restype = c.c_size_t
    result = fn(*args)
    if lib.ZSTD_isError(c.c_size_t(result)):
        raise ValueError('zstd ' + name + ' failed')
    return result


decode = '-dc' in sys.argv
mode = 'DStream' if decode else 'CStream'
context = c.c_void_p(call('create' + mode))
call('init' + mode, context, *([] if decode else [1]))
length = call(mode + 'OutSize')
chunk = c.create_string_buffer(length)
remaining = 1
while True:
    data = sys.stdin.buffer.read(call(mode + 'InSize'))
    if not data and decode:
        if remaining:
            raise ValueError('truncated zstd archive')
        break
    source = Buffer(c.cast(c.c_char_p(data), c.c_void_p), len(data), 0)
    while True:
        output = Buffer(c.addressof(chunk), length, 0)
        if decode:
            remaining = call('decompressStream', context, c.byref(output), c.byref(source))
        else:
            remaining = call('compressStream2', context, c.byref(output), c.byref(source), 0 if data else 2)
        sys.stdout.buffer.write(chunk.raw[:output.pos])
        if source.pos == source.size and (not remaining or (data and output.pos < length)):
            break
    if not data:
        break
