#!/bin/bash
# hot.sh PROFILE NAMES SOURCE.js [COUNT] : hottest functions with their source lines; NAMES as in react.names
HERE=$(cd "$(dirname "$0")" && pwd)
node "$HERE/prof.cjs" "$1" "${4:-40}" | while read -r pct name; do
  l=$(grep -F "NAME $name " "$2" | head -1 | cut -d' ' -f3-)
  [ -n "$l" ] && echo "$pct L$l :: $(sed -n "${l%% *}p" "$3" | cut -c1-90)" || echo "$pct $name"
done
