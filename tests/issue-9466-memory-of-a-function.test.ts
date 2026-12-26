// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9466) A function gives back what it allocates when nothing of it can stay. The loops that call it need no region then.
import { describe, expect, it } from "vitest";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  type Backend,
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  lower,
  nullable,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

const PASSES = 20_000;
const LENGTH = 1000;
const FEW_MEGABYTES = 20 * 2 ** 20;

/** How `make` ends. Nothing of its memory stays in the first three. In the others its box does, or it has no end. */
const TIDY = ["end", "return", "call"] as const;
const KEEPING = ["global", "field", "element", "fill", "copy", "result", "exception", "tail call"] as const;
type End = (typeof TIDY | typeof KEEPING)[number];

const at = (index: number): NeutralInstr => ({ op: "local.get", index });
const to = (index: number): NeutralInstr => ({ op: "local.set", index });

/**
 * `run(n)` calls `make(i)` for each `i` below `n` and adds up the answers. `make` fills an array and puts `i` in a box.
 * What reads the box behind `make` does so after another array has taken the memory that is free by then.
 */
const program = (end: End) => (tx: PhysicalModuleReservations) => {
  const box = reserveRecord(tx, "box", [I32]);
  const holder = reserveRecord(tx, "holder", [nullable(box)]);
  const sequence = (name: string, element: typeof I32) =>
    tx.reserveType(name, { kind: "array", name, element, mutable: true }).typeIndex;
  const [words, boxes] = [sequence("words", I32), sequence("boxes", nullable(box))];
  const kept = [box, holder, boxes].map((type, index) => {
    const global = tx.reserveGlobal(`kept${index}`, `kept${index}`, nullable(type), true);
    return { type, global, read: { op: "global.get", index } as NeutralInstr };
  });
  const [toBox, inHolder, inBoxes] = [kept[0]!.read, kept[1]!.read, kept[2]!.read];
  tx.reserveTag("thrown", { params: [nullable(box)], results: [] }, { kind: "defined", name: "box" });
  const [make, inner, leaf, main] = ["make", "inner", "leaf", "run"].map((name) =>
    tx.reserveFunction(name, name, {
      params: [I32],
      results: [name === "inner" || (name === "make" && end === "result") ? nullable(box) : I32],
    }),
  );
  tx.freezeReservations();
  for (const { type, global } of kept) tx.fillGlobal(global, [{ op: "object.null", type }]);

  const spend: NeutralInstr[] = [
    ...[constant(-1), constant(LENGTH)],
    ...([{ op: "sequence.new", type: words }, { op: "drop" }] as const),
  ];
  const value: NeutralInstr = { op: "record.get", type: box, field: 0 };
  const newBox: NeutralInstr[] = [INPUT, { op: "record.new", type: box }];
  const element: NeutralInstr = { op: "sequence.get", type: boxes };
  /** What `make` does with its box, and how its caller comes to the value. */
  const ends: Record<End, { readonly ending: NeutralInstr[]; readonly reading?: NeutralInstr[] }> = {
    end: { ending: [...newBox, value] },
    return: {
      ending: [
        ...[INPUT, constant(1), { op: "i32.and" } as const],
        { op: "if", blockType: EMPTY, then: [...newBox, value, { op: "return" }] },
        ...[...newBox, value],
      ],
    },
    call: { ending: [INPUT, { op: "call", funcIdx: inner!.handle }, value] },
    global: { ending: [...newBox, { op: "global.set", index: 0 }, constant(0)], reading: [toBox!, value] },
    field: {
      ending: [inHolder!, ...newBox, { op: "record.set", type: holder, field: 0 }, constant(0)],
      reading: [inHolder!, { op: "record.get", type: holder, field: 0 }, value],
    },
    element: {
      ending: [inBoxes!, constant(0), ...newBox, { op: "sequence.set", type: boxes }, constant(0)],
      reading: [inBoxes!, constant(0), element, value],
    },
    fill: {
      ending: [inBoxes!, constant(0), ...newBox, constant(1), { op: "sequence.fill", type: boxes }, constant(0)],
      reading: [inBoxes!, constant(0), element, value],
    },
    copy: {
      ending: [
        ...[inBoxes!, constant(0), ...newBox, { op: "sequence.new_fixed", type: boxes, length: 1 } as const],
        ...[constant(0), constant(1), { op: "sequence.copy", to: boxes, from: boxes } as const, constant(0)],
      ],
      reading: [inBoxes!, constant(0), element, value],
    },
    result: { ending: newBox },
    exception: { ending: [...newBox, { op: "throw", tagIdx: 0 }] },
    "tail call": { ending: [INPUT, { op: "return_call", funcIdx: leaf!.handle }] },
  };
  const { ending, reading } = ends[end];
  tx.fillFunction(make!, { locals: [], body: [...spend, ...ending] });
  tx.fillFunction(inner!, { locals: [], body: [...spend, ...newBox] });
  tx.fillFunction(leaf!, { locals: [], body: [...newBox, value] });

  const [counter, sum, made] = [1, 2, 3];
  const call: NeutralInstr[] = [at(counter), { op: "call", funcIdx: make!.handle }];
  const caught: NeutralInstr = {
    op: "block",
    blockType: { kind: "val", type: nullable(box) },
    body: [
      {
        op: "try_table",
        blockType: EMPTY,
        body: [...call, { op: "drop" }],
        catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
      },
      { op: "unreachable" },
    ],
  };
  const pass: NeutralInstr[] = reading
    ? [...call, { op: "drop" }, ...spend, ...reading]
    : end === "result"
      ? [...call, to(made), ...spend, at(made), value]
      : // Only `make` allocates in that loop.
        end === "exception"
        ? [caught, value]
        : call;
  tx.fillFunction(main!, {
    locals: [
      { name: "counter", type: I32 },
      { name: "sum", type: I32 },
      { name: "made", type: nullable(box) },
    ],
    body: [
      ...[{ op: "object.null", type: box } as const, { op: "record.new", type: holder } as const],
      { op: "global.set", index: 1 },
      ...[constant(1), { op: "sequence.new_default", type: boxes } as const, { op: "global.set", index: 2 } as const],
      {
        op: "loop",
        ofProgram: true,
        blockType: EMPTY,
        body: [
          ...[...pass, at(sum), { op: "i32.add" } as const, to(sum)],
          ...[at(counter), constant(1), { op: "i32.add" } as const, { op: "local.tee", index: counter } as const],
          ...[INPUT, { op: "i32.lt_u" } as const, { op: "br_if", depth: 0 } as const],
        ],
      },
      at(sum),
    ],
  });
  tx.defineExport("export run", "run", main!);
};

