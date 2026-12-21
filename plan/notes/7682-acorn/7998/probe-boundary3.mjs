// #7998 revision: WASI exported numeric bindings without start-up code; standalone without the deferral.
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
const src = `export let n: number = 0; export function bump(): number { n = n + 1; return n; }`;
const w = await run("wasi, numeric let = 0", src, { target: "wasi" });
if (w) {
  const e = new WebAssembly.Instance(w, {}).exports;
  console.log("bump()", e.bump(), "n.value", e.n.value);
  e.n.value = 41;
  console.log("host wrote 41; bump()", e.bump());
}
const s = await run("standalone, numeric let = 0, no defer", src, { target: "standalone" });
if (s) {
  const e = new WebAssembly.Instance(s, {}).exports;
  console.log("bump()", e.bump(), "n.value", e.n.value);
  e.n.value = 41;
  console.log("host wrote 41; bump()", e.bump());
}
const t = await run(
  "standalone, object const, no defer",
  `export const table = { kind: 7 }; export let other = { kind: 9 }; export function sameTable(): number { return table === other ? 1 : 0; }`,
  { target: "standalone" },
);
if (t) {
  const e = new WebAssembly.Instance(t, {}).exports;
  console.log("sameTable()", e.sameTable());
  e.table.value = e.other.value;
  console.log("host wrote table = other; sameTable()", e.sameTable());
}
