# ghosttyvt.wasm (Blood `pkg/vt`)

Zero-import `wasm32-unknown-unknown` terminal emulator built with Blood `v0.0.30` (`pkg/vt`) implementing the 11-function `rv_*` ABI expected by `web/terminal/ghostty.ts`.

## Rebuild

```sh
cd web/terminal/vt-blood
BLOOD_TOOLCHAIN=local blood build vt_wasm \
  --target wasm32-unknown-unknown \
  --emit cdylib \
  --opt z --lto full \
  --wasm-stack-size 262144 \
  -o ../ghosttyvt.wasm
```

Requires Blood `v0.0.30` (`anomalyco/blood` commit `c28f09053cb2fdabfd3bd6ee6aa8222ad3614309`) and `wasm-ld` (`lld`).
