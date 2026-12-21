// #7998 revision: the Problem section's program, compiled on the Prepared standalone path with a deferred start-up;
// prints the globals, exports and the start-up function of the emitted module.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
const src = `export const table = { kind: 7 };
export let other = { kind: 9 };
export function sameTable(): number { return table === other ? 1 : 0; }`;
const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
  backend: "wasmgc",
  target: "standalone",
  deferTopLevelInit: true,
  optimize: false,
  sourceMap: false,
  allowJs: true,
  emitWat: true,
  skipSemanticDiagnostics: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
});
if (!r.success) {
  console.log("refused", JSON.stringify(r.errors.map((e) => e.message)));
  process.exit(0);
}
const wat = r.wat ?? "";
const lines = wat.split("\n");
console.log("wat lines", lines.length, "functions", lines.filter((l) => /^\s*\(func /.test(l)).length);
for (const [i, l] of lines.entries()) {
  if (/\(export /.test(l)) console.log(l.trim());
}
const init = lines.findIndex((l) => /\(func \$__module_init\b/.test(l));
if (init >= 0)
  console.log(
    lines
      .slice(init, init + 6)
      .map((l) => l.trim())
      .join("\n"),
  );
for (const l of lines) if (/^\s*\(global /.test(l) && /(table|other)/.test(l)) console.log(l.trim());
