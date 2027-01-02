// three.mjs <kind>: three servers, a few agents, each asked through every server
import { spawn } from "node:child_process"; import { setTimeout as rest } from "node:timers/promises";
const [kind]=process.argv.slice(2); const ns="m"+Date.now(), port=9400;
const c=spawn("bash",["/workspace/.wrangler/tools/many.sh",kind,port,`/tmp/${ns}`,"3"],{env:{...process.env,NS:ns,HOST_REST_MS:"2000",HOST_STATS:"2000"},stdio:["pipe","pipe","pipe"]}); let log="";for(const o of[c.stdout,c.stderr])o.on("data",d=>log+=d);process.on("exit",()=>c.kill("SIGKILL"));
const api=async(m,p,b)=>{const r=await fetch(`http://127.0.0.1:${port}${p}`,{method:m,headers:{authorization:"Bearer offline","content-type":"application/json",connection:"close"},...(b&&{body:JSON.stringify(b)})});const x=await r.text();try{return JSON.parse(x)}catch{return x}};
for(;;){try{if((await fetch(`http://127.0.0.1:${port}/`)).status<500)break}catch{}await rest(50)}
console.log("cred",JSON.stringify(await api("PUT","/credentials/anthropic",{type:"api_key",key:"offline"})).slice(0,80));
const ids=[];for(let i=0;i<6;i++){const a=await api("POST","/agents",{task:`number ${i}\n/tool_search {"query":"schedule 1"}`});ids.push(a.id??JSON.stringify(a).slice(0,200))}
console.log(ids.join(" ").slice(0,300));
const t=Date.now();for(;;){let open=0;for(const id of ids){const r=await api("GET",`/agents/${id}/transcript`);if(!Array.isArray(r)||r.at(-1)?.role!=="assistant")open++}if(!open||Date.now()-t>20000){console.log("open",open,"after",Date.now()-t);break}await rest(200)}
await rest(+(process.argv[3]??3000)); console.log(log.split("\n").filter(l=>/stats|rror|lost|taken|gone/i.test(l)).slice(-14).join("\n").slice(0,3000)); process.exit();
