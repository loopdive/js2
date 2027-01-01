#!/bin/bash
# t.sh RUNS file... : warm ms per run of each file, files alternating
n=$1; shift; N=${NODE25:-node}; HERE=$(cd "$(dirname "$0")" && pwd)
for i in $(seq $n); do for f in "$@"; do $N --stack-size=3000 $HERE/run.cjs $f > /tmp/o.$$ 2>&1; echo "$(basename $f) $(grep '^times' /tmp/o.$$ | sed -n 2p | awk '{print $4-$2}') $(grep '^result' /tmp/o.$$ | sort -u | tr '\n' '|')"; done; done | sort | awk '{k=$1;t[k]=t[k]" "$2; $1="";$2=""; r[k]=$0} END{for(k in t)print k":"t[k]"  "r[k]}'
