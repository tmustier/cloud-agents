import json,sys,collections
s=json.load(open(sys.argv[1])); m=s["snapshot"]["meta"]; nf=m["node_fields"]; N=len(nf); types=m["node_types"][0]; nodes=s["nodes"]; strs=s["strings"]
ti,ni,si,ei=nf.index("type"),nf.index("name"),nf.index("self_size"),nf.index("edge_count")
cnt=collections.Counter(); sz=collections.Counter()
for i in range(0,len(nodes),N):
    if types[nodes[i+ti]]=="object":
        n=strs[nodes[i+ni]]; cnt[n]+=1; sz[n]+=nodes[i+si]
print("instances:", ", ".join("%s %d"%(k,cnt[k]) for k in ["Agent","Control","Storage","LocalSocket","DatabaseSync","StatementSync","Timeout","AsyncContextFrame","DurableSession","Sandbox","AgentSession","Session"] if k in cnt))
print("most numerous:", ", ".join("%s %d"%(k,v) for k,v in cnt.most_common(22)))

# who holds the Storage objects: the names of the objects that point at them
ef=m["edge_fields"]; E=len(ef); edges=s["edges"]; et=m["edge_types"][0]
targets=set(i for i in range(0,len(nodes),N) if types[nodes[i+ti]]=="object" and strs[nodes[i+ni]]==(sys.argv[2] if len(sys.argv)>2 else "Storage"))
holders=collections.Counter(); e=0
for i in range(0,len(nodes),N):
    for k in range(nodes[i+ei]):
        to=edges[e+2]; 
        if to in targets and et[edges[e]]!="weak":
            nm=edges[e+1]; holders[(types[nodes[i+ti]],strs[nodes[i+ni]][:40], strs[nm][:30] if et[edges[e]] in("property","internal","context","shortcut") else str(nm))]+=1
        e+=E
print("held by:"); 
for (t,n,via),c in holders.most_common(12): print("  %4d  %s %s  .%s"%(c,t,n,via))
