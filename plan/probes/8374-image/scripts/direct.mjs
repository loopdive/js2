// the same consumer from source, library included, as the reference
import { comp, lib, cons } from "./stab.mjs";
import { emitBinary } from "./emit.mjs";
import fs from "fs";
for (const k of process.argv.slice(2)) {
  const c = await comp(lib + "\n" + cons[k]);
  const b = emitBinary(c.mod);
  fs.writeFileSync(`.tmp/f2/m/src-${k}.wasm`, b);
  try {
    new WebAssembly.Instance(new WebAssembly.Module(b), {});
    console.log(k, "from source ok", b.length);
  } catch (e) {
    console.log(k, "from source", e.stack?.split("\n").slice(0, 5).join("\n") ?? String(e));
  }
}
