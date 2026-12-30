// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441) Linear memory frees what a program no longer keeps from one call to the next, and has no collector for a
// program that keeps nothing.
import { describe, expect, it, vi } from "vitest";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { callOnFullStack } from "./helpers/full-stack.js";
import { compiledForLinearMemory, type WithMemory } from "./helpers/linear-memory.js";
import { linearProgramOnPage } from "./helpers/linear-page-program.js";
import {
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  reserveBodies,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

const ANY: ValType = { kind: "anyref" };
const MEGABYTE = 2 ** 20;

/** A list of boxes in a global and `waste`, which leaves a sequence of as many zeros behind as its input says. */
function chain(tx: PhysicalModuleReservations): void {
  const box = reserveRecord(tx, "box", [I32, ANY]);
  const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
  const [last, wasted] = [box, zeros].map((type, index) =>
    tx.reserveGlobal(`global${index}`, `global${index}`, nullable(type), true),
  );
  const read: NeutralInstr = { op: "global.get", index: 0 };
  const field = (index: number): NeutralInstr => ({ op: "record.get", type: box, field: index });
  const fill = reserveBodies(tx, {
    keep: [INPUT, read, { op: "record.new", type: box }, { op: "global.set", index: 0 }, INPUT],
    waste: [INPUT, { op: "sequence.new_default", type: zeros }, { op: "global.set", index: 1 }, INPUT],
    newest: [read, field(0)],
    second: [read, field(1), { op: "object.as", type: box }, field(0)],
  });
  tx.freezeReservations();
  tx.fillGlobal(last!, [{ op: "object.null", type: box }]);
  tx.fillGlobal(wasted!, [{ op: "object.null", type: zeros }]);
  fill();
}

describe("#9441 what a program keeps", () => {
  it("moves mixed runs of references, preserving gaps and both ends of each run", () => {
    let count = 0;
    const build = (tx: PhysicalModuleReservations) => {
      const box = reserveRecord(tx, "cell", [I32]);
      const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
      const fields = [
        I32,
        ...Array<ValType>(9).fill(nullable(box)),
        I32,
        ...Array<ValType>(8).fill(ANY),
        I32,
        ...Array.from({ length: 7 }, () => [nullable(box), nullable(box), I32]).flat(),
        nullable(box),
        I32,
        I32,
        ...Array.from({ length: 6 }, () => [ANY, ANY, I32]).flat(),
        ANY,
        I32,
        I32,
        ...Array.from({ length: 8 }, () => [nullable(box), I32]).flat(),
        I32,
        ...Array.from({ length: 6 }, () => [ANY, I32]).flat(),
      ];
      count = fields.length;
      const row = reserveRecord(tx, "row", fields);
      const root = tx.reserveGlobal("root", "root", nullable(row), true);
      const waste = tx.reserveGlobal("discard", "discard", nullable(zeros), true);
      const init: NeutralInstr[] = [];
      const read: NeutralInstr[] = [constant(0)];
      for (const [field, type] of fields.entries()) {
        init.push(INPUT, constant(field + 1), { op: "i32.add" });
        read.push({ op: "global.get", index: 0 }, { op: "record.get", type: row, field });
        if (type !== I32) {
          init.push({ op: "record.new", type: box });
          if (type === ANY) read.push({ op: "object.as", type: box });
          read.push({ op: "record.get", type: box, field: 0 });
        }
        read.push({ op: "i32.add" });
      }
      const fill = reserveBodies(tx, {
        make: [...init, { op: "record.new", type: row }, { op: "global.set", index: 0 }, INPUT],
        waste: [INPUT, { op: "sequence.new_default", type: zeros }, { op: "global.set", index: 1 }, INPUT],
        read,
      });
      tx.freezeReservations();
      tx.fillGlobal(root, [{ op: "object.null", type: row }]);
      tx.fillGlobal(waste, [{ op: "object.null", type: zeros }]);
      fill();
    };
    const { make, waste, read, memory } = run("linear", build) as WithMemory;
    for (const n of [10, 1024]) {
      waste!(MEGABYTE);
      make!(n);
      for (let j = 0; j < 20; j++) waste!(MEGABYTE);
      expect(read!(0)).toBe(count * n + (count * (count + 1)) / 2);
    }
    expect(memory.buffer.byteLength).toBeLessThan(64 * MEGABYTE);
    const names = lower("linear", build).functions.map((f) => f.name);
    expect(names).toContain("__follow_fields_i32");
    expect(names).toContain("__follow_fields_i64");
    expect(names).toContain("__follow_fields_i32_2");
    expect(names).toContain("__follow_fields_i64_2");
    expect(names).toContain("__follow_fields_i32_1");
    expect(names).toContain("__follow_fields_i64_1");
  });

  it.each([
    ["1 MB", 1, 64],
    ["600 MB, more in all than there are addresses", 600, 4096],
  ])("moves down when pieces of %s before it are freed", (_, megabytes, limit) => {
    const { keep, waste, newest, second, memory } = run("linear", chain) as WithMemory;
    for (const n of [1, 2]) {
      keep!(n);
      for (let i = 0; i < Math.max(4, 100 / megabytes); i++) waste!((megabytes * MEGABYTE) / 4);
    }
    waste!(0);
    expect([newest!(0), second!(0)]).toEqual([2, 1]);
    expect(memory.buffer.byteLength).toBeLessThan(limit * MEGABYTE);
  });

  it("may lie right before what moves, without elements of its own (#10157)", () => {
    const { waste, length } = run("linear", (tx) => {
      const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
      const none = tx.reserveGlobal("none", "none", nullable(zeros), false);
      const wasted = tx.reserveGlobal("wasted", "wasted", nullable(zeros), true);
      const shared = tx.reserveGlobal("shared", "shared", nullable(zeros), true);
      const fill = reserveBodies(tx, {
        waste: [INPUT, { op: "sequence.new_default", type: zeros }, { op: "global.set", index: 1 }, INPUT],
        length: [{ op: "global.get", index: 0 }, { op: "sequence.length" }],
      });
      tx.freezeReservations();
      tx.fillGlobal(none, [constant(0), { op: "sequence.new_default", type: zeros }]);
      tx.fillGlobal(wasted, [{ op: "object.null", type: zeros }]);
      tx.fillGlobal(shared, [{ op: "global.get", index: 0 }]);
      fill();
    });
    for (let i = 0; i < 40; i++) waste!(MEGABYTE);
    expect(length!(0)).toBe(0);
  });

  it("of more than 1 GB still lets other memory go", () => {
    const { hold, waste, last } = run("linear", (tx) => {
      const numbers = tx.reserveType("numbers", {
        kind: "array",
        name: "numbers",
        element: { kind: "f64" },
        mutable: true,
      }).typeIndex;
      const globals = ["held", "wasted"].map((name) => tx.reserveGlobal(name, name, nullable(numbers), true));
      const keep = (index: number): NeutralInstr[] => [
        ...[
          INPUT,
          { op: "f64.convert_i32_s" } as const,
          INPUT,
          { op: "sequence.new", type: numbers } as const,
          { op: "global.set", index } as const,
          INPUT,
        ],
      ];
      const fill = reserveBodies(tx, {
        hold: keep(0),
        waste: keep(1),
        last: [
          { op: "global.get", index: 0 },
          INPUT,
          { op: "sequence.get", type: numbers },
          { op: "i32.trunc_sat_f64_s" },
        ],
      });
      tx.freezeReservations();
      for (const global of globals) tx.fillGlobal(global, [{ op: "object.null", type: numbers }]);
      fill();
    });
    const held = 140 * MEGABYTE;
    hold!(held);
    for (let i = 0; i < 32; i++) waste!(12 * MEGABYTE);
    expect(last!(held - 1)).toBe(held);
  });

  it("is not what only a cache refers to", () => {
    const { remember, waste, forgotten } = run("linear", (tx) => {
      const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
      const fields = [{ name: "last", type: nullable(zeros), mutable: true }];
      const cache = tx.reserveType("cache", { kind: "struct", name: "cache", role: "cache", fields }).typeIndex;
      const site = tx.reserveGlobal("site", "site", nullable(cache), false);
      const wasted = tx.reserveGlobal("wasted", "wasted", nullable(zeros), true);
      const read: NeutralInstr = { op: "global.get", index: 0 };
      const newZeros: NeutralInstr[] = [INPUT, { op: "sequence.new_default", type: zeros }];
      const fill = reserveBodies(tx, {
        remember: [
          ...[...newZeros, { op: "global.set", index: 1 } as const],
          ...[
            read,
            { op: "global.get", index: 1 } as const,
            { op: "record.set", type: cache, field: 0 } as const,
            INPUT,
          ],
        ],
        waste: [...newZeros, { op: "global.set", index: 1 }, INPUT],
        forgotten: [read, { op: "record.get", type: cache, field: 0 }, { op: "object.is_null" }],
      });
      tx.freezeReservations();
      tx.fillGlobal(site, [
        { op: "object.null", type: zeros },
        { op: "record.new", type: cache },
      ]);
      tx.fillGlobal(wasted, [{ op: "object.null", type: zeros }]);
      fill();
    });
    remember!(1);
    for (let i = 0; i < 20; i++) waste!(MEGABYTE);
    expect(forgotten!(0)).toBe(1);
  });
});

describe("#9441 the collector is left out", () => {
  const functionsOf = (build: (tx: PhysicalModuleReservations) => void): string[] =>
    lower("linear", build).functions.map(({ name }) => name);
  /** Boxes that refer to boxes, a constant box in a global, and `body` as the function a host calls. */
  const boxes =
    (body: (box: number, constantBox: NeutralInstr) => NeutralInstr[], callable = true) =>
    (tx: PhysicalModuleReservations): void => {
      const box = reserveRecord(tx, "box", [I32, ANY]);
      const held = tx.reserveGlobal("held", "held", nullable(box), false);
      const kept = tx.reserveGlobal("kept", "kept", nullable(box), true);
      const code = [...body(box, { op: "global.get", index: 0 }), INPUT];
      const harmless: NeutralInstr[] = [...newBox(box), { op: "drop" }, INPUT];
      const fill = reserveBodies(tx, { called: callable ? code : harmless });
      const other = tx.reserveFunction("other", "other", { params: [I32], results: [I32] });
      tx.freezeReservations();
      tx.fillGlobal(held, [constant(7), { op: "object.null" }, { op: "record.new", type: box }]);
      tx.fillGlobal(kept, [{ op: "object.null", type: box }]);
      fill();
      tx.fillFunction(other, { locals: [], body: callable ? harmless : code });
    };
  const newBox = (type: number): NeutralInstr[] => [INPUT, { op: "object.null" }, { op: "record.new", type }];
  const setNext = (type: number): NeutralInstr => ({ op: "record.set", type, field: 1 });
  const keepInGlobal = (box: number): NeutralInstr[] => [...newBox(box), { op: "global.set", index: 1 }];

  it.each<[string, boolean, ReturnType<typeof boxes>]>([
    ["puts a new object into a global", true, boxes(keepInGlobal)],
    ["puts one into an old object", true, boxes((box, old) => [old, ...newBox(box), setNext(box)])],
    [
      "puts a number into an old object",
      false,
      boxes((box, old) => [...newBox(box), { op: "drop" }, old, INPUT, { op: "record.set", type: box, field: 0 }]),
    ],
    ["puts none anywhere", false, boxes((box) => [...newBox(box), { op: "drop" }])],
    ["cannot reach the function that keeps one", false, boxes(keepInGlobal, false)],
  ])("unless a call %s", (_, collects, build) => {
    expect(functionsOf(build).includes("__collect")).toBe(collects);
  });

  it("and the memory goes with the call, also with one that throws", () => {
    const { called, memory } = run("linear", (tx) => {
      const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
      tx.reserveTag("tag", { params: [], results: [] }, { kind: "defined", name: "tag" });
      const allocate: NeutralInstr[] = [
        constant(MEGABYTE),
        { op: "sequence.new_default", type: zeros },
        { op: "drop" },
      ];
      const thrown: NeutralInstr = { op: "if", blockType: EMPTY, then: [{ op: "throw", tagIdx: 0 }] };
      const fill = reserveBodies(tx, { called: [...allocate, INPUT, thrown, INPUT] });
      tx.freezeReservations();
      fill();
    }) as WithMemory;
    called!(0);
    const size = memory.buffer.byteLength;
    for (let i = 0; i < 50; i++) expect(() => called!(1)).toThrow(WebAssembly.Exception);
    expect(called!(0)).toBe(0);
    expect(memory.buffer.byteLength).toBe(size);
  });

  /** The record of the first call was at the address where the second one puts its numbers. */
  it("and no block of the last call holds a new record", () => {
    const { first, second } = run("linear", (tx) => {
      const box = reserveRecord(tx, "box", [I32, I32]);
      const numbers = tx.reserveType("numbers", {
        kind: "array",
        name: "numbers",
        element: I32,
        mutable: true,
      }).typeIndex;
      const makeBox: NeutralInstr[] = [
        ...[constant(8), constant(9), { op: "record.new", type: box, isTemporary: true } as const],
        ...[{ op: "record.get", type: box, field: 0 } as const, { op: "drop" } as const],
      ];
      const make = tx.reserveFunction("make", "make", { params: [I32], results: [I32] });
      const called: NeutralInstr[] = [INPUT, { op: "call", funcIdx: make.handle }, { op: "drop" }];
      const all: NeutralInstr = { op: "local.get", index: 1 };
      const element = (index: number): NeutralInstr[] => [
        ...[all, constant(index), { op: "sequence.get", type: numbers } as const],
      ];
      const newNumbers: NeutralInstr[] = [INPUT, constant(4), { op: "sequence.new", type: numbers }];
      const fill = reserveBodies(
        tx,
        {
          first: [...called, INPUT],
          second: [
            ...[...newNumbers, { op: "local.set", index: 1 } as const, ...called],
            ...[0, 1, 2, 3].flatMap((index) => [...element(index), ...(index ? [{ op: "i32.add" } as const] : [])]),
          ],
        },
        [nullable(numbers)],
      );
      tx.freezeReservations();
      tx.fillFunction(make, { locals: [], body: [...makeBox, INPUT] });
      fill();
    });
    expect([first!(1), second!(5)]).toEqual([1, 20]);
  });
});

describe("#9441 a loop that is left while it still looks for memory to give back", () => {
  /** `first` runs a loop until it has a region, and leaves it. `second` counts the elements of a sequence that change. */
  const build =
    (leave: (done: number) => NeutralInstr[]) =>
    (tx: PhysicalModuleReservations): void => {
      const box = reserveRecord(tx, "box", [ANY]);
      const numbers = tx.reserveType("numbers", {
        kind: "array",
        name: "numbers",
        element: I32,
        mutable: true,
      }).typeIndex;
      tx.reserveTag("tag", { params: [], results: [] }, { kind: "defined", name: "tag" });
      const [done, loops] = ["done", "loops"].map((name) =>
        tx.reserveFunction(name, name, { params: [I32], results: [I32] }),
      );
      const [target, all, at, changed] = [1, 2, 3, 4];
      const read = (index: number): NeutralInstr => ({ op: "local.get", index });
      const write = (index: number): NeutralInstr => ({ op: "local.set", index });
      const add = { op: "i32.add" } as const;
      const repeat = (index: number, times: number): NeutralInstr[] => [
        ...[read(index), constant(1), add, { op: "local.tee", index } as const],
        ...[constant(times), { op: "i32.lt_s" } as const, { op: "br_if", depth: 0 } as const],
      ];
      const caught: NeutralInstr = {
        op: "try_table",
        blockType: EMPTY,
        body: [INPUT, { op: "call", funcIdx: loops!.handle }, { op: "drop" }],
        catches: [{ kind: "catch_all", depth: 0 }],
      };
      const newBox: NeutralInstr[] = [{ op: "object.null" }, { op: "record.new", type: box }];
      const fill = reserveBodies(
        tx,
        {
          first: [{ op: "block", blockType: EMPTY, body: [caught] }, INPUT],
          second: [
            ...[...newBox, write(target)],
            ...[INPUT, constant(40_000), { op: "sequence.new", type: numbers } as const, write(all)],
            ...[read(target), ...newBox, { op: "record.set", type: box, field: 0 } as const],
            {
              op: "loop",
              blockType: EMPTY,
              body: [
                ...[read(all), read(at), { op: "sequence.get", type: numbers } as const, INPUT],
                ...[{ op: "i32.ne" } as const, read(changed), add, write(changed)],
                ...repeat(at, 40_000),
              ],
            },
            read(changed),
          ],
        },
        [nullable(box), nullable(numbers), I32, I32],
      );
      tx.freezeReservations();
      tx.fillFunction(done!, { locals: [], body: [INPUT] });
      const pass: NeutralInstr[] = [constant(1000), { op: "sequence.new_default", type: numbers }, { op: "drop" }];
      tx.fillFunction(loops!, {
        locals: [{ name: "at", type: I32 }],
        body: [
          { op: "loop", ofProgram: true, blockType: EMPTY, body: [...pass, ...repeat(1, 30), ...leave(done!.handle)] },
          { op: "unreachable" },
        ],
      });
      fill();
    };

  it.each<[string, (done: number) => NeutralInstr[]]>([
    ["an exception that the program catches", () => [{ op: "throw", tagIdx: 0 }]],
    ["a call in tail position", (done) => [INPUT, { op: "return_call", funcIdx: done }]],
  ])("by %s does not touch the memory of the next call", (_, leave) => {
    for (const n of [20_000, 0x40000000]) {
      const { first, second } = run("linear", build(leave));
      expect([first!(1), second!(n)]).toEqual([1, 0]);
    }
  });
});

/** Each way an object can stay between two calls, and `waste`, whose garbage makes the heap grow until it is collected. */
const SOURCE = `
  function digits(n) { return "" + n; }
  class Shape { constructor(n) { this.n = n; this.seen = 0; } size() { this.seen = this.seen + 1; return this.n + this.seen; } }
  class Named extends Shape { constructor(n) { super(n); this.name = "shape" + digits(n); } size() { return super.size() + this.name.length; } }
  const state = { text: "", number: 0.5, list: [[]], shape: new Shape(1), error: null, any: undefined };
  const byName = new Map(), members = new Set(), table = {}, first = { next: null, n: 0 };
  first.next = first;
  let wasted = [], next = counter(0), cursor = [1, 2, 3].values(), steps = generate(0);
  function counter(n) { let held = { n: n }; return function () { held = { n: held.n + 1 }; return held.n; }; }
  function* generate(n) { const held = [n]; while (true) { held.push(held.length); yield held.length + n; } }
  function waste(n) { wasted = []; for (let i = 0; i < n * 100; i++) wasted.push(digits(i)); return wasted.length; }
  function text(n) { state.text = (n % 7 ? state.text : "") + digits(n) + "-"; return state.text.length; }
  function number(n) { state.number = n + 0.25; return state.number; }
  function list(n) { state.list[n % 9] = [digits(n), n, [n + 0.5, state.list[0]]]; return state.list.length; }
  function shape(n) { state.shape = n % 2 ? new Shape(n) : new Named(n); return state.shape.size(); }
  function map(n) { byName.set("k" + digits(n % 30), { n: n }); if (n % 3 === 0) byName.delete("k" + digits(n % 11)); return byName.size; }
  function set(n) { members.add(digits(n % 50)); return members.size; }
  function key(n) { table["k" + digits(n % 30)] = [n, digits(n)]; return n; }
  function cycle(n) { const cell = { next: first.next, n: n }; first.next = cell; if (n % 6 === 0) first.next = first; return n; }
  function restart(n) { next = counter(n); steps = generate(n); cursor = [n, n + 1, n + 2, n + 3].values(); return n; }
  function step(n) { const at = cursor.next(); return next() * 1000 + steps.next().value + (at.done ? 0 : at.value); }
  function fail(n) { state.any = { n: n, text: digits(n) }; throw state.any; }
  function caught(n) { try { fail(n); } catch (error) { state.error = error; } return n; }
  function digest(n) {
    let sum = state.text.length + state.number + state.shape.size();
    for (let i = 0; i < state.text.length; i++) sum = (sum * 3 + state.text.charCodeAt(i)) % 1000003;
    for (let i = 0; i < state.list.length; i++) { const each = state.list[i]; if (each && each.length) sum = (sum * 3 + each[0].length * each[1] + each[2][0]) % 1000003; }
    for (let i = 0; i < 30; i++) {
      const named = "k" + digits(i), at = byName.get(named), pair = table[named];
      sum = (sum * 3 + (at ? at.n : 1) + (pair ? pair[0] * pair[1].length : 2) + (members.has(digits(i)) ? 5 : 0)) % 1000003;
    }
    let steps = 0;
    for (let at = first.next; at !== first; at = at.next) { steps++; sum = (sum * 3 + at.n) % 1000003; }
    if (state.error) sum = sum + state.error.n * state.error.text.length;
    return sum + steps + (wasted.length ? wasted[wasted.length - 1].length : 0);
  }`;
const NAMES = "waste text number list shape map set key cycle restart step fail caught digest".split(" ");

describe("#9441 random calls agree with JavaScript", () => {
  it("whatever stays between them", { timeout: 120_000 }, async () => {
    const actual = await compiledForLinearMemory(`${SOURCE}\nexport { ${NAMES.join(", ")} };`, NAMES);
    const expected = new Function(`${SOURCE} return { ${NAMES.join(", ")} };`)() as Exports;
    let seed = 1;
    const next = (limit: number): number => (seed = (seed * 48271) % 0x7fffffff) % limit;
    const call = (exports: Exports, name: string, n: number): unknown => {
      try {
        return exports[name]!(n);
      } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) throw error;
        return "throws";
      }
    };
    for (let i = 0; i < 4000; i++) {
      const [name, n] = [NAMES[next(NAMES.length)]!, next(200)];
      for (const [called, input] of [
        [name, n],
        ["digest", 0],
      ] as const)
        expect([i, called, input, call(actual, called, input)]).toEqual([
          i,
          called,
          input,
          call(expected, called, input),
        ]);
    }
    expect(actual.memory.buffer.byteLength).toBeLessThan(80 * MEGABYTE);
  });
});

