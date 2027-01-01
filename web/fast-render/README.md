# fast-render

Zero-dependency Rust/Wasm renderer for chat/file Markdown and unified diffs, emitting Elanor-classed HTML directly so React avoids allocating thousands of fibers for static prose and diff lines.

## Build

```sh
cargo build --manifest-path web/fast-render/Cargo.toml --target wasm32-unknown-unknown --release
cp web/fast-render/target/wasm32-unknown-unknown/release/fast_render.wasm web/fast-render/fast_render.wasm
```
