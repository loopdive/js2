// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8862 — a module's top-level `var x;` or `let x;` is `undefined`, also where the module has no statement to run.
import { afterEach, expect, it, vi } from "vitest";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

/** What `run` of the last ES module of `files` returns. */
async function runModule(files: Record<string, string>, target: "standalone" | "wasi" = "standalone"): Promise<number> {
  const result = await compileMultiAfterRpc(files, Object.keys(files).at(-1)!, {
    ...preparedOptions(),
    skipSemanticDiagnostics: true,
    target,
  });
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary), {});
  const { __module_init: init, run } = exports as Record<string, () => number>;
  init?.();
  return run!();
}

it.each(["var", "let"])("`%s x;` as the only declaration beside functions", async (kind) => {
  const run = (body: string) =>
    runModule({ "entry.js": `${kind} x; function read() { return x; } export function run() { ${body} }` });
  expect(await run("return Number(read() === undefined);")).toBe(1);
  expect(await run("return Number(read() === null);")).toBe(0);
  expect(await run("return Number(typeof x === 'undefined');")).toBe(1);
  expect(await run("const before = read() === undefined; x = 4; return Number((before ? 10 : 0) + read());")).toBe(14);
  expect(await run("if (!x) x = { n: 1 }; x.n++; return Number(x.n);")).toBe(2);
});

it("beside statements, and in an imported module", async () => {
  expect(
    await runModule({
      "a.js": "let L; var V; export function f() { return L === undefined && V === undefined; }",
      "entry.js": `import { f } from "./a.js"; let t; for (const v of [1, 2, 3]) t = v;
export function run() { return Number(f()) * 10 + Number(t); }`,
    }),
  ).toBe(13);
});

it("a read before the `let` still throws", async () => {
  expect(
    await runModule({
      "entry.js": `function g() { return x; } let r = 0; try { g(); } catch (e) { r = e instanceof ReferenceError ? 1 : 2; }
let x; export function run() { return r * 10 + Number(x === undefined); }`,
    }),
  ).toBe(11);
  expect(
    await runModule({
      "entry.js": `function g() { x = 1; } let r = 0; try { g(); } catch (e) { r += 1; } try { typeof x; } catch (e) { r += 1; }
let x; export function run() { return r; }`,
    }),
  ).toBe(2);
});

it("a typed variable needs no init, which WASI could not run", async () => {
  const files = { "entry.ts": "var n: number; export function run(): number { n = 2; return n; }" };
  expect(await runModule(files, "wasi")).toBe(2);
  expect(await runModule(files)).toBe(2);
});
