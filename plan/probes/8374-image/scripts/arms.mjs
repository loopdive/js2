process.argv = [process.argv[0], "x", "none", "none", ...process.argv.slice(2)];
const { text } = await import("./proof.mjs");
import { opt } from "./stab.mjs";
import { index } from "./link2.mjs";
import { flat } from "./match.mjs";
import v8 from "v8";
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
const X = index(v8.deserialize(fs.readFileSync(process.argv[4])));
globalThis.__IMAGE = true;
let mod;
globalThis.__LINK = (m) => (
  (mod = m),
  { ...m, functions: [], types: [], globals: [], exports: [], tags: [], declaredFuncRefs: [], startFuncIdx: undefined }
);
await C.compile("var Temporal;\n" + text(process.argv[5]), opt);
const T = flat(mod),
  IT = X.FI;
const D = (m, T) => {
  const f = m.functions.find((f) => f.name === "__call_fn_method_1");
  return [...new Set([...JSON.stringify(f.body).matchAll(/"ref.test","typeIdx":(\d+)/g)].map((x) => +x[1]))].map(
    (i) => [i, T[i]],
  );
};
const sh = (T, [i, t]) => {
  const j = JSON.stringify(t);
  return t.name + " " + j.slice(0, 260);
};
console.log("IMAGE");
for (const a of D(X.I, IT).slice(0, 60)) console.log(sh(IT, a));
console.log("CONSUMER");
for (const a of D(mod, T).slice(0, 40)) console.log(sh(T, a));
