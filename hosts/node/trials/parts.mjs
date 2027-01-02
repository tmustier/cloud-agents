const B="/tmp/obuild/.cloudflare/output/v1/workers/default/bundle/"; const mb=x=>(x/1048576).toFixed(1);
const at=()=>{gc();gc();const m=process.memoryUsage();return {heap:m.heapUsed,ext:m.external,rss:m.rss}};
await import("/workspace/.wrangler/wt/hosts/node/names.ts"); let was=at();
const step=async(label,file)=>{await import(B+file);const now=at();console.log(label.padEnd(46),`heap +${mb(now.heap-was.heap)} MB, outside the heap +${mb(now.ext-was.ext)} MB, rss +${mb(now.rss-was.rss)} MB`);was=now};
await step("Pi's agent loop and compaction (0.7 MB)","assets/compaction-DWNOYPTi.js");
await step("model lists of every provider (1.5 MB)","assets/lazy-oauth-B7kf6jPQ.js");
await step("our server and the rest (4.5 MB)","index.js");
