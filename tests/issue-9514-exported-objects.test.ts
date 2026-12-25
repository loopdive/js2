// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9514 — a module that exports objects and functions goes through every back-end step, as one that exports numbers.
import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileDeferredModule } from "./helpers/prepared-node-agreement.js";

const LIBRARY = `
  function Shape(width) { this.width = width; }
  Shape.prototype.area = function () { return this.width * options.depth; };
  const options = { depth: 3 }, list = [1, 2], text = "abc", half = 0.5, nothing = null;
  let live = 1;
  export function run() {
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += new Shape(i).area() + list.length;
    live = { sum };
    return sum;
  }
  export { Shape, options, options as same, list, text, half, nothing, live };
`;

const instantiate = async (backend: "wasmgc" | "linear") => {
  const target = backend === "linear" ? "linear" : "standalone";
  const result = await compileDeferredModule(LIBRARY, { backend, target, fileName: "test.js", emitWat: true });
  const { exports } = instantiatePreparedArtifact(result).instance;
  (exports.__module_init as () => void)();
  const value = (name: string) => (exports[name] as WebAssembly.Global).value as unknown;
  return { wat: result.wat, run: exports.run as () => number, value };
};

it("holds its values in their internal form, and JavaScript sees them as before", async () => {
  const { wat, run, value } = await instantiate("wasmgc");
  expect(wat).not.toMatch(/extern\.convert_any|any\.convert_extern/);
  expect(run()).toBe(26);
  expect([value("half"), value("nothing")]).toEqual([0.5, null]);
  // An assertion library cannot print an object of a module, so these compare here.
  expect(["Shape", "options", "list", "text", "live"].map((name) => typeof value(name))).toEqual(
    Array(5).fill("object"),
  );
  expect([value("options") === value("same"), value("options") === value("list")]).toEqual([true, false]);
}, 120000);

it("reads properties without the general lookup on linear memory, too", async () => {
  const { wat, run } = await instantiate("linear");
  expect(wat).toContain("__get_with_property_read_base");
  expect(run()).toBe(26);
}, 120000);
