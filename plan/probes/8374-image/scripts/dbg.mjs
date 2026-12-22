import { load } from "./match.mjs";
import { link } from "./link.mjs";
import { emitBinary } from "./emit.mjs";
Error.stackTraceLimit = 20;
const r = link(load("image2"), load(process.argv[2]));
const memo = new Map();
let n = 0;
const T = (v) => {
  if (Array.isArray(v)) {
    if (memo.has(v)) return memo.get(v);
    const o = [];
    memo.set(v, o);
    for (const x of v) {
      if (x?.op === "throw") {
        o.push({ op: "unreachable" });
        n++;
      } else o.push(T(x));
    }
    return o;
  }
  if (!v || typeof v !== "object") return v;
  const o = {};
  for (const k in v) o[k] = T(v[k]);
  return o;
};
for (const f of r.m.functions) f.body = T(f.body);
const b = emitBinary(r.m);
const M = new WebAssembly.Module(b);
try {
  new WebAssembly.Instance(M, {});
  console.log("ok");
} catch (e) {
  console.log(n, e.stack);
}
console.log(r.m.functions.length, r.m.functions.at(-1).name);
