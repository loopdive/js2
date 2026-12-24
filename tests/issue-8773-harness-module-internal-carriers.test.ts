// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8773 — the module the test262 worker runs goes through the same last back-end step as a user's module.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readThrownValue } from "../scripts/lib/wasm-exn-render.mjs";
import { internalGcCarriers } from "../src/backend/wasmgc/program/internal-gc-carriers.js";
import { createEmptyModule, type ValType } from "../src/ir/types.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The inspection options of `scripts/test262-worker.mjs`, read from it: one added there is covered here. */
function workerInspection(): object {
  const worker = readFileSync(new URL("../scripts/test262-worker.mjs", import.meta.url), "utf8");
  const literal = /^const HARNESS_INSPECTION = (\{.*\});$/m.exec(worker)?.[1];
  expect(literal).toBeDefined();
  return new Function(`return ${literal};`)() as object;
}

const compile = async (source: string, options: object) => {
  const result = await compileAfterRpc(source, { ...runnerOptions(), ...options, emitWat: true });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
};
/** Makes the program hold a realm: only then has the module a reader. */
const REALM = `var unused = new TypeError("unused");`;
const EXTERN_CONVERSION = /extern\.convert_any|any\.convert_extern/;

it("holds its values in their internal form with the worker's options", async () => {
  const inspection = workerInspection();
  expect(inspection).toMatchObject({ exceptionKindExport: true });
  const result = await compile("var o = { x: 7 }; if (o.x !== 7) throw 1; throw new TypeError('no');", inspection);
  expect(result.wat).not.toMatch(EXTERN_CONVERSION);
  expect(result.wat).toContain("__exn_render_kind");
}, 180000);

it.each([
  ["an error", `throw new RangeError("TypeError");`, ["RangeError"], undefined],
  ["an instance of a function", `function Own() {} throw new Own();`, ["Own"], undefined],
  ["an instance of a class", `class Own extends Error {} throw new Own();`, ["Error", "Own"], undefined],
  ["a small integer", `${REALM} throw 7;`, [], "7"],
  ["a string", `${REALM} throw "TypeError: x";`, [], undefined],
  ["null", `${REALM} throw null;`, [], undefined],
])(
  "reads the thrown value: %s",
  async (_kind, source, kinds, text) => {
    const { instance } = instantiatePreparedArtifact(await compile(source, workerInspection()));
    expect(instance.exports.__exn_render_kind).toBeTypeOf("function");
    let thrown: unknown;
    try {
      (instance.exports.__module_init as () => void)();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(WebAssembly.Exception);
    const reading = readThrownValue(thrown, { instance });
    expect(new Set(reading.kinds)).toEqual(new Set(kinds));
    if (text !== undefined) expect(reading.text).toBe(text);
  },
  180000,
);

it("keeps the rule for any other export with a reference", () => {
  const externref: ValType = { kind: "externref" };
  const module = createEmptyModule();
  module.types.push({ kind: "func", params: [externref], results: [{ kind: "i32" }] });
  for (const [index, name] of ["reader", "own"].entries()) {
    module.functions.push({
      name,
      typeIdx: 0,
      exported: true,
      locals: [],
      body: [{ op: "local.get", index: 0 }, { op: "value.to_object" }, { op: "object.is_null" }],
    });
    module.exports.push({ name, desc: { kind: "func", index } });
  }
  module.javaScriptExports = new Set(["reader"]);
  expect(internalGcCarriers(module)).toBe(module);
  module.exports.pop();
  expect(internalGcCarriers(module).types[0]).toMatchObject({ params: [{ kind: "anyref" }] });
});
