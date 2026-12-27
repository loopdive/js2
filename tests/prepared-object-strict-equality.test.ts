// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { lastEmitted } from "./helpers/emitted-module.js";

it("compares native objects and closures by identity before the primitive strict-equality arms", async () => {
  const subject = `
    var object = { type: 1, start: 2, end: 3 };
    var other = { type: 1, start: 2, end: 3 };
    var closure = function() { return 7; };
    var another = function() { return 7; };
    var trace = 0;
    var holder = {
      get left() { trace = trace * 10 + 1; return object; },
      get right() { trace = trace * 10 + 2; return closure; },
    };
    function pick(i) {
      switch (i) {
        case 0: return object;
        case 1: return other;
        case 2: return closure;
        case 3: return another;
        case 4: return 0 / 0;
        case 5: return -0;
        case 6: return 0;
        case 7: return 1.5;
        case 8: return "a" + "b";
        case 9: return "ab";
        case 10: return BigInt("8796093022208");
        case 11: return BigInt("0x80000000000");
        case 12: return null;
        case 13: return undefined;
        case 14: return true;
        default: return 8796093022208;
      }
    }
    function compare(a, b) { return a === b; }
    function probe(a, b) { return +compare(pick(a), pick(b)); }
    function getters() { trace = 0; return +compare(holder.left, holder.right) + trace * 10; }
  `;
  const driver = `
    import { probe, getters } from "./scanner.mjs";
    export function test(a: number, b: number): number { return +probe(a, b); }
    export function getterTest(): number { return +getters(); }
  `;
  const emit = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject + "\nexport { probe, getters };", driver);
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(emit);
    const fn = mod?.functions.find(({ name }) => name === "__js_strict_eq");
    if (!mod || !fn) throw new Error("Missing compiled strict equality helper");
    const guard = fn.body.findIndex((op) => op.op === "i32.or");
    const testObject = fn.body[guard - 3];
    const testClosure = fn.body[guard - 1];
    if (testObject?.op !== "ref.test" || testClosure?.op !== "ref.test") throw new Error("Missing object guard");
    const physical = indexPhysicalTypes(mod.types).entries;
    expect(physical[Number(testObject.typeIdx)]?.definition).toMatchObject({ name: "$Object" });
    expect(physical[Number(testClosure.typeIdx)]?.definition).toMatchObject({ kind: "struct" });
    const fast = fn.body[guard + 1];
    expect(fast).toMatchObject({ op: "if", then: expect.arrayContaining([{ op: "return" }]) });

    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
    (exports.__module_init as () => void)();
    const [expected, expectedGetters] = runInNewContext(subject + "\n[probe, getters]") as [
      (a: number, b: number) => number,
      () => number,
    ];
    for (let a = 0; a < 16; a++) {
      for (let b = 0; b < 16; b++) {
        expect((exports.test as (a: number, b: number) => number)(a, b), `${a}/${b}`).toBe(expected(a, b));
      }
    }
    expect((exports.getterTest as () => number)()).toBe(expectedGetters());
  } finally {
    emit.mockRestore();
  }
}, 60_000);
