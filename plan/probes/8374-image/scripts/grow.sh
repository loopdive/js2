# grow.sh: cost of holding more method names as values, all families held, tiny program
for n in 0 5 10 20 40 45 50 55 60; do
  timeout 60 node --max-old-space-size=2000 .tmp/f2/facts.mjs "{\"flags\":[\"functions\",\"present\"],\"families\":\"all\",\"slice\":[40,$((40+n))]}" small 2>&1 | tail -1 | cut -c1-260
  s=${PIPESTATUS[0]}; [ $s = 0 ] || { echo "names 40..$((40+n)) exit $s"; break; }
done
