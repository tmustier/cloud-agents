import json,sys,collections
def load(f):
    s=json.load(open(f)); m=s["snapshot"]["meta"]; nf=m["node_fields"]; N=len(nf); types=m["node_types"][0]; nodes=s["nodes"]; strs=s["strings"]
    ti,ni,si=nf.index("type"),nf.index("name"),nf.index("self_size"); c=collections.Counter(); z=collections.Counter()
    for i in range(0,len(nodes),N):
        t=types[nodes[i+ti]]; n=strs[nodes[i+ni]] if t in("object","closure","hidden","native","code") else ""
        k=(t,n[:44]); c[k]+=1; z[k]+=nodes[i+si]
    return c,z
(c0,z0),(c1,z1)=load(sys.argv[1]),load(sys.argv[2])
d=sorted(((z1[k]-z0[k],c1[k]-c0[k],k) for k in z1),reverse=True)[:16]
print("total growth %.1f MB"%((sum(z1.values())-sum(z0.values()))/1e6))
for b,n,k in d: print("  +%.2f MB  +%d  %s %s"%(b/1e6,n,k[0],k[1]))
