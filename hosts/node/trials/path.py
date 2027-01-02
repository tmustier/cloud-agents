import json,sys,collections
s=json.load(open(sys.argv[1])); m=s["snapshot"]["meta"]; nf=m["node_fields"]; N=len(nf); types=m["node_types"][0]; nodes=s["nodes"]; strs=s["strings"]
ti,ni,ei=nf.index("type"),nf.index("name"),nf.index("edge_count"); ef=m["edge_fields"]; E=len(ef); edges=s["edges"]; et=m["edge_types"][0]
name=lambda i: "%s %s"%(types[nodes[i+ti]],strs[nodes[i+ni]][:48])
# reverse edges
rev=collections.defaultdict(list); e=0
for i in range(0,len(nodes),N):
    for k in range(nodes[i+ei]):
        t=et[edges[e]]; to=edges[e+2]
        nm=strs[edges[e+1]] if t in("property","internal","context","shortcut") else ""
        if t!="weak" and "part of key" not in nm and "WeakMap" not in nm: rev[to].append((i, strs[edges[e+1]][:28] if t in("property","internal","context","shortcut") else "[%s]"%edges[e+1]))
        e+=E
start=[i for i in range(0,len(nodes),N) if types[nodes[i+ti]]=="object" and strs[nodes[i+ni]]==sys.argv[2]]
# shortest path from GC roots to one target: BFS backwards from target until a root-ish node (synthetic)
def path(t):
    seen={t:None}; q=collections.deque([t])
    while q:
        x=q.popleft()
        if types[nodes[x+ti]]=="synthetic": 
            out=[]; 
            while x is not None: out.append(x); x=seen[x] and seen[x][0]
            return out
        for (h,via) in rev.get(x,[]):
            if h not in seen: seen[h]=(x,via); q.append(h)
    return []
paths=collections.Counter()
for t in start[:int(sys.argv[3]) if len(sys.argv)>3 else 12]:
    seen={t:None}; q=collections.deque([t]); found=None
    while q:
        x=q.popleft()
        if types[nodes[x+ti]]=="synthetic": found=x; break
        for (h,via) in rev.get(x,[]):
            if h not in seen: seen[h]=(x,via); q.append(h)
    if found is None: paths["(unreachable)"]+=1; continue
    out=[]; x=found
    while seen[x] is not None:
        nx,via=seen[x]; out.append("%s .%s"%(name(x),via)); x=nx
    paths[" > ".join(out[:9])]+=1
for p,c in paths.most_common(4): print(c,"x",p,"\n")
