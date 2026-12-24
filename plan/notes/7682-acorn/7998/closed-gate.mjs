// #7998 check: does an exported object binding switch off the closed-module passes
// (internalGcCarriers -> fusePropertyReads -> specializeModuleFields)?
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
const reads = Array.from(
  { length: 10 },
  (_, i) => `export function r${i}(): number { return table.kind + ${i}; }`,
).join("\n");
const programs = {
  "object binding exported": `export let table = { kind: 7 };\n${reads}\nexport function swap(): number { table = spare; return 1; }\nvar spare = { kind: 9 };`,
  "object binding private": `let table = { kind: 7 };\n${reads}\nexport function swap(): number { table = spare; return 1; }\nvar spare = { kind: 9 };`,
  "probe-boundary5 case 3 (export var box)": `export function f(a: number): number { return +arguments.length; }\nexport var box = { v: 1 };`,
  "probe-boundary5 case 3 without box export": `export function f(a: number): number { return +arguments.length; }\nvar box = { v: 1 };`,
  "arguments reader with start-up, scalar exports only": `var seed = 1; seed = seed + 1;\nexport function f(a: number): number { return +arguments.length + seed; }`,
};
for (const [label, src] of Object.entries(programs)) {
  const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!r.success) {
    console.log(label, "| refused:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 200));
    continue;
  }
  const m = new WebAssembly.Module(r.binary);
  const wat = r.wat ?? "";
  const exportsList = WebAssembly.Module.exports(m)
    .map((e) => e.name + ":" + e.kind)
    .join(",");
  const marks = ["__bind_module_field", "__bind_layout", "__public", "__get_with_property_read_base"]
    .map((n) => `${n}=${wat.split(n).length - 1}`)
    .join(" ");
  const anyref = (wat.match(/\(param[^)]*anyref/g) ?? []).length,
    externref = (wat.match(/\(param[^)]*externref/g) ?? []).length;
  let run = "";
  try {
    const e = new WebAssembly.Instance(m, {}).exports;
    e.__module_init?.();
    if (e.r0) run = `r0=${e.r0()} r9=${e.r9()} swap=${e.swap()} r0=${e.r0()}`;
    if (e.f)
      run = `f(5)=${(() => {
        try {
          return e.f(5);
        } catch (x) {
          return "threw " + x.message;
        }
      })()}`;
  } catch (x) {
    run = "threw " + x.message;
  }
  console.log(
    `${label} | exports ${exportsList.length > 120 ? exportsList.slice(0, 120) + "..." : exportsList} | ${marks} | params anyref=${anyref} externref=${externref} | ${run}`,
  );
}
