import v8 from "v8";
import fs from "fs";
import { pos } from "./match.mjs";
const I = v8.deserialize(fs.readFileSync(process.argv[2]));
for (const n of process.argv.slice(3)) {
  const f = I.functions.find((f) => f.name === n);
  const c = {};
  const w = (b) => {
    for (const o of b) {
      if (o.op === "call" || o.op === "ref.func" || o.op === "return_call") {
        const k = o.op + " " + I.functions[pos(I, o.funcIdx)].name.replace(/.*builtins:|.*source-objects:/, "");
        c[k] = (c[k] ?? 0) + 1;
      }
      if (/call_ref/.test(o.op)) c[o.op] = (c[o.op] ?? 0) + 1;
      for (const k of ["then", "else", "body"]) if (Array.isArray(o[k])) w(o[k]);
      for (const h of o.catches ?? []) if (h.body) w(h.body);
    }
  };
  w(f.body);
  console.log(n, I.functions.indexOf(f), JSON.stringify(c));
}
