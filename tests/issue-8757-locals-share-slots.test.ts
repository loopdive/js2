// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { shareLocals } from "../src/wasm/physical/shared-locals.js";

const withSharedLocals = <M extends PhysicalModuleStorage>(module: M): M =>
  unpackModule<M>(shareLocals(packModule(module, false, "neutral")));

const I32: ValType = { kind: "i32" };
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const num = (value: number): Instr => ({ op: "i32.const", value });
const add: Instr = { op: "i32.add" };
/** A local that is done: its slot is free and still holds 77. */
const spent = (index: number): Instr[] => [num(77), set(index), get(index), { op: "drop" }];
const none = { kind: "empty" } as const;
const block = (...body: Instr[]): Instr => ({ op: "block", blockType: none, body });
const loop = (...body: Instr[]): Instr => ({ op: "loop", blockType: none, body });
const branch = (then: Instr[], other: Instr[]): Instr => ({ op: "if", blockType: none, then, else: other });
/** `index += value` */
const bump = (index: number, value: number): Instr[] => [get(index), num(value), add, set(index)];
/** Jump to the loop `depth` levels up while the counter stays under `limit`. */
const again = (counter: number, limit: number, depth = 0): Instr[] => [
  ...bump(counter, 1),
  get(counter),
  num(limit),
  { op: "i32.lt_s" },
  { op: "br_if", depth },
];
const attempt = (body: Instr[], caught: Instr[]): Instr => ({
  op: "try",
  blockType: none,
  body,
  catches: [{ tagIdx: 0, body: caught }],
});

/** One exported `(i32) -> i32` function with the given locals: its answers for 0 to 3, and its locals. */
function run(locals: ValType[], body: Instr[], share: boolean) {
  const mod = createEmptyModule();
  mod.types.push(
    { kind: "func", name: "f", params: [I32], results: [I32] },
    { kind: "func", name: "tag", params: [], results: [] },
    { kind: "struct", name: "box", fields: [{ name: "v", type: I32, mutable: false }] },
    { kind: "struct", name: "wide", fields: [{ name: "v", type: { kind: "f64" }, mutable: false }] },
  );
  mod.tags.push({ name: "e", typeIdx: 1 });
  const fn = {
    name: "f",
    typeIdx: 0,
    locals: locals.map((type, i) => ({ name: `l${i}`, type })),
    body,
    exported: true,
  };
  mod.functions.push(fn);
  mod.exports.push({ name: "f", desc: { kind: "func", index: 0 } });
  const emitted = share ? withSharedLocals(mod) : mod;
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(emitted)));
  const f = exports.f as (x: number) => number;
  return { answers: [0, 1, 2, 3].map((x) => f(x)), locals: emitted.functions[0]!.locals.length };
}

const ints = (n: number): ValType[] => Array.from({ length: n }, () => I32);
const BOX: ValType = { kind: "ref", typeIdx: 2 };
const box = (value: Instr[], local: number): Instr[] => [...value, { op: "struct.new", typeIdx: 2 }, set(local)];
const unbox = (local: number): Instr[] => [get(local), { op: "struct.get", typeIdx: 2, fieldIdx: 0 }];
const shared = [...bump(1, 5), get(1), set(2)];

