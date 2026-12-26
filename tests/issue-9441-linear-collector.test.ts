// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441) Linear memory frees what a program no longer keeps from one call to the next, and has no collector for a
// program that keeps nothing.
import { describe, expect, it } from "vitest";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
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
    const { hold, remember, waste, forgotten } = run("linear", (tx) => {
      const zeros = tx.reserveType("zeros", { kind: "array", name: "zeros", element: I32, mutable: true }).typeIndex;
      const fields = [{ name: "last", type: nullable(zeros), mutable: true }];
      const cache = tx.reserveType("cache", { kind: "struct", name: "cache", role: "cache", fields }).typeIndex;
      const site = tx.reserveGlobal("site", "site", nullable(cache), false);
      const others = ["wasted", "held"].map((name) => tx.reserveGlobal(name, name, nullable(zeros), true));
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
        hold: [...newZeros, { op: "global.set", index: 2 }, INPUT],
        forgotten: [read, { op: "record.get", type: cache, field: 0 }, { op: "object.is_null" }],
      });
      tx.freezeReservations();
      tx.fillGlobal(site, [
        { op: "object.null", type: zeros },
        { op: "record.new", type: cache },
      ]);
      for (const other of others) tx.fillGlobal(other, [{ op: "object.null", type: zeros }]);
      fill();
    });
    // Everything moves the first time. (#9665) Then the cache counts as older, until the heap has doubled.
    hold!(1.5 * MEGABYTE);
    for (let round = 0; round < 5; round++) {
      remember!(1);
      for (let i = 0; i < 6; i++) waste!(MEGABYTE / 4);
      expect([round, forgotten!(0)]).toEqual([round, 1]);
    }
  });
});