describe("#9466 the memory of a function", () => {
  const ends = [...TIDY, ...KEEPING].flatMap((end) => BACKENDS.map((backend): [End, Backend] => [end, backend]));
  it.each(ends)("does not go too early (%s, %s)", (end, backend) => {
    expect(run(backend, program(end)).run!(PASSES)).toBe((PASSES * (PASSES - 1)) / 2);
  });
  it.each([...TIDY, ...KEEPING])("goes while the program runs (%s)", (end) => {
    const exports = run("linear", program(end)) as Exports & { memory: WebAssembly.Memory };
    exports.run!(PASSES);
    expect(exports.memory.buffer.byteLength).toBeLessThan(FEW_MEGABYTES);
  });
  it.each([...TIDY, ...KEEPING])("costs the loop around it something only where something can stay (%s)", (end) => {
    const names = lower("linear", program(end)).functions.map(({ name }) => name);
    expect(names.includes("__region_look")).toBe((KEEPING as readonly End[]).includes(end));
  });
});

/** What `make` and a pass of the loop in `run` are written with: boxes, pairs of a box and a number, arrays of numbers. */
interface Pieces {
  readonly newBox: NeutralInstr[];
  /** `[box, number] -> [pair]`. */
  readonly newPair: (isTemporary: boolean) => NeutralInstr;
  readonly boxOf: NeutralInstr;
  readonly numberOf: NeutralInstr;
  readonly value: NeutralInstr;
  /** `[] -> [array]`: `length` times -1. */
  readonly words: (length: number) => NeutralInstr[];
  readonly make: NeutralInstr;
  /** A pair that is older than every loop. */
  readonly older: NeutralInstr;
  readonly setBox: NeutralInstr;
  readonly keepWords: NeutralInstr;
}
const COUNTER = 1;
const countTo = (limit: NeutralInstr[]): NeutralInstr[] => [
  ...[at(COUNTER), constant(1), { op: "i32.add" } as const, { op: "local.tee", index: COUNTER } as const, ...limit],
  { op: "i32.lt_u" },
];
type Bodies = (pieces: Pieces) => { readonly make: NeutralInstr[]; readonly pass: NeutralInstr[] };
/** (#9568) Where a pair is an `object`, every new one may take a block that was given back, not only a temporary one. */
const twoFunctions = (bodies: Bodies, role?: "object") => (tx: PhysicalModuleReservations) => {
  const box = reserveRecord(tx, "box", [I32]);
  const pair = reserveRecord(tx, "pair", [nullable(box), I32], undefined, role);
  const words = tx.reserveType("words", { kind: "array", name: "words", element: I32, mutable: true }).typeIndex;
  const globals = [pair, words].map((type) => tx.reserveGlobal(`g${type}`, `g${type}`, nullable(type), true));
  const signature = { params: [I32], results: [I32] };
  const [make, first, main] = ["make", "first", "run"].map((name) => tx.reserveFunction(name, name, signature));
  tx.freezeReservations();
  globals.forEach((global, index) => tx.fillGlobal(global, [{ op: "object.null", type: [pair, words][index]! }]));
  const newBox: NeutralInstr[] = [INPUT, { op: "record.new", type: box }];
  const pieces: Pieces = {
    newBox,
    newPair: (isTemporary) => ({ op: "record.new", type: pair, ...(isTemporary && { isTemporary }) }),
    boxOf: { op: "record.get", type: pair, field: 0 },
    numberOf: { op: "record.get", type: pair, field: 1 },
    value: { op: "record.get", type: box, field: 0 },
    words: (length) => [constant(-1), constant(length), { op: "sequence.new", type: words }],
    make: { op: "call", funcIdx: make!.handle },
    older: { op: "global.get", index: 0 },
    setBox: { op: "record.set", type: pair, field: 0 },
    keepWords: { op: "global.set", index: 1 },
  };
  const { make: body, pass } = bodies(pieces);
  const locals = [
    { name: "counter", type: I32 },
    { name: "sum", type: I32 },
  ];
  tx.fillFunction(make!, { locals, body });
  // It leaves the block of a pair to the calls in the loop. As it writes into an older object, it is not tidy.
  const { older, setBox, newPair, numberOf } = pieces;
  const leftPair: NeutralInstr[] = role
    ? [newPair(false), { op: "local.tee", index: 1 }, { op: "object.temporary" }, at(1)]
    : [newPair(true)];
  tx.fillFunction(first!, {
    locals: [{ name: "pair", type: nullable(pair) }],
    body: [older, ...newBox, setBox, ...newBox, constant(0), ...leftPair, numberOf],
  });
  const sum = 2;
  tx.fillFunction(main!, {
    locals,
    body: [
      ...[...newBox, constant(0), pieces.newPair(false), { op: "global.set", index: 0 } as const],
      ...[INPUT, { op: "call", funcIdx: first!.handle } as const, { op: "drop" } as const],
      {
        op: "loop",
        ofProgram: true,
        blockType: EMPTY,
        body: [
          ...[...pass, at(sum), { op: "i32.add" } as const, to(sum)],
          ...[...countTo([INPUT]), { op: "br_if", depth: 0 } as const],
        ],
      },
      at(sum),
    ],
  });
  tx.defineExport("export run", "run", main!);
};

