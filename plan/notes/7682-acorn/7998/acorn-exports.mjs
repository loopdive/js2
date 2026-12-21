// #7998 revision: list the exports and imports of a compiled module (here: the Acorn census module).
//   node acorn-exports.mjs <module.wasm>
import { readFileSync } from "node:fs";
const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const exports = WebAssembly.Module.exports(module).map((e) => `${e.name}:${e.kind}`);
console.log("exports", exports.length, JSON.stringify(exports));
console.log("imports", WebAssembly.Module.imports(module).length);
