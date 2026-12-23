// #7998 revision: start-up calls an exported function (the lifecycle test's program), on today's tree.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
const src = `export function twice(x: number): number { return x * 2; }
var seed = twice(21);
export function read(): number { return seed; }`;
const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
  backend: "wasmgc",
  target: "standalone",
  deferTopLevelInit: true,
  optimize: false,
  sourceMap: false,
  allowJs: true,
  skipSemanticDiagnostics: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
});
if (!r.success) console.log("refused:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300));
else {
  const m = new WebAssembly.Module(r.binary);
  const e = new WebAssembly.Instance(m, {}).exports;
  console.log(
    "exports:",
    WebAssembly.Module.exports(m)
      .map((x) => x.name + ":" + x.kind)
      .join(","),
  );
  console.log("read() before init ->", e.read());
  e.__module_init();
  console.log("read() after init ->", e.read(), "twice(4) ->", e.twice(4), "(node: 42, 8)");
}
