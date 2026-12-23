// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) While a call still runs, linear memory gives back what the passes of a loop allocated, and nothing that is still
// reachable.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  run,
} from "./helpers/neutral-programs.js";

/** What a pass leaves behind: more than a loop allocates before it looks at its memory. */
const SPENT_NUMBERS = 5000;
const PASSES = 1500;
const VALUE = 40;
const MIB = 2 ** 20;

/** The ways a box made in a pass can stay in use behind it. */
const WAYS = ["variable", "value", "global", "field", "element", "filled", "copied", "result", "deep"] as const;
type Way = (typeof WAYS)[number];
/** Where the box is stored, and how the inner loop, if there is one, ends in that pass. */
const PLACES = ["one loop", "middle of an inner loop", "last inner pass", "branch", "return", "exception"] as const;
type Place = (typeof PLACES)[number];

const at = (index: number): NeutralInstr => ({ op: "local.get", index });
const to = (index: number): NeutralInstr => ({ op: "local.set", index });
const branch = (depth: number): NeutralInstr => ({ op: "br", depth });
const when = (condition: NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
  ...condition,
  { op: "if", blockType: EMPTY, then },
];
const is = (local: number, value: number): NeutralInstr[] => [at(local), constant(value), { op: "i32.eq" }];
/** Runs `body` `count` times. In `body`, depth 0 goes on with the next pass and depth 2 leaves the loop. */
const repeat = (counter: number, count: NeutralInstr, body: NeutralInstr[]): NeutralInstr[] => [
  constant(0),
  to(counter),
  {
    op: "block",
    blockType: EMPTY,
    body: [
      {
        op: "loop",
        ofProgram: true,
        blockType: EMPTY,
        body: [
          at(counter),
          count,
          { op: "i32.ge_u" },
          { op: "br_if", depth: 1 },
          at(counter),
          constant(1),
          { op: "i32.add" },
          to(counter),
          ...body,
          branch(0),
        ],
      },
    ],
  },
];

