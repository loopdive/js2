// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8658) A function that reads `this` beside one of one more argument that does not: passing `this` as an argument
// gives both the same signature. The program keeps the argument, and each function still sees its own call.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const program = `
  var out = "";
  function note(value) { out += "|" + value; }
  function C(n) { this.n = n; }
  C.prototype.two = function(x, y) { return this.n + x + y; };
  C.prototype.counted = function(x, y) { return this.n + ":" + arguments.length + ":" + arguments[2]; };
  var plain = function(x, y, z) { return x + "," + y + "," + z; };
  var counts = function(x, y, z) { return arguments.length + "/" + arguments[3]; };
  var throws = function(x, y, z) { throw x + y + z; };
  var a = new C(5), b = new C(7), all = [plain, counts, a.two, a.counted];

  note(a.two(1, 2)); note(b.two.call(a, 1, 2)); note(a.counted(1)); note(a.counted(1, 2, 3));
  for (var i = 0; i < all.length; i++) { note(all[i].call(b, 1, 2, 3, 4)); note(all[i].apply(a, [8])); }
  a.plain = plain; a.counts = counts; note(a.plain(1, 2)); note(a.counts(1, 2, 3, 4)); note(a.two(3, 4));
  C.prototype.nested = function(x, y) {
    var first = plain(this.n, x, y);
    try { throws(this.n, x, y); } catch (e) { first += "!" + e; }
    return first + this.n + b.two(x, y) + this.n;
  };
  note(a.nested(1, 2)); note([3, 1, 2].map(counts)[2]);
`;

it("keeps this an argument beside a function of one more argument, and answers as node", async () => {
  const answer = nodeOut(program);
  const checked = `${program}\nif (out !== ${JSON.stringify(answer)}) throw out;`;
  const result = await compile(checked, { ...runnerOptions(), emitWat: true }, undefined, "refuse");
  expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
  // The helper that answers a call's `this` takes it as an argument, where it would read the global variable.
  const [, type] = /\(func \$__closure_receiver \(type (\d+)\)/.exec(result.wat!)!;
  expect(result.wat).toContain(`(type $type${type} (func (param eqref) (result eqref)))`);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary));
  expect(() => (exports.__module_init as () => void)()).not.toThrow();
}, 120_000);
