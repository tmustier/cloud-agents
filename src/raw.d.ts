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
