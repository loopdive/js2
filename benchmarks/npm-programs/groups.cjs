// groups.cjs FILE.cpuprofile : self time by kind of function (by name only)
const p = JSON.parse(require("fs").readFileSync(process.argv[2]));
const by = new Map(p.nodes.map((n) => [n.id, n.callFrame.functionName]));
const g = {};
let t = 0;
const kind = (n) =>
  /^__call_fn_method/.test(n)
    ? "calls of unknown functions"
    : n === "__realm_builtin_caller"
      ? "choice of the built-in"
      : /garbage/.test(n)
        ? "collector"
        : /regex|regexp|^__rx/.test(n)
          ? "regular expressions"
          : /findOwn|wide_key|wide_write|wide_record|__member_|builtins:lookup|js\.object\.(get|set)|property_read|__object_[gs]et|data_body/.test(
                n,
              )
            ? "property access"
            : /__closure_\d/.test(n)
              ? "program closures"
              : "other";
p.samples.forEach((s, i) => {
  const k = kind(by.get(s)),
    d = p.timeDeltas[i];
  g[k] = (g[k] ?? 0) + d;
  t += d;
});
console.log(
  Object.entries(g)
    .sort((a, b) => b[1] - a[1])
    .map(([k, d]) => `${k} ${((100 * d) / t).toFixed(0)} %`)
    .join(", "),
);
