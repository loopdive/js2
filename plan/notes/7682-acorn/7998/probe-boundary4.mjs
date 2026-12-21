// #7998 revision: can a WASI program export a binding on the Prepared path today?
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
for (const [label, src] of [
  ["var number = 0", `export var n: number = 0; export function bump(): number { n = n + 1; return n; }`],
  ["var number, no initialiser", `export var n: number; export function get(): number { return 1; }`],
  ["const number = 5", `export const k: number = 5; export function get(): number { return k; }`],
]) {
  const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
    backend: "wasmgc",
    target: "wasi",
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!r.success) {
    console.log(label, "refused:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 200));
    continue;
  }
  const m = new WebAssembly.Module(r.binary);
  console.log(
    label,
    "imports:",
    WebAssembly.Module.imports(m)
      .map((i) => i.module + "." + i.name)
      .join(","),
    "exports:",
    WebAssembly.Module.exports(m)
      .map((e) => e.name + ":" + e.kind)
      .join(","),
  );
}