/** `run(passes)` makes one box in the third pass, keeps it in one way, and reads it when the loop is over. */
function program(tx: PhysicalModuleReservations, way: Way | undefined, place: Place): void {
  const any: ValType = { kind: "anyref" };
  const fields = [
    { name: "value", type: I32, mutable: true },
    { name: "next", type: any, mutable: true },
  ];
  const box = tx.reserveType("box", { kind: "struct", name: "box", superTypeIdx: -1, fields }).typeIndex;
  const sequence = (name: string, element: ValType): number =>
    tx.reserveType(name, { kind: "array", name, element, mutable: true }).typeIndex;
  const boxes = sequence("boxes", nullable(box));
  const numbers = sequence("numbers", I32);
  const globals = ["held", "brief"].map((name) => tx.reserveGlobal(name, name, nullable(box), true));
  tx.reserveTag("tag", { params: [I32], results: [] }, { kind: "defined", name: "tag" });
  const functions = {
    make: tx.reserveFunction("make", "make", { params: [I32], results: [nullable(box)] }),
    writeDeep: tx.reserveFunction("writeDeep", "writeDeep", {
      params: [I32, nullable(box), nullable(box)],
      results: [],
    }),
    inner: tx.reserveFunction("inner", "inner", {
      params: [I32, nullable(box), nullable(boxes)],
      results: [nullable(box)],
    }),
    run: tx.reserveFunction("run", "run", { params: [I32], results: [I32] }),
  };
  tx.freezeReservations();
  for (const global of globals) tx.fillGlobal(global, [{ op: "object.null", type: box }]);

  const callOf = (name: keyof typeof functions): NeutralInstr => ({ op: "call", funcIdx: functions[name].handle });
  const newBox = (value: number): NeutralInstr[] => [
    constant(value),
    { op: "object.null" },
    { op: "record.new", type: box },
  ];
  const spend: NeutralInstr[] = [
    constant(-1),
    constant(SPENT_NUMBERS),
    { op: "sequence.new", type: numbers },
    { op: "drop" },
    // A global that refers to something new for a moment only keeps nothing.
    ...newBox(1),
    { op: "global.set", index: 1 },
    { op: "object.null", type: box },
    { op: "global.set", index: 1 },
  ];
  const setNext: NeutralInstr = { op: "record.set", type: box, field: 1 };
  const nextOf = (local: number): NeutralInstr[] => [
    at(local),
    { op: "record.get", type: box, field: 1 },
    { op: "object.as", type: box },
  ];

  /** Both functions have the old box and the old list in the locals 1 and 2, and what a pass found in 3 and 4. */
  const [old, list, found, value, outer, passes] = [1, 2, 3, 4, 5, 6];
  const locals = [
    { name: "found", type: nullable(box) },
    { name: "value", type: any },
    { name: "outer", type: I32 },
    { name: "passes", type: I32 },
  ];
  const ways: Record<Way, { keep: NeutralInstr[]; read: NeutralInstr[] }> = {
    variable: { keep: [...newBox(VALUE), to(found)], read: [at(found)] },
    value: { keep: [...newBox(VALUE), to(value)], read: [at(value), { op: "object.as", type: box }] },
    global: { keep: [...newBox(VALUE), { op: "global.set", index: 0 }], read: [{ op: "global.get", index: 0 }] },
    field: { keep: [at(old), ...newBox(VALUE), setNext], read: nextOf(old) },
    element: {
      keep: [at(list), constant(0), ...newBox(VALUE), { op: "sequence.set", type: boxes }],
      read: [at(list), constant(0), { op: "sequence.get", type: boxes }],
    },
    filled: {
      keep: [at(list), constant(0), ...newBox(VALUE), constant(1), { op: "sequence.fill", type: boxes }],
      read: [at(list), constant(0), { op: "sequence.get", type: boxes }],
    },
    copied: {
      keep: [
        at(list),
        constant(0),
        ...newBox(VALUE),
        { op: "sequence.new_fixed", type: boxes, length: 1 },
        constant(0),
        constant(1),
        { op: "sequence.copy", to: boxes, from: boxes },
      ],
      read: [at(list), constant(0), { op: "sequence.get", type: boxes }],
    },
    // A function with a loop of its own makes it.
    result: { keep: [constant(VALUE), callOf("make"), to(found)], read: [at(found)] },
    // More regions lie between the box and the write than are searched.
    deep: { keep: [constant(12), at(old), ...newBox(VALUE), callOf("writeDeep")], read: nextOf(old) },
  };
  const { keep, read } = way ? ways[way] : { keep: [], read: newBox(VALUE) };
  const answer: NeutralInstr[] = [...read, { op: "record.get", type: box, field: 0 }];

  tx.fillFunction(functions.make, {
    locals: [
      { name: "made", type: nullable(box) },
      { name: "passes", type: I32 },
    ],
    body: [
      ...repeat(2, constant(6), [
        ...when(is(2, 4), [at(0), { op: "object.null" }, { op: "record.new", type: box }, to(1)]),
        ...spend,
      ]),
      at(1),
    ],
  });
  tx.fillFunction(functions.writeDeep, {
    locals: [{ name: "passes", type: I32 }],
    body: [
      ...when([INPUT, { op: "i32.eqz" }], [at(1), at(2), setNext, { op: "return" }]),
      ...repeat(3, constant(4), [
        ...spend,
        ...when(is(3, 3), [INPUT, constant(1), { op: "i32.sub" }, at(1), at(2), callOf("writeDeep")]),
      ]),
    ],
  });

  const isThird = is(outer, 3);
  const exits: Partial<Record<Place, NeutralInstr[]>> = {
    // Out of both `if`s, the inner loop and its block, to the head of the outer loop.
    branch: [branch(4)],
    exception: [constant(1), { op: "throw", tagIdx: 0 }],
  };
  const inThird = (body: NeutralInstr[]): NeutralInstr[] => when(isThird, body);
  const innerLoop: NeutralInstr[] = repeat(passes, constant(6), [
    ...spend,
    ...inThird(when(is(passes, place === "last inner pass" ? 6 : 4), [...keep, ...(exits[place] ?? [])])),
  ]);
  const caught: NeutralInstr[] = [
    {
      op: "block",
      blockType: { kind: "val", type: I32 },
      body: [
        {
          op: "try_table",
          blockType: EMPTY,
          body: innerLoop,
          catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
        },
        constant(0),
      ],
    },
    { op: "drop" },
  ];
  // The inner function has its loop in the third pass only, and leaves it with a `return`.
  tx.fillFunction(functions.inner, {
    locals,
    body: [
      ...repeat(passes, constant(6), [...spend, ...when(is(passes, 4), [...keep, at(found), { op: "return" }])]),
      at(found),
    ],
  });
  const bodies: Partial<Record<Place, NeutralInstr[]>> = {
    "one loop": [...spend, ...inThird(keep)],
    return: [...spend, ...inThird([at(0), at(old), at(list), callOf("inner"), to(found)])],
    exception: caught,
  };
  tx.fillFunction(functions.run, {
    locals: [{ name: "old", type: nullable(box) }, { name: "list", type: nullable(boxes) }, ...locals],
    body: [
      ...newBox(0),
      to(old),
      constant(1),
      { op: "sequence.new_default", type: boxes },
      to(list),
      ...repeat(outer, INPUT, bodies[place] ?? innerLoop),
      ...answer,
    ],
  });
  tx.defineExport("export run", "run", functions.run);
}

