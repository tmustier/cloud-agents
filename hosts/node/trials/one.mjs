// one.mjs <kind> : one server, a few agents, watch them finish and rest
import { up, rest } from "./lib.mjs";
const [kind]=process.argv.slice(2); const ns="o"+Date.now();
process.env.HOST_REST_MS="2000"; process.env.HOST_STATS="1000";
const s=await up(kind,9300,ns,`/tmp/${ns}`); const ids=[];
for(let i=0;i<5;i++){const a=await s.api("POST","/agents",{task:`number ${i}\n/tool_search {"query":"schedule 1"}`});ids.push(a.id)}
const t=Date.now();for(;;){let open=0;for(const id of ids){const r=await s.api("GET",`/agents/${id}/transcript`);if(!Array.isArray(r)||r.at(-1)?.role!=="assistant")open++}if(!open||Date.now()-t>20000){console.log("open",open,"after",Date.now()-t);break}await rest(200)}
await rest(17000); console.log(s.log.split("\n").filter(l=>/stats|rror|lost|taken/i.test(l)).slice(-12).join("\n"));
const r=await s.api("GET",`/agents/${ids[0]}/transcript`); console.log("after rest:", Array.isArray(r)&&r.length); process.exit();
