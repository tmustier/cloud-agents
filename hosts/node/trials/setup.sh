#!/bin/bash
# Brings back everything the host tests need outside the workspace: nohup-safe, can run twice.
T=/workspace/.wrangler/tools; W=/workspace/.wrangler/wt; cd /tmp
command -v psql >/dev/null || { apt-get update -qq; apt-get install -y -qq postgresql; } >/tmp/apt.log 2>&1
service postgresql start >/dev/null; sleep 2
su postgres -c "psql -qc 'alter system set max_connections=400'" && service postgresql restart >/dev/null && sleep 2
su postgres -c "psql -qc \"alter user postgres password 'local'\""
[ -x $T/versitygw ] || { gh release download -R versity/versitygw -p '*Linux_x86_64.tar.gz' -D /tmp/vg --clobber; tar xzf /tmp/vg/*.gz -C /tmp/vg --strip-components=1; cp /tmp/vg/versitygw $T/; }
mkdir -p /tmp/s3/vg
pgrep versitygw >/dev/null || (ROOT_ACCESS_KEY=local ROOT_SECRET_KEY=locallocal setsid nohup $T/versitygw --port 127.0.0.1:9101 posix /tmp/s3/vg > /tmp/s3/vg.log 2>&1 &)
mkdir -p $T/pg; cd $T/pg; [ -d node_modules/pg ] || { echo '{"type":"module"}' > package.json; npm i --silent pg; }
for d in $T/pg/node_modules/*; do [ -e /workspace/node_modules/$(basename $d) ] || cp -r $d /workspace/node_modules/; done
[ -d /tmp/obuild ] || { cd $W; cat > /tmp/b.mts <<E
import { buildOffline } from "$W/offline/built.ts"; import { cpSync } from "node:fs";
cpSync(await buildOffline(), "/tmp/obuild", { recursive: true, verbatimSymlinks: true }); process.exit();
E
node /tmp/b.mts; }
ls /tmp/obuild | head -3; pgrep -a versitygw | cut -c1-60; PGPASSWORD=local psql -h 127.0.0.1 -U postgres -Atc 'show max_connections'
