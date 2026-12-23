// #7998 revision: the slice-2 test program for specializeModuleFields (review R2), on today's tree.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti, requiredPreparedAbortBodies } = await import(
  pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href
);
const attempt = (fn) => {
  try {
    return fn();
  } catch (error) {
    return "threw " + String(error?.message ?? error).slice(0, 60);
  }
};
const programs = {
  "swap assigns a new object": `export let table = { kind: 7 };
export function isSeven(): number { return table.kind === 7 ? 1 : 0; }
export function swap(): number { table = { kind: 9 }; return 1; }`,
  "swap assigns another binding's object": `export let table = { kind: 7 };
var spare = { kind: 9 };
export function isSeven(): number { return table.kind === 7 ? 1 : 0; }
export function swap(): number { table = spare; return 1; }`,
};
for (const [label, src] of Object.entries(programs))
  for (const deferTopLevelInit of [true, false]) {
    const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      deferTopLevelInit,
      optimize: false,
      sourceMap: false,
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    if (!r.success) {
      console.log(
        label,
        "defer",
        deferTopLevelInit,
        "refused:",
        JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300),
      );
      continue;
    }
    const m = new WebAssembly.Module(r.binary);
    const e = new WebAssembly.Instance(m, {}).exports;
    attempt(() => e.__module_init?.());
    console.log(
      label,
      "| defer",
      deferTopLevelInit,
      "| exports:",
      WebAssembly.Module.exports(m)
        .map((x) => x.name + ":" + x.kind)
        .join(","),
      "| aborts:",
      JSON.stringify((requiredPreparedAbortBodies(r) ?? []).map((row) => [row.name, String(row.detail).slice(0, 80)])),
      "| isSeven",
      attempt(() => e.isSeven()),
      "swap",
      attempt(() => e.swap()),
      "isSeven",
      attempt(() => e.isSeven()),
      "(node: 1 1 0)",
    );
  }
