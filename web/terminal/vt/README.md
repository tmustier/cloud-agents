# ghosttyvt.wasm

Ghostty's terminal, libghostty-vt, with a thin C wrapper from [tailrex](https://github.com/akameco/tailrex) (MIT,
`LICENSE`), which gives a frame as one buffer that is quick to draw from. `rv_take_replies` is ours: programs ask a
terminal where its cursor is or what it can do, and some wait for the answer.

Built with Zig 0.17.0:

```sh
zig build --release=small && cp zig-out/bin/ghosttyvt.wasm ..
```