/** (#9665) An older sequence can change in more than one way between two collections; each reference moves once. */
describe("#9665 an older sequence keeps new objects", () => {
  const build = (tx: PhysicalModuleReservations): void => {
    const box = reserveRecord(tx, "box", [I32]);
    const [zeros, boxes] = [I32, nullable(box)].map(
      (element, index) =>
        tx.reserveType(`all${index}`, { kind: "array", name: `all${index}`, element, mutable: true }).typeIndex,
    ) as [number, number];
    const types = [boxes, boxes, zeros, zeros];
    const globals = types.map((type, index) =>
      tx.reserveGlobal(`global${index}`, `global${index}`, nullable(type), true),
    );
    const [all, others] = [0, 1].map((index): NeutralInstr => ({ op: "global.get", index })) as [
      NeutralInstr,
      NeutralInstr,
    ];
    const newBox: NeutralInstr[] = [INPUT, { op: "record.new", type: box }];
    const makeZeros: NeutralInstr[] = [INPUT, { op: "sequence.new_default", type: zeros }];
    const fill = reserveBodies(tx, {
      setUp: [
        ...[0, 1].flatMap((index): NeutralInstr[] => [
          ...[constant(0), { op: "record.new", type: box } as const, constant(10)],
          ...[{ op: "sequence.new", type: boxes } as const, { op: "global.set", index } as const],
        ]),
        ...([...makeZeros, { op: "global.set", index: 2 }, INPUT] as const),
      ],
      waste: [...makeZeros, { op: "global.set", index: 3 }, INPUT],
      put: [all, constant(0), ...newBox, { op: "sequence.set", type: boxes }, INPUT],
      fill: [all, constant(4), ...newBox, constant(2), { op: "sequence.fill", type: boxes }, INPUT],
      copy: [
        ...[all, constant(4), all, constant(0), constant(2)],
        ...[{ op: "sequence.copy", to: boxes, from: boxes } as const, INPUT],
      ],
      // Out of a sequence that is older, too.
      bring: [
        ...[others, constant(0), ...newBox, constant(2), { op: "sequence.fill", type: boxes } as const],
        ...[all, constant(4), others, constant(0), constant(2)],
        ...[{ op: "sequence.copy", to: boxes, from: boxes } as const, INPUT],
      ],
      at: [all, INPUT, { op: "sequence.get", type: boxes }, { op: "record.get", type: box, field: 0 }],
    });
    tx.freezeReservations();
    globals.forEach((global, index) => tx.fillGlobal(global, [{ op: "object.null", type: types[index]! }]));
    fill();
  };

  // Which boxes the elements 0, 4 and 5 are then: the first change makes 7, the second one 8.
  it.each<[string, number[]]>([
    ["put", [7, 0, 0]],
    ["fill", [0, 7, 7]],
    ["bring", [0, 7, 7]],
    ["put, fill", [7, 8, 8]],
    ["put, bring", [7, 8, 8]],
    ["put, copy", [7, 7, 0]],
    ["put, copy, fill", [7, 9, 9]],
  ])("after %s", (changes, expected) => {
    const program = run("linear", build);
    program.setUp!(1.5 * MEGABYTE);
    program.waste!(100);
    changes.split(", ").forEach((change, index) => program[change]!(7 + index));
    for (const size of [1.1 * MEGABYTE, 0]) program.waste!(Math.floor(size));
    expect([0, 4, 5].map((index) => program.at!(index))).toEqual(expected);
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
  const older = [], line = [], cells = [[0], [1], [2], [3], [4], [5]];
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
  function fill(n) { for (let i = 0; i < n; i++) older.push({ n: i, text: digits(i) }); return older.length; }
  function change(n) { older[(n * 397) % older.length] = { n: n, text: digits(n) }; return older.length; }
  function queue(n) { line.push({ n: n }); line[n % line.length] = { n: n + 1 }; if (line.length > 40) line.shift(); return line.length; }
  function copy(n) { cells[n % 3] = [n]; cells.copyWithin(3 + (n % 3), n % 3, 3); return cells.length; }
  function loop(n) {
    const cell = { next: first.next, n: n };
    first.next = cell;
    let last = "";
    for (let i = 0; i < 20000; i++) { last = digits(i); if (i % 5000 === n % 5000) cell.next = { next: cell.next, n: i }; }
    return last.length;
  }
  function digest(n) {
    let sum = state.text.length + state.number + state.shape.size();
    for (let i = 0; i < state.text.length; i++) sum = (sum * 3 + state.text.charCodeAt(i)) % 1000003;
    for (let i = 0; i < state.list.length; i++) { const each = state.list[i]; if (each && each.length) sum = (sum * 3 + each[0].length * each[1] + each[2][0]) % 1000003; }
    for (let i = 0; i < 30; i++) {
      const named = "k" + digits(i), at = byName.get(named), pair = table[named];
      sum = (sum * 3 + (at ? at.n : 1) + (pair ? pair[0] * pair[1].length : 2) + (members.has(digits(i)) ? 5 : 0)) % 1000003;
    }
    for (let i = 0; i < line.length; i++) sum = (sum * 3 + line[i].n) % 1000003;
    for (let i = 0; i < cells.length; i++) sum = (sum * 3 + cells[i][0]) % 1000003;
    for (let i = n; i < older.length; i = i + 97) sum = (sum * 3 + older[i].n + older[i].text.length) % 1000003;
    let steps = 0;
    for (let at = first.next; at !== first; at = at.next) { steps++; sum = (sum * 3 + at.n) % 1000003; }
    if (state.error) sum = sum + state.error.n * state.error.text.length;
    return sum + steps + (wasted.length ? wasted[wasted.length - 1].length : 0);
  }`;
const NAMES =
  "waste text number list shape map set key cycle restart step fail caught change queue copy loop digest".split(" ");

describe("#9441 random calls agree with JavaScript", () => {
  // (#9665) With 40,000 objects that stay, only newer ones move most of the time.
  it.each([10, 40_000])("with %i objects that stay all the time", { timeout: 120_000 }, async (staying) => {
    const names = [...NAMES, "fill"];
    const actual = await compiledForLinearMemory(`${SOURCE}\nexport { ${names.join(", ")} };`, names);
    const expected = new Function(`${SOURCE} return { ${names.join(", ")} };`)() as Exports;
    expect(actual.fill!(staying)).toBe(expected.fill!(staying));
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
});
