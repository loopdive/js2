// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { Aborts, evaluatedCommonJs, loadedCommonJs } from "../src/cjs-module-loader.ts";
import { UNSUPPORTED_PREFIX } from "../src/ir/control-flow/unsupported-throws.ts";
import { unsupportedCall } from "../src/shared/contracts/unsupported-call.ts";
import { ts } from "../src/ts-api.ts";

async function load(text: string, files = {}, edges = {}) {
  const entry = "entry.js";
  const script = await programScript({
    entry,
    files: { [entry]: text, ...files },
    projectResolutions: { [entry]: edges },
  });
  const globals = createContext();
  runInContext(script, globals);
  return globals[SCRIPT_GLOBAL];
}

it.each([false, true])("defers only the unsupported operations in the CommonJS loader (lazy = %s)", async (lazy) => {
  const source = ts.createSourceFile(
    "entry.js",
    `let __cjs_unsupported_require_of_a_computed_name = 0;
     module.exports = {
       known: require("./dep"),
       read(id) { return require((++__cjs_unsupported_require_of_a_computed_name, id)); },
       calls() { return __cjs_unsupported_require_of_a_computed_name; },
       file() { return __filename; }
     };`,
    ts.ScriptTarget.Latest,
    true,
  );
  const links = { linked: new Set(["./dep"]), entryIsEsModule: true };
  const text = lazy ? loadedCommonJs(source, links, undefined) : evaluatedCommonJs(source, links);
  expect(text).toContain(unsupportedCall("require of a computed name"));
  const api = await load(text, { dep: "export function __cjs_load() { return 42; }" });
  const mod = api.__cjs_load();
  expect(mod.calls()).toBe(0);
  expect(mod.read("./dep")).toBe(mod.known);
  expect(mod.known).toBe(42);
  expect(() => mod.read("./unknown")).toThrow("require of a computed name");
  expect(mod.calls()).toBe(2);
  expect(() => mod.file()).toThrow("__filename");
});

const marker = "js2-unsupported:probe";
const aborts = new Aborts(ts.createSourceFile("probe.js", "", ts.ScriptTarget.Latest));
const probe = aborts.name("probe");
const helper = aborts.functions.get(probe)!;
const use = `${helper}export const run = ${probe};`;

it.each(["__js2_cold_Error", "__js2_cold_Err\\u006fr", "__js2_cold_Err\\u{6f}r"])(
  "uses the realm's original Error despite a global replacement and shadowing of Error, globalThis and %s",
  async (binding) => {
    const source = ts.createSourceFile(
      "entry.js",
      `const dep = require("./change");
     let calls = 0;
     const Error = class { constructor() { calls++; } };
     const globalThis = { Error };
     const ${binding} = Error;
     module.exports = id => {
       try { require(id); } catch (e) {
         return [calls, dep.calls(), e.constructor === dep.original, e.message];
       }
     };`,
      ts.ScriptTarget.Latest,
      true,
    );
    const text = evaluatedCommonJs(source, { linked: new Set(["./change"]), entryIsEsModule: true });
    const api = await load(text, {
      change: `const original = Error;
      let calls = 0;
      globalThis.Error = class { constructor() { calls++; } };
      export function __cjs_load() { return { original, calls: () => calls }; }`,
    });
    expect(api.__cjs_load()("unknown")).toEqual([
      0,
      0,
      true,
      `${UNSUPPORTED_PREFIX}require of a computed name (entry.js:3:3)`,
    ]);
  },
);

it("keeps a missing entry distinct from the injected binding", async () => {
  const entry = "__js2_cold_Error";
  await expect(programScript({ entry, files: { "other.js": helper } })).rejects.toThrow(
    `${entry} is not a file of the program`,
  );
});

it("lets the script catch a synchronous error even when bundled for a free require", async () => {
  const api = await load(`${helper}
    export function run() {
      try { ${probe}(); } catch (error) { return [error.name, error.message]; }
    }
    export function open() { return require("stream"); }`);
  expect(api.run()).toEqual(["Error", `${UNSUPPORTED_PREFIX}probe (entry.js:2:3)`]);
  expect(() => api.open()).toThrow("require is not defined");
});

it("preserves helper text in user strings and ordinary functions with similar names", async () => {
  const api = await load(`export const text = \`${helper}\`;
    export function __cjs_unsupported_probe() { return 17; }`);
  expect(api.text).toBe(helper);
  expect(api.__cjs_unsupported_probe()).toBe(17);
});

it("honors supplied dynamic imports even for a reserved name", async () => {
  const data = "export const value = 42;";
  for (const api of [
    await load(use, { [marker]: data }),
    await load(use, { "actual.js": data }, { [marker]: "actual.js" }),
  ])
    await expect(api.run()).resolves.toMatchObject({ value: 42 });
  await expect(load(use, {}, { [marker]: "missing.js" })).rejects.toThrow("is not a file of the program");
});

it.each([
  `import "${marker}";`,
  `export const run = () => ${unsupportedCall("probe")};`,
  `function __cjs_unsupported_probe() { return import("./missing"); }`,
  `function __cjs_unsupported_probe() { effect(); return ${unsupportedCall("probe")}; }`,
  `function __cjs_unsupported_other() { return ${unsupportedCall("probe")}; }`,
])("leaves missing dependencies as bundle errors in %s", async (source) => {
  await expect(load(source)).rejects.toThrow("is not a file of the program");
});

it("keeps a missing require beside a generated helper visible", async () => {
  await expect(load(`${helper}export const run = () => require("./missing");`)).rejects.toThrow(
    "./missing is not a file of the program",
  );
});
