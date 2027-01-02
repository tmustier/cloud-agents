import json,sys,collections
s=json.load(open(sys.argv[1])); m=s["snapshot"]["meta"]; nf=m["node_fields"]; N=len(nf); types=m["node_types"][0]; nodes=s["nodes"]; strs=s["strings"]
ti,ni,si=nf.index("type"),nf.index("name"),nf.index("self_size")
byt=collections.Counter(); src=0; big=[]
for i in range(0,len(nodes),N):
    t=types[nodes[i+ti]]; sz=nodes[i+si]; byt[t]+=sz
    if "string" in t and sz>100000: src+=sz; big.append((sz,strs[nodes[i+ni]][:60].replace("\n"," ")))
tot=sum(byt.values()); print("heap: %.1f MB;"%(tot/1e6), ", ".join("%s %.1f"%(t,v/1e6) for t,v in byt.most_common(7)), "; of the strings, %.1f MB are texts over 100 KB"%(src/1e6))
for sz,n in sorted(big,reverse=True)[:5]: print("   %.2f MB %s"%(sz/1e6,n))
