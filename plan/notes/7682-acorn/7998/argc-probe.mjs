// #7998 polish: the S-test program for the invocation-context hazard (checker finding 2).
// Start-up code (so slice 1 builds an entry) and only scalar exports (so the closed-module passes run).
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti, requiredPreparedAbortBodies } = await import(
  pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href
);
const src = `var seed = 1; seed = seed + 1;\nexport function f(a: number): number { return +arguments.length + seed; }`;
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
  console.log("refused", JSON.stringify(r.errors.map((x) => x.message)));
  process.exit(0);
}
const m = new WebAssembly.Module(r.binary);
console.log(
  "imports",
  WebAssembly.Module.imports(m).length,
  "exports",
  WebAssembly.Module.exports(m)
    .map((e) => e.name + ":" + e.kind)
    .join(","),
);
console.log("abort bodies", JSON.stringify(requiredPreparedAbortBodies(r) ?? []));
const wat = r.wat ?? "";
console.log(
  "params anyref",
  (wat.match(/\(param[^)]*anyref/g) ?? []).length,
  "externref",
  (wat.match(/\(param[^)]*externref/g) ?? []).length,
);
const e = new WebAssembly.Instance(m, {}).exports;
const call = (fn) => {
  try {
    return fn();
  } catch (x) {
    return "threw " + (x?.constructor?.name ?? "") + " " + String(x?.message ?? x).slice(0, 80);
  }
};
console.log(
  "f(5) before __module_init:",
  call(() => e.f(5)),
);
console.log(
  "__module_init:",
  call(() => e.__module_init()),
);
console.log(
  "f(5) after:",
  call(() => e.f(5)),
);
// Node's answer for the same program, as JavaScript.
const seed = 2;
function f(a) {
  return +arguments.length + seed;
}
console.log("node f(5):", f(5));
const lines = wat.split("\n");
const start = lines.findIndex((l) => /^\s*\(func \$f\b/.test(l));
console.log("--- $f body (first 40 lines)");
console.log(lines.slice(start, start + 40).join("\n"));
for (const name of ["__argc", "argumentsLength", "__arguments"])
  console.log(name, "mentions", wat.split(name).length - 1);
const funcStarts = lines.flatMap((l, i) => (/^\s*\(func /.test(l) ? [i] : []));
const at = funcStarts[13];
console.log("--- function 13 (the callee of $f)");
console.log(lines.slice(at, Math.min(at + 30, funcStarts[14] ?? at + 30)).join("\n"));
console.log("--- __argc lines:", lines.filter((l) => l.includes("__argc")).join(" | "));
