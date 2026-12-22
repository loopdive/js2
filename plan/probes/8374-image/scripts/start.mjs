// start.mjs <wasm>: first compile + start in a fresh process (V8 reuses compiled code for equal bytes within one)
import fs from "fs";
const b = fs.readFileSync(process.argv[2]);
const c0 = process.cpuUsage();
let t = performance.now();
const M = await WebAssembly.compile(b);
const comp = performance.now() - t;
t = performance.now();
let e = "ok";
try {
  new WebAssembly.Instance(M, {});
} catch (x) {
  e = String(x).slice(0, 50);
}
const st = performance.now() - t;
const c = process.cpuUsage(c0);
console.log(comp.toFixed(1), st.toFixed(1), ((c.user + c.system) / 1000).toFixed(0), e);
