// run-wasi.mjs <module> <folder> <arguments>: runs a WASI command in Node, with `folder` as its root, and ends as soon
// as the command does. Node by itself would first finish optimizing the module in the background, most of a second.
import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";

const [file, folder, ...args] = process.argv.slice(2);
const wasi = new WASI({
  version: "preview1",
  args: ["program", ...args],
  preopens: { "/": folder },
  returnOnExit: true,
});
const module = new WebAssembly.Module(readFileSync(file));
const code = wasi.start(new WebAssembly.Instance(module, wasi.getImportObject()));
if (code !== 0) throw new Error(`the command ended with ${code}`);
process.kill(process.pid, "SIGKILL");
