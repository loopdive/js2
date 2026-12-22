import fs from "fs";
import { opt } from "./stab.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
let mod;
globalThis.__LINK = (m) => (mod = m);
const r = await C.compile("var Temporal={};\n" + fs.readFileSync(".tmp/f2/arity.js", "utf8"), opt);
if (!r.success) console.log(r.errors.map((e) => e.severity + " " + e.message.slice(0, 200)).join("\n"));
else
  console.log(
    mod.functions
      .map((f) => f.name)
      .filter((n) => /^__closure|^__call|^__builtin/.test(n))
      .join(" "),
  );
