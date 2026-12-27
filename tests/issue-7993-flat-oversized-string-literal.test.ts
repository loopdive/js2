// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7993) A string literal longer than one `array.new_fixed` (10,000 code units) is built as one flat string on its
// first evaluation and returned from a module global afterwards. The program checks every code unit against a
// concatenation of the same text and against node; the instrumented module counts how often each literal is built.

import { expect, it, vi } from "vitest";
import {
  declareNativeStringLiteralResources,
  reserveNativeStringLiteralResources,
} from "../src/backend/wasmgc/resources/native-string-literals.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { createEmptyModule, type WasmModule } from "../src/ir/types.js";
import { nativeStringLiteralHash } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, preparedOptions } from "./helpers/prepared-node-agreement.js";
import { lastEmitted } from "./helpers/emitted-module.js";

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
    const mod = structuredClone(lastEmitted(emission)!);
    const materializers = mod.functions.filter((fn) => fn.name.startsWith("__strlit_materialize_"));
    expect(materializers).toHaveLength(OVERSIZED);
    const hashes: number[] = [];
    for (const [index, fn] of materializers.entries()) {
      // Read the global; build into it only when it is null; return the global, never a fresh value.
      expect(fn.body.map(({ op }) => op)).toEqual(["global.get", "ref.is_null", "if", "global.get", "ref.as_non_null"]);
      const [check, , build, read] = fn.body;
      if (check?.op !== "global.get" || build?.op !== "if" || read?.op !== "global.get") throw new Error(fn.name);
      expect(read.index).toBe(check.index);
      expect(build.then.at(-1)).toEqual({ op: "global.set", index: check.index });
      expect(build.then.filter((op) => op.op === "array.new_default")).toHaveLength(1);
      // The flat string is the hashed literal type of its chunks, with the hash of the whole text.
      const chunk = build.then.find((op) => op.op === "global.get");
      if (chunk?.op !== "global.get") throw new Error(`${fn.name} copies no chunk`);
      const hashed = mod.globals[chunk.index]!.init.at(-1);
      expect(build.then.at(-2)).toEqual(hashed);
      const hash = build.then.at(-7);
      if (hash?.op !== "i32.const") throw new Error(`${fn.name} has no literal hash`);
      hashes.push(hash.value);
      count(mod, `calls${index}`, fn.body);
      count(mod, `builds${index}`, build.then);
    }
    expect(hashes.sort()).toEqual(
      [literals.oneOver, literals.split, literals.other].map((text) => nativeStringLiteralHash(text)).sort(),
    );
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

// (#7993) The flat global's key cannot equal another literal's key, here the one whose text ends in ":cache"
// (the first version spelled the flat key `<literal key>:cache`).
const colliding = [pattern(6, 10001), `${pattern(6, 10001)}:cache`];

it("declares distinct keys for literals whose texts differ by a key suffix", () => {
  const tx = new PhysicalModuleReservations(createEmptyModule());
  const pack = reserveNativeStringLiteralResources(tx, {
    key: "strings",
    utf8Storage: false,
    literals: colliding.map((value) => ({ value })),
  });
  expect(pack.literals.map((binding) => binding.kind)).toEqual(["callable", "callable"]);
  tx.freezeReservations();
});

// The rule behind the case above: literal keys and flat-global keys live in disjoint prefix spaces, whatever the text.
it.each([false, true])("keeps flat-global keys out of the literal key space (utf8Storage %s)", (utf8Storage) => {
  const owner = "strings";
  const oversized = pattern(6, 10001);
  const texts = [oversized, `${oversized}:cache`, `${oversized}:flat`, `__strlit_flat:${oversized}`, "short"];
  const recipe = declareNativeStringLiteralResources({
    key: owner,
    utf8Storage,
    literals: texts.map((value) => ({ value, encoding: "ascii" as const })),
  });
  const keysOf = (roles: readonly string[]) =>
    recipe.declarations
      .filter(({ role }) => roles.includes(role[0]))
      .map(({ key }) => {
        const colon = key.indexOf(":");
        expect(key.slice(0, colon)).toBe(owner);
        return key.slice(colon + 1);
      });
  const literalKeys = keysOf(["literal-global", "literal-materializer"]);
  const flatKeys = keysOf(["literal-flat"]);
  const literalPrefix = /^(u8|u16|__strlit_materialize):/;
  // Oversized literals' keys run past 10,000 code units: a failure prints a long key as its first 40 and its length.
  const shortened = (keys: readonly string[]) =>
    keys.map((key) => (key.length > 40 ? `${key.slice(0, 40)}… (${key.length})` : key));
  expect(flatKeys).toHaveLength(4);
  expect(shortened(literalKeys.filter((key) => !literalPrefix.test(key)))).toEqual([]);
  expect(shortened(flatKeys.filter((key) => literalPrefix.test(key)))).toEqual([]);
});

const [first, second] = colliding.map((text) => JSON.stringify(text));
it.each([
  ["in source order", `var a = ${first}, b = ${second};`],
  ["in reverse source order", `var b = ${second}, a = ${first};`],
  ["with the second folded from a concatenation", `var a = ${first}, b = ${first} + ":cache";`],
])(
  "compiles and runs two oversized literals whose texts differ by a key suffix, %s",
  async (_, declarations) => {
    await agreesWithNode(`
    var out = "";
    ${declarations}
    out += a.length + "|" + b.length + "|" + (b.slice(0, a.length) === a) + "|" + b.slice(a.length);
  `);
  },
  180_000,
);
