// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1277: the exports of a CommonJS entry file.

import { describe, expect, it } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";
import { projectExports } from "./helpers/on-disk.js";

const load = (source: string) => projectExports({ "entry.js": source });

describe("#1277 the exports of a CommonJS entry file", () => {
  it("module.exports = function", async () => {
    const { default: identity } = await load(`function identity(value) { return value; }
module.exports = identity;`);
    expect(identity(42)).toBe(42);
  });

  it("module.exports = { a, name: b }", async () => {
    const { inc, less } = await load(`function inc(x) { return x + 1; }
function dec(x) { return x - 1; }
module.exports = { inc, less: dec };`);
    expect([inc(5), less(5)]).toEqual([6, 4]);
  });

  // Only the object literal names exports so far: known gap of issue 8896.
  it.fails("exports.name = function", async () => {
    const { add } = await load(`exports.add = function (a, b) { return a + b; };`);
    expect(add(2, 3)).toBe(5);
  });
});

describe("#1277 named exports of an ES module", () => {
  itAnswersAsNode([
    [
      "export { ident } — exports as ident (JS mode)",
      `function identity(v) { return v; }
export { identity };`,
      { identity: [42] },
    ],
    [
      "export { ident as alias } — exports under alias",
      `function identity(v) { return v; }
export { identity as id };`,
      { id: [99] },
    ],
    [
      "export { a, b } — multi-spec named export",
      `function inc(x) { return x + 1; }
function dec(x) { return x - 1; }
export { inc, dec };`,
      { inc: [5], dec: [5] },
    ],
  ]);
});
