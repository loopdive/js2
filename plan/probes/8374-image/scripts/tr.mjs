import fs from "fs";
Error.stackTraceLimit = 30;
const M = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
try {
  new WebAssembly.Instance(M, {});
  console.log("ok");
} catch (e) {
  console.log(e.stack ?? String(e));
}