describe.each(PLACES)("#8531 memory of loop passes, %s", (place) => {
  // `return` can hand only the box itself over.
  const ways = place === "return" ? WAYS.filter((way) => way !== "value") : WAYS;
  it.each(BACKENDS.flatMap((backend) => ways.map((way) => [way, backend] as const)))(
    "keeps a box that a %s refers to, on %s",
    (way, backend) => {
      const exports = run(backend, (tx) => program(tx, way, place));
      expect(exports.run!(20)).toBe(VALUE);
    },
  );
  it.each([undefined, ...ways])("gives back the other passes (%s)", (way) => {
    const exports = run("linear", (tx) => program(tx, way, place)) as Exports & { memory: WebAssembly.Memory };
    expect(exports.run!(PASSES)).toBe(VALUE);
    expect(exports.memory.buffer.byteLength).toBeLessThan(20 * MIB);
  });
});

/** One function with a loop, over boxes and numbers. */
function single(name: string, body: (types: { box: number; numbers: number; number: number }) => NeutralInstr[]) {
  return (tx: PhysicalModuleReservations): void => {
    const fields = [
      { name: "value", type: I32, mutable: true },
      { name: "next", type: { kind: "anyref" } as ValType, mutable: true },
    ];
    const box = tx.reserveType("box", { kind: "struct", name: "box", superTypeIdx: -1, fields }).typeIndex;
    const numbers = tx.reserveType("numbers", {
      kind: "array",
      name: "numbers",
      element: I32,
      mutable: true,
    }).typeIndex;
    const number = tx.reserveType("number", {
      kind: "struct",
      name: "number",
      superTypeIdx: -1,
      fields: [{ name: "value", type: { kind: "f64" }, mutable: false }],
      role: "number",
    }).typeIndex;
    const fn = tx.reserveFunction(name, name, { params: [I32], results: [I32] });
    tx.freezeReservations();
    const locals = [
      { name: "counter", type: I32 },
      { name: "older", type: nullable(box) },
      { name: "newer", type: nullable(box) },
    ];
    tx.fillFunction(fn, { locals, body: body({ box, numbers, number }) });
    tx.defineExport("export run", "run", fn);
  };
}