describe("#9441 a program that runs out of stack", () => {
  it("before a collection finds each object where it was", { timeout: 60_000 }, async () => {
    const source = `
      let kept = [];
      function fill() {
        kept = [];
        for (let i = 0; i < 200; i++) kept.push({ i: i, next: { twice: i * 2 } });
        let waste = null;
        for (let i = 0; i < 200_000; i++) waste = { before: waste, i: i };
        return waste.i;
      }
      function count() { return kept.length; }
      function wrong() {
        let found = kept.length === 200 ? 0 : 1;
        for (let i = 0; i < kept.length; i++) if (kept[i].i !== i || kept[i].next.twice !== i * 2) found++;
        return found;
      }`;
    const names = ["fill", "count", "wrong"];
    const { fill, count, wrong } = await compiledForLinearMemory(`${source}\nexport { ${names.join(", ")} };`, names);
    for (let round = 0; round < 30; round++) {
      fill!(0);
      expect(callOnFullStack(() => count!(0))).toBeGreaterThan(1);
      expect(wrong!(0)).toBe(0);
    }
  });
});

describe("#9441 values that cross the exports", () => {
  const PROGRAM = `
const newest = new Map();
var __calls_waiting = 1; // The compiler counts under a name that no program can use.
export function count() { return ++__calls_waiting; }
const button = document.createElement("button");
document.body.appendChild(button);
export function keep(key, value) { newest.set(key, value); return newest.size; }
export function kept(key) { return newest.get(key); }
/** Its objects are in its variables only while the page calls the program. */
export function wait(label) {
  const held = [];
  for (let i = 0; i < 20; i++) held.push({ name: label + i });
  button.click();
  return held.map(({ name }) => name).join();
}
export function waitFor(n: number): number { return wait("n" + n).length; }
`;
  const LONG = "0123456789abcdef".repeat(4096);

  it("go once the program lets go of them, but not while a call waits for the page", { timeout: 120_000 }, async () => {
    const { api, button, bytes } = (await linearProgramOnPage(PROGRAM))();
    let made = 0;
    const churn = (): void => {
      for (let i = 0; i < 200; i++, made++) api.keep!(made % 5, { text: LONG + made, list: [made, { made }] });
    };
    const check = (): void => {
      for (let n = made - 5; n < made; n++)
        expect(api.kept!(n % 5)).toEqual({ text: LONG + n, list: [n, { made: n }] });
    };
    button.addEventListener("click", churn);
    const names = (label: string): string => Array.from({ length: 20 }, (_, i) => label + i).join();
    for (let round = 0; round < 10; round++) {
      churn();
      check();
      expect(api.wait!(`round ${round} `)).toBe(names(`round ${round} `));
      expect(api.waitFor!(round)).toBe(names(`n${round}`).length);
      check();
    }
    expect(api.count!()).toBe(2);
    // They were 750 MB in all.
    expect(bytes()).toBeLessThan(200 * MEGABYTE);
  });

  it("leave what a call threw in place until JavaScript has read it", { timeout: 60_000 }, async () => {
    const { api, bytes } = (
      await linearProgramOnPage(`let last;
export function fail(text, n) { last = { text }; throw new RangeError(text + n); }
export function failAt(n: number): void { last = { text: "x".repeat(100000) }; throw new TypeError("at " + n); }`)
    )();
    for (let n = 0; n < 1000; n++) {
      expect(() => api.fail!(LONG, n)).toThrow(new RangeError(LONG + n));
      expect(() => api.failAt!(n)).toThrow(new TypeError(`at ${n}`));
    }
    expect(bytes()).toBeLessThan(100 * MEGABYTE);
  });

  /** No value crosses such exports, so the collector runs before every call. What the calls leave behind makes it run. */
  it("leave what a call threw in place while the program prints, and in a timer", { timeout: 60_000 }, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { api } = (
        await linearProgramOnPage(`let last;
function fail(n) {
  let waste = null;
  for (let i = 0; i < 400_000; i++) waste = { before: waste, i };
  last = { n };
  if (n > 1) console.log("before " + n);
  throw new RangeError("the reason is " + waste.i);
}
export function failNow(n: number): void { fail(n); }
export function failLater(n: number): void { setTimeout(() => fail(n), 1); }`)
      )();
      const error = new RangeError("the reason is 399999");
      expect(() => api.failNow!(2)).toThrow(error);
      for (const n of [1, 3]) {
        api.failLater!(n);
        expect(() => vi.advanceTimersByTime(1)).toThrow(error);
      }
      expect(print.mock.calls).toEqual([["before 2"], ["before 3"]]);
    } finally {
      print.mockRestore();
      vi.useRealTimers();
    }
  });
});
