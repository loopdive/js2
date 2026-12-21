// #7998 revision: re-run the Problem table and the review's counterexamples on a given tree.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti } = await import(pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href);
const attempt = (label, fn) => {
  try {
    console.log(label, "->", fn());
  } catch (error) {
    console.log(label, "-> threw", error?.constructor?.name, String(error?.message ?? error).slice(0, 100));
  }
};
const compile = async (src, extra = {}) => {
  const r = await compileMulti({ "driver.ts": src }, "driver.ts", {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    ...extra,
  });
  if (!r.success) {
    console.log("compile failed:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 400));
    return undefined;
  }
  const m = new WebAssembly.Module(r.binary);
  console.log(
    "imports:",
    WebAssembly.Module.imports(m).length,
    "exports:",
    WebAssembly.Module.exports(m)
      .map((e) => e.name + ":" + e.kind)
      .join(","),
  );
  return m;
};
const instance = (m) => new WebAssembly.Instance(m, {}).exports;

console.log("=== row 1: an export called before __module_init");
{
  const m = await compile(
    `var counter = 10; export function count(): number { counter = counter + 1; return counter; }`,
  );
  if (m) {
    const e = instance(m);
    attempt("count() before init", () => e.count());
    attempt("__module_init()", () => e.__module_init());
    attempt("count() after init", () => e.count());
  }
}
console.log("=== row 2: __module_init twice");
{
  const m = await compile(`var only = { tag: 1 }; var keep;
export function remember(): number { keep = only; return 1; }
export function stillSame(): number { return keep === only ? 1 : 0; }`);
  if (m) {
    const e = instance(m);
    e.__module_init();
    attempt("remember()", () => e.remember());
    attempt("stillSame() after one init", () => e.stillSame());
    attempt("second __module_init()", () => e.__module_init());
    attempt("stillSame() after a second init", () => e.stillSame());
  }
}
console.log("=== row 3a: start-up throws midway");
{
  const m = await compile(`var Table = { kind: 0 }; var input = null;
function mustHave(x) { return x.length; }
var size = mustHave(input);
Table.kind = 7;
export function kindIsSeven(): number { return Table.kind === 7 ? 1 : 0; }`);
  if (m) {
    const e = instance(m);
    attempt("__module_init()", () => e.__module_init());
    attempt("kindIsSeven() afterwards", () => e.kindIsSeven());
    attempt("second __module_init()", () => e.__module_init());
  }
}
console.log("=== row 3b: start-up traps (stack overflow)");
{
  const m = await compile(`var Table = { kind: 0 };
function f(n) { return f(n + 1) + 1; }
var deep = f(0);
Table.kind = 7;
export function kindIsSeven(): number { return Table.kind === 7 ? 1 : 0; }`);
  if (m) {
    const e = instance(m);
    attempt("__module_init()", () => e.__module_init());
    attempt("kindIsSeven() afterwards", () => e.kindIsSeven());
  }
}
console.log("=== row 4: the host writes an exported const binding (the Problem's program)");
{
  const m = await compile(`export const table = { kind: 7 };
export let other = { kind: 9 };
export function sameTable(): number { return table === other ? 1 : 0; }`);
  if (m) {
    const e = instance(m);
    e.__module_init();
    attempt("sameTable()", () => e.sameTable());
    attempt("host: table.value = other.value", () => {
      e.table.value = e.other.value;
      return "accepted";
    });
    attempt("sameTable() after", () => e.sameTable());
  }
}
console.log("=== row 4b: the host writes an exported var");
{
  const m = await compile(`export var limit = 7; export function readLimit(): number { return limit + 1; }`);
  if (m) {
    const e = instance(m);
    e.__module_init();
    attempt("readLimit()", () => e.readLimit());
    attempt("host: limit.value = 1e9", () => {
      e.limit.value = 1e9;
      return "accepted";
    });
    attempt("readLimit() after", () => e.readLimit());
  }
}
console.log("=== R7: an exported function declaration the program reassigns (Node: f() -> 2)");
{
  const m = await compile(`export function f() { return 1; }
f = function () { return 2; };`);
  if (m) {
    const e = instance(m);
    attempt("typeof f", () => typeof e.f);
    attempt("f() before init", () => (typeof e.f === "function" ? e.f() : "not a function"));
    e.__module_init();
    attempt("f() after init", () => (typeof e.f === "function" ? e.f() : e.f.value));
  }
}
console.log("=== R7b: same with a primitive signature (Node: f() -> 2)");
{
  const m = await compile(`export function f(): number { return 1; }
f = function (): number { return 2; };`);
  if (m) {
    const e = instance(m);
    e.__module_init();
    attempt("f() after init", () => (typeof e.f === "function" ? e.f() : e.f.value));
  }
}
console.log("=== a function exported as its value (#7833)");
{
  const m = await compile(`export function wrap(o) { return o; }`);
  if (m) {
    const e = instance(m);
    attempt(
      "kind of wrap",
      () =>
        typeof e.wrap +
        (e.wrap instanceof WebAssembly.Global
          ? " Global " + (e.wrap.value === null ? "null" : typeof e.wrap.value)
          : ""),
    );
  }
}
console.log("=== two export names, one function");
{
  const m = await compile(`function run(): number { return 3; } export { run, run as again };`);
  if (m) {
    const d = WebAssembly.Module.exports(m);
    console.log("exports:", JSON.stringify(d));
  }
}
console.log("=== target wasi");
for (const defer of [true, false]) {
  const r = await compileMulti(
    { "driver.ts": `var n: number = 1; n = n + 1; export function get(): number { return n; }` },
    "driver.ts",
    {
      backend: "wasmgc",
      target: "wasi",
      deferTopLevelInit: defer,
      optimize: false,
      sourceMap: false,
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
  );
  console.log(
    "defer",
    defer,
    r.success ? "compiled" : "refused: " + JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300),
  );
}
console.log("=== target wasi, no start-up code, exported binding");
{
  const r = await compileMulti(
    { "driver.ts": `export const k = 5; export function get(): number { return 1; }` },
    "driver.ts",
    {
      backend: "wasmgc",
      target: "wasi",
      optimize: false,
      sourceMap: false,
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
  );
  if (!r.success) console.log("refused: " + JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300));
  else {
    const m = new WebAssembly.Module(r.binary);
    console.log(
      "imports:",
      JSON.stringify(WebAssembly.Module.imports(m)),
      "exports:",
      WebAssembly.Module.exports(m)
        .map((e) => e.name + ":" + e.kind)
        .join(","),
    );
  }
}
