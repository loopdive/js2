import { opt, cons } from "./stab.mjs";
import { emitBinary } from "./emit.mjs";
import { index, link2 } from "./link2.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
const r = await C.compile("var a = 1; if (a !== 1) throw 1;", opt);
if (!r.success) {
  console.log(r.errors[0].message);
  process.exit(1);
}
new WebAssembly.Instance(new WebAssembly.Module(r.binary), {});
console.log("small compile runs", r.binary.length);
