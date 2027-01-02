declare module "*.py?raw" {
  const text: string;
  export default text;
}

declare module "*.mjs?raw" {
  const text: string;
  export default text;
}

declare module "*.mjs?bundle" {
  const script: string;
  export default script;
}

declare module "*container/kb?raw" {
  const text: string;
  export default text;
}

declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
