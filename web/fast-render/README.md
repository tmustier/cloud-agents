# fast-render

Zero-dependency Blood (`v0.0.30`) Wasm module (`wasm32-unknown-unknown`, 0 host imports) that renders chat Markdown, streaming block splits, `@agent`/UUID mentions, and unified diffs directly to HTML.

## Rebuild

```sh
BLOOD_TOOLCHAIN=local blood build fast_render \
  --emit cdylib \
  --target wasm32-unknown-unknown \
  --opt z --lto full \
  -o web/fast-render/fast_render.wasm
```

Requires Blood `v0.0.30` and `wasm-ld` (`lld`).
