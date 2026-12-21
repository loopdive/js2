// #7998 revision: an exported function with a primitive signature that reads `arguments` (a direct user of the
// argument-count reader, invocation-context-plan.ts:118-119), and a non-exported one called by an export.
//   cd <tree> && node --import tsx <this file> <tree>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
const { compileMulti, requiredPreparedAbortBodies } = await import(
  pathToFileURL(resolve(root, "src/test262/test262-prepared-entry.ts")).href
);
const compile = async (label, src) => {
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
    console.log(label, "refused:", JSON.stringify(r.errors.map((x) => x.message)).slice(0, 300));
    return;
  }
  const m = new WebAssembly.Module(r.binary);
  console.log(
    label,
    "exports:",
    WebAssembly.Module.exports(m)
      .map((e) => e.name + ":" + e.kind)
      .join(","),
  );
  const e = new WebAssembly.Instance(m, {}).exports;
  try {
    e.__module_init?.();
    console.log("  f(5) ->", e.f(5));
  } catch (err) {
    console.log("  threw", String(err?.message ?? err).slice(0, 120));
  }
  console.log(
    "  abort bodies:",
    JSON.stringify((requiredPreparedAbortBodies(r) ?? []).map((row) => [row.name, String(row.detail).slice(0, 90)])),
  );
  const lines = r.wat.split("\n");
  console.log(
    "  wat mentions arguments helper:",
    lines
      .filter((l) => /argumentsLength|__arguments|argc/.test(l))
      .slice(0, 6)
      .join(" | "),
  );
};
await compile(
  "typed export reads arguments.length",
  `export function f(a: number): number { return arguments.length; }\nvar box = { v: 1 };`,
);
await compile(
  "untyped helper reads arguments, typed export calls it",
  `function n() { return arguments.length; }\nexport function f(a: number): number { return n(a, a) + a; }\nvar box = { v: 1 };`,
);
await compile(
  "typed export reads +arguments.length",
  `export function f(a: number): number { return +arguments.length; }\nexport var box = { v: 1 };`,
);
await compile(
  "untyped helper reads arguments, typed export converts",
  `function n() { return arguments.length; }\nexport function f(a: number): number { return +n(a, a) + a; }\nexport var box = { v: 1 };`,
);
