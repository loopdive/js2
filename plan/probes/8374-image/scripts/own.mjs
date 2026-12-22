process.argv = [process.argv[0], "x", "none", "none", ...process.argv.slice(2)];
const { text } = await import("./proof.mjs");
import { opt } from "./stab.mjs";
import v8 from "v8";
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
const I = v8.deserialize(fs.readFileSync(process.argv[4]));
console.log(
  "image own",
  I.globals
    .filter((g) => g.__own && /assert|Temporal|\$x|Test262/.test(g.name))
    .map((g) => g.name + ":" + JSON.stringify(g.type))
    .join("\n"),
);
globalThis.__IMAGE = true;
let mod;
globalThis.__LINK = (m) => (
  (mod = m),
  { ...m, functions: [], types: [], globals: [], exports: [], tags: [], declaredFuncRefs: [], startFuncIdx: undefined }
);
const t = "var Temporal;\n" + text(process.argv[5]);
console.log(t.slice(0, 300));
await C.compile(t, opt);
console.log(
  "consumer own",
  mod.globals
    .map((g, i) => [i, g])
    .filter(([i, g]) => g.__own)
    .map(([i, g]) => i + " " + g.name + ":" + JSON.stringify(g.type))
    .join("\n"),
);
const f = mod.functions.find((f) => f.name === "<module-init>");
console.log(
  f.body
    .slice(0, 40)
    .map((o) => o.op + " " + (o.index ?? o.funcIdx ?? o.value ?? ""))
    .join("; "),
);