describe("#8531 a loop", () => {
  const [counter, older, newer] = [1, 2, 3];
  const spend = (numbers: number): NeutralInstr[] => [
    constant(-1),
    constant(SPENT_NUMBERS),
    { op: "sequence.new", type: numbers },
    { op: "drop" },
  ];
  const newBox = (box: number, value: number): NeutralInstr[] => [
    constant(value),
    { op: "object.null" },
    { op: "record.new", type: box },
  ];

  it("keeps a box that is read only where a branch table leads", () => {
    const program = single("table", ({ box, numbers }) => [
      {
        op: "block",
        blockType: EMPTY,
        body: [
          {
            op: "loop",
            ofProgram: true,
            blockType: EMPTY,
            body: [
              at(counter),
              constant(1),
              { op: "i32.add" },
              to(counter),
              ...spend(numbers),
              ...when(is(counter, 3), [...newBox(box, VALUE), to(newer)]),
              at(counter),
              INPUT,
              { op: "i32.lt_u" },
              { op: "br_table", targets: [1], defaultDepth: 0 },
            ],
          },
        ],
      },
      at(newer),
      { op: "record.get", type: box, field: 0 },
    ]);
    expect(run("linear", program).run!(20)).toBe(VALUE);
  });

  it("gives back its passes when they write only what is older than the loop", () => {
    const program = single("old values", ({ box, numbers }) => [
      ...newBox(box, 0),
      to(older),
      ...newBox(box, VALUE),
      to(newer),
      ...repeat(counter, INPUT, [...spend(numbers), at(older), at(newer), { op: "record.set", type: box, field: 1 }]),
      at(newer),
      { op: "record.get", type: box, field: 0 },
    ]);
    const exports = run("linear", program) as Exports & { memory: WebAssembly.Memory };
    expect(exports.run!(PASSES)).toBe(VALUE);
    expect(exports.memory.buffer.byteLength).toBeLessThan(20 * MIB);
  });

  it("pays nothing when it only makes numbers", () => {
    const lowered = lower(
      "linear",
      single("only numbers", ({ number }) => [
        ...repeat(counter, INPUT, [
          { op: "f64.const", value: 1.5 },
          { op: "record.new", type: number },
          { op: "drop" },
        ]),
        at(counter),
      ]),
    );
    expect(lowered.globals).toEqual([]);
    expect(lowered.functions).toHaveLength(1);
  });
});

/** Each pass makes a string of more than a loop allocates before it looks at its memory. */
const box = `function box(value, next) { "x".repeat(20000 + (value & 1)); return { value: value, next: next }; }`;

describe("#8531 loops that end in another way agree with JavaScript", () => {
  it.each([
    [
      "a variable that only the handler of an exception reads",
      `function thrower(i) { if (i === 7) throw box(1, null); return box(i, null); }
       function run(n) {
         let sum = 0;
         for (let r = 0; r < n; r++) {
           let last = null;
           try { for (let i = 0; i < 20; i++) { thrower(i); last = box(i + 100, null); sum = sum + last.value; } }
           catch (e) { const others = [box(5, null), box(6, null), box(7, null)]; sum = sum + last.value * 1000 + others.length; }
           last = null;
         }
         return sum;
       }`,
    ],
    [
      "an inner loop that an exception leaves after a write, and then a break out of the loop around it",
      `function run(n) {
         let sum = 0;
         const old = box(0, null);
         for (let r = 0; r < n; r++) {
           box(1, null); box(2, null);
           for (let q = 0; q < 5; q++) {
             box(3, null);
             if (q === 2) {
               try { for (let k = 0; k < 9; k++) { box(k, null); if (k === 5) { old.next = box(77 + r, null); throw old; } } }
               catch (e) { sum = sum + 1; }
               break;
             }
           }
           if (r % 3 === 1) { const others = [box(5, null), box(6, null)]; sum = sum + others[0].value + old.next.value; }
         }
         return sum + old.next.value;
       }`,
    ],
  ])("%s", { timeout: 60_000 }, async (_, source) => {
    const js = `${box}\n${source}`;
    const built = await compilePreparedBenchmark(
      typedEntryProgram(`${js}\nexport { run };`, [{ name: "run", arity: 1 }]),
      {
        target: "linear",
      },
    );
    if (!built.ok) throw new Error(built.error);
    const expected = new Function(`${js}\nreturn run;`)() as (n: number) => number;
    const actual = instantiate(built.binary);
    for (const n of [1, 3, 10]) expect(actual.run!(n)).toBe(expected(n));
  });
});
