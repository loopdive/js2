// #7998 revision: WASI programs without start-up code; a function exported as its value.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
const run = async (label, src, extra) => {
  const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
    backend: "wasmgc",
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    ...extra,
  });
  if (!r.success) {
    console.log(label, "refused:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300));
    return;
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
  return m;
};
await run("wasi, functions only", `export function get(): number { return 1; }`, { target: "wasi" });
await run("wasi, var without initialiser", `export var x; export function get(): number { return 1; }`, {
  target: "wasi",
});
await run("standalone, var without initialiser, defer", `export var x; export function get(): number { return 1; }`, {
  target: "standalone",
  deferTopLevelInit: true,
});
const m = await run("standalone, wrap as value, defer", `var seed = 1; export function wrap(o) { return o; }`, {
  target: "standalone",
  deferTopLevelInit: true,
});
if (m) {
  const e = new WebAssembly.Instance(m, {}).exports;
  console.log(
    "before init: typeof wrap",
    typeof e.wrap,
    e.wrap instanceof WebAssembly.Global ? "Global value " + String(e.wrap.value) : "",
  );
  e.__module_init();
  console.log("after init: wrap.value is", e.wrap instanceof WebAssembly.Global ? typeof e.wrap.value : "n/a");
  try {
    e.wrap.value = null;
    console.log("host write wrap.value = null accepted");
  } catch (err) {
    console.log("host write threw", String(err));
  }
}
await run("standalone, function value without export", `export function two(): number { return 2; } var keep = two;`, {
  target: "standalone",
  deferTopLevelInit: true,
});