describe("#9466 a function that gives back only a part itself", () => {
  const PASSES = 3000;
  it.each([undefined, "object"] as const)("leaves no reference to its memory in an older block (role %s)", (role) => {
    const program = twoFunctions(
      ({ newBox, newPair, boxOf, value, words, make, keepWords }) => ({
        make: [...words(100), { op: "drop" }, ...newBox, constant(0), newPair(!role), boxOf, value],
        pass: [...words(5000), keepWords, at(COUNTER), make],
      }),
      role,
    );
    // Only linear memory knows the mark of an object.
    for (const backend of role ? (["linear"] as const) : BACKENDS)
      expect(run(backend, program).run!(PASSES)).toBe((PASSES * (PASSES - 1)) / 2);
  });

  it("may leave a loop by a branch that does not end its region", () => {
    const program = twoFunctions(({ newBox, boxOf, value, words, make, older, setBox }) => ({
      make: [
        {
          op: "block",
          blockType: EMPTY,
          body: [
            {
              op: "loop",
              ofProgram: true,
              blockType: EMPTY,
              body: [
                ...words(1000),
                { op: "drop" },
                ...countTo([constant(40)]),
                { op: "br_table", targets: [1], defaultDepth: 0 },
              ],
            },
          ],
        },
        INPUT,
      ],
      pass: [
        ...[at(COUNTER), make, ...words(1000), { op: "drop" } as const],
        ...[older, ...newBox, setBox, ...words(1000), { op: "drop" } as const, older, boxOf, value],
        ...[{ op: "i32.add" } as const, INPUT, { op: "i32.sub" } as const],
      ],
    }));
    for (const backend of BACKENDS) expect(run(backend, program).run!(PASSES)).toBe((PASSES * (PASSES - 1)) / 2);
  });
});
