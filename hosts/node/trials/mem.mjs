const mb=x=>Math.round(x/1048576*10)/10; const show=(l)=>{const m=process.memoryUsage();console.log(l.padEnd(34),`rss ${mb(m.rss)} heapUsed ${mb(m.heapUsed)} heapTotal ${mb(m.heapTotal)} external ${mb(m.external)}`)};
show("bare node");
await import("/workspace/.wrangler/wt/hosts/node/names.ts"); show("+ our layer's shim (names.ts)");
await import("/workspace/.wrangler/wt/hosts/node/objects.ts"); await import("/workspace/.wrangler/wt/hosts/node/place.ts"); await import("/workspace/node_modules/ws/wrapper.mjs"); show("+ rest of our layer, ws");
const s=await import("/tmp/obuild/.cloudflare/output/v1/workers/default/bundle/index.js"); show("+ the server's code, loaded");
globalThis.gc?.(); show("after a collection");
