import { opt } from "./stab.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/pt3.mjs");
const r = await C.compile(process.argv[2], opt);
let v;
if (!r.success) v = "REFUSED " + r.errors.find((e) => e.severity === "error").message.slice(0, 160);
else
  try {
    new WebAssembly.Instance(new WebAssembly.Module(r.binary), {});
    v = "ok";
  } catch (e) {
    v = String(e);
  }
console.log(process.argv[2].slice(0, 70), "=>", v);