const cases: [name: string, locals: ValType[], body: Instr[], slots: number][] = [
  ["one lifetime after the other", ints(2), [get(0), tee(1), num(7), add, set(2), get(2)], 1],
  ["two lifetimes that overlap", ints(2), [get(0), set(1), num(7), set(2), get(1), get(2), add], 2],
  [
    "two types",
    [I32, { kind: "i64" }],
    [get(0), tee(1), { op: "i64.extend_i32_s" }, tee(2), { op: "i32.wrap_i64" }],
    2,
  ],
  ["(#9335) locals without a use", ints(9), [get(0), set(4), get(4)], 1],
  ["(#9335) locals without a use, and none with one", ints(3), [get(0)], 0],
  ["a local read before it is written", ints(2), [...spent(1), get(2), get(0), add, num(1), set(2)], 2],
  [
    "a write in one arm, a read after the branch",
    ints(2),
    [...spent(2), get(0), branch([num(4), set(1)], []), get(1)],
    2,
  ],
  [
    "one local per arm",
    ints(3),
    [get(0), branch([get(0), tee(1), set(3)], [num(6), tee(2), set(3)]), get(3)],
    // The result (3) is written in both arms, so it keeps its slot.
    2,
  ],
  [
    "a value from before two nested loops, read at the head of the inner one",
    ints(5),
    [
      ...[num(100), set(1)],
      loop(
        num(0),
        set(3),
        loop(get(1), get(0), add, set(0), ...again(3, 3)),
        ...spent(4),
        num(1),
        set(5),
        ...spent(4),
        get(5),
        get(0),
        add,
        set(0),
        ...again(2, 3),
      ),
      get(0),
    ],
    // The value (1) lives to the end of the outer loop. Its counter (2) starts at the default. 3 shares with 4 or 5.
    4,
  ],
  [
    "a value written in each round",
    ints(3),
    [loop(get(0), num(2), add, set(1), get(1), set(0), get(0), set(2), get(2), set(0), ...again(3, 3)), get(0)],
    2,
  ],
  [
    "a write in the try body, a read in its catch",
    ints(2),
    [
      ...spent(2),
      attempt(
        [get(0), branch([{ op: "throw", tagIdx: 0 }], []), num(5), set(1), { op: "throw", tagIdx: 0 }],
        [get(1), set(0)],
      ),
      get(0),
    ],
    2,
  ],
  [
    "a write before the try, a read in its catch",
    ints(2),
    [num(5), set(1), attempt([num(8), set(2), { op: "throw", tagIdx: 0 }], [get(1), set(0)]), get(0)],
    2,
  ],
  [
    "references to two types",
    [BOX, { kind: "ref", typeIdx: 3 }],
    [...box([get(0)], 1), ...unbox(1), { op: "f64.const", value: 1 }, { op: "struct.new", typeIdx: 3 }, set(2)],
    2,
  ],
  ["non-nullable references", [BOX, BOX], [...box([get(0)], 1), ...box(unbox(1), 2), ...unbox(2)], 1],
  [
    "a non-nullable reference written inside a block",
    [BOX, BOX],
    [block(...box([get(0)], 1), ...unbox(1), set(0)), ...box([get(0)], 2), ...unbox(2)],
    1,
  ],
  [
    "a list with two parents",
    ints(3),
    [
      ...[num(1), set(1), num(0), set(2)],
      { op: "block", blockType: none, body: shared },
      { op: "block", blockType: none, body: shared },
      ...[get(2), tee(3)],
    ],
    3,
  ],
];

it.each(cases)("%s", (_name, locals, body, slots) => {
  const before = run(locals, body, false);
  const after = run(locals, body, true);
  expect(after.answers).toEqual(before.answers);
  expect(after.locals).toBe(slots);
});

it("gives a function the same result alone and among others", () => {
  const signature = { kind: "func", name: "f", params: [I32], results: [I32] } as const;
  const module = (bodies: (typeof cases)[number][]) => {
    const mod = createEmptyModule();
    mod.types.push({ ...signature, params: [...signature.params], results: [...signature.results] });
    for (const [name, locals, body] of bodies)
      mod.functions.push({
        name,
        typeIdx: 0,
        locals: locals.map((type, i) => ({ name: `l${i}`, type })),
        body,
        exported: false,
      });
    return withSharedLocals(mod).functions;
  };
  // Every row twice: the lists of the second function are the very arrays of the first.
  const together = module([...cases, ...cases]);
  for (const [i, row] of cases.entries()) {
    const [alone] = module([row]);
    expect(together[i]).toEqual(alone);
    expect(together[i + cases.length]).toEqual(alone);
  }
});

it("makes a function of 50,001 locals acceptable to V8", () => {
  const body = [get(0), ...ints(50_001).flatMap((_type, i) => [set(i + 1), get(i + 1)])];
  expect(() => run(ints(50_001), body, false)).toThrow("local count too large");
  expect(run(ints(50_001), body, true)).toEqual({ answers: [0, 1, 2, 3], locals: 1 });
});
