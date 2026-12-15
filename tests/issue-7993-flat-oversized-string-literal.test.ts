// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7993) A string literal longer than one `array.new_fixed` (10,000 code units) is built as one flat string on its
// first evaluation and returned from a cache global afterwards. The program checks every code unit against a
// concatenation of the same text and against node; the instrumented module counts how often each literal is built.

import { expect, it, vi } from "vitest";
import * as binaryEmitter from "../src/emit/binary.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, preparedOptions } from "./helpers/prepared-node-agreement.js";

const unit = (seed: number, i: number) => String.fromCharCode(32 + ((i * 7 + seed) % 90));
const pattern = (seed: number, length: number) => Array.from({ length }, (_, i) => unit(seed, i)).join("");
// The astral character's surrogates straddle the first piece boundary (code units 9,999 and 10,000).
const literals = {
  exact: pattern(1, 10000),
  oneOver: pattern(2, 10001),
  split: `${pattern(3, 9999)}\u{1F600}${pattern(4, 10000)}`,
  other: pattern(5, 15000),
};
const OVERSIZED = 3;

const source = `
  "use strict";
  var out = "";
  function note(value) { out += "|" + value; }
  function pattern(seed, length) {
    var s = "";
    for (var i = 0; i < length; i++) s += String.fromCharCode(32 + ((i * 7 + seed) % 90));
    return s;
  }
  function exact() { return ${JSON.stringify(literals.exact)}; }
  function oneOver() { return ${JSON.stringify(literals.oneOver)}; }
  function split() { return ${JSON.stringify(literals.split)}; }
  function other() { return ${JSON.stringify(literals.other)}; }
  function sum(s) {
    var total = 0;
    for (var i = 0; i < s.length; i++) total = (total * 31 + s.charCodeAt(i)) % 1000003;
    return total;
  }
  function check(read, expected) {
    var first = read(), second = read();
    note(first.length); note(sum(first)); note(sum(second));
    note(first === second); note(first === expected); note(second === expected);
    note(first.charCodeAt(9999)); note(first.charCodeAt(10000)); note(first.charCodeAt(first.length - 1));
    note(first.slice(9998, 10002) === expected.slice(9998, 10002));
    var keyed = {};
    keyed[first] = 7;
    note(keyed[expected]); note(keyed[second]); note(Object.keys(keyed)[0] === expected);
  }
  check(exact, pattern(1, 10000));
  check(oneOver, pattern(2, 10001));
  check(split, pattern(3, 9999) + "\\uD83D\\uDE00" + pattern(4, 10000));
  note(split().slice(9999, 10001) === "\\uD83D\\uDE00");
  check(other, pattern(5, 15000));
  note(other() === oneOver()); note(split() < other());
`;

it("evaluates oversized literals at every piece boundary as node does", async () => {
  await agreesWithNode(source);
}, 180_000);

/** Prepend to `body` the increment of a new exported counter `name`. */
function count(mod: WasmModule, name: string, body: Instr[]): void {
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  body.unshift(
    { op: "global.get", index },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "global.set", index },
  );
}

it("builds each oversized literal once, however often it is evaluated", async () => {
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileAfterRpc(source, {
      ...preparedOptions(),
      deferTopLevelInit: true,
    });
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(emission.mock.calls.at(-1)![0]);
    const materializers = mod.functions.filter((fn) => fn.name.startsWith("__strlit_materialize_"));
    expect(materializers).toHaveLength(OVERSIZED);
    for (const [index, fn] of materializers.entries()) {
      const build = fn.body.find((op) => op.op === "if");
      if (build?.op !== "if") throw new Error(`${fn.name} has no cached build`);
      expect(build.then.filter((op) => op.op === "array.new_default")).toHaveLength(1);
      count(mod, `calls${index}`, fn.body);
      count(mod, `builds${index}`, build.then);
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binaryEmitter.emitBinary(mod)));
    (exports.__module_init as () => void)();
    for (let index = 0; index < OVERSIZED; index++) {
      expect((exports[`calls${index}`] as WebAssembly.Global).value).toBeGreaterThanOrEqual(3);
      expect((exports[`builds${index}`] as WebAssembly.Global).value).toBe(1);
    }
  } finally {
    emission.mockRestore();
  }
}, 180_000);
