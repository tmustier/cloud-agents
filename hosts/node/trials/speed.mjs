// speed.mjs <port>: forty agents one after another, each with five tool calls, until each has answered
const port=process.argv[2]; const api=async(m,p,b)=>{const r=await fetch(`http://127.0.0.1:${port}${p}`,{method:m,headers:{authorization:"Bearer offline","content-type":"application/json"},...(b&&{body:JSON.stringify(b)})});return r.json()};
const task="go\n"+[1,2,3,4,5].map(i=>`/tool_search {"query":"schedule ${i}"}`).join("\n"); const ms=[];let polls=0;
for(let i=0;i<40;i++){const t=performance.now();const a=await api("POST","/agents",{task});let asked=0;for(;;){asked++;const r=await api("GET",`/agents/${a.id}/transcript`);if(Array.isArray(r)&&r.at(-1)?.role==="assistant")break;await new Promise(r=>setTimeout(r,8))}polls+=asked;ms.push(performance.now()-t)}
ms.sort((a,b)=>a-b);console.log(`five tool calls: median ${ms[20].toFixed(0)} ms, slowest of 40 ${ms[39].toFixed(0)} ms, asked ${Math.round(polls/40)} times each`);
