// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary, emitBinaryWithSourceMap } from "../src/emit/binary.js";
import { SOURCE_POS } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { gcProgram } from "../src/wasm/physical/neutral-to-gc.js";
import { shareArms } from "../src/wasm/physical/shared-arms.js";
import { constant, EMPTY, I32, instantiate, type NeutralModule, neutralModule } from "./helpers/neutral-programs.js";

type Code = NeutralInstr[];
const RESULT = { kind: "val", type: I32 } as const;
const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const set = (index: number): NeutralInstr => ({ op: "local.set", index });
const add: NeutralInstr = { op: "i32.add" };
const choice = (then: Code, other: Code): NeutralInstr => ({ op: "if", blockType: RESULT, then, else: other });
/** Work on one local that begins with a write to it, long enough to be worth a function of its own. */
const work = (start: number, local = 1, steps = 60): Code => [
  constant(start),
  set(local),
  ...Array.from({ length: steps }, (_, i): Code => [get(local), constant(i), add, set(local)]).flat(),
];
const LONG = [...work(3), get(0), get(1), add];

const MIDDLE = [...work(3, 1, 10), get(1)];

const HELPER = 0;
const TAG_TYPE = 1;

/** Function 0 answers `x + 1000`; each body is an exported `(i32) -> i32` function with two more i32 locals. */
function program(...bodies: Code[]): NeutralModule {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [I32], results: [I32] }, { kind: "func", params: [I32], results: [] });
  mod.tags.push({ name: "failure", typeIdx: TAG_TYPE });
  for (const [index, value] of [5, 6].entries())
    mod.globals.push({ name: `g${index}`, type: I32, mutable: false, init: [constant(value)] });
  mod.functions.push({ name: "helper", typeIdx: 0, locals: [], exported: false, body: [get(0), constant(1000), add] });
  for (const [at, body] of bodies.entries()) {
    const locals = ["a", "b"].map((name) => ({ name, type: I32 }));
    const index = mod.functions.push({ name: `f${at}`, typeIdx: 0, locals, exported: true, body }) - 1;
    mod.exports.push({ name: `f${at}`, desc: { kind: "func", index } });
  }
  return mod;
}

function answers(mod: NeutralModule, backend: "wasmgc" | "linear"): unknown[] {
  const lowered = backend === "linear" ? lowerToLinearMemory(mod) : gcProgram(mod);
  const exports = instantiate(emitBinary(lowered));
  return Object.keys(exports)
    .filter((name) => name.startsWith("f"))
    .flatMap((name) =>
      [0, 1, 2].map((x) => {
        try {
          return exports[name]!(x);
        } catch {
          return "throws";
        }
      }),
    );
}

/** Two functions that hold `arm` as a branch, with the same code around it. */
const twice = (arm: Code, after: Code = []): Code[] =>
  [0, 1].map(() => [get(0), choice([constant(1)], structuredClone(arm)), ...after]);

const cases: [name: string, bodies: Code[], added: number][] = [
  ["an arm that two functions repeat", twice(LONG), 1],
  ["an arm in one function only", [twice(LONG)[0]!], 0],
  ["a short arm in many places", Array.from({ length: 50 }, () => twice([get(0), constant(2), add])).flat(), 0],
  ["an arm of 40 instructions in two places", twice(MIDDLE), 0],
  ["an arm of 40 instructions in ten places", Array.from({ length: 5 }, () => twice(MIDDLE)).flat(), 1],
  [
    "arms that call with different numbers",
    [7, 8].map((site) => [
      get(0),
      choice([constant(1)], [...LONG, { op: "drop" }, constant(site), { op: "call", funcIdx: HELPER }]),
    ]),
    1,
  ],
  [
    "arms that read different immutable globals",
    [0, 1].map((index) => [get(0), choice([constant(1)], [...LONG, { op: "global.get", index }, add])]),
    1,
  ],
  [
    "arms whose locals have other numbers",
    [
      twice(LONG)[0]!,
      [
        get(0),
        choice(
          [constant(1)],
          LONG.map((op) => ("index" in op && op.index === 1 ? { ...op, index: 2 } : op)),
        ),
      ],
    ],
    1,
  ],
  ["different arms", [3, 4].map((start) => [get(0), choice([constant(1)], [...work(start), get(1)])]), 0],
  ["an arm whose result in a local is read behind it", twice(LONG, [get(1), add]), 0],
  ["an arm that reads a local before it writes it", twice([get(1), { op: "drop" }, ...LONG]), 0],
  ["an arm that returns", twice([...LONG, { op: "return" }]), 0],
  ["an arm that branches out", twice([...LONG, { op: "br", depth: 1 }]), 0],
  [
    "an arm with a loop of its own",
    twice([
      ...work(0),
      {
        op: "loop",
        blockType: EMPTY,
        body: [
          get(1),
          constant(1),
          add,
          { op: "local.tee", index: 1 },
          constant(90),
          { op: "i32.lt_s" },
          { op: "br_if", depth: 0 },
        ],
      },
      get(1),
    ]),
    1,
  ],
  ["an arm that throws", twice([...LONG, ...work(3), { op: "throw", tagIdx: 0 }]), 1],
  [
    "an arm in a larger one that is shared",
    twice([get(0), constant(1), { op: "i32.eq" }, choice(LONG, [constant(9)]), ...work(5), get(1), add]),
    1,
  ],
  [
    "an arm in two larger ones that differ",
    [5, 6].map((start) => [
      get(0),
      choice([constant(1)], [get(0), choice(LONG, [constant(9)]), ...work(start, 2), get(2), add]),
    ]),
    1,
  ],
];

it.each(cases)("%s", (_, bodies, added) => {
  const before = program(...bodies);
  const original = structuredClone(before);
  const after = shareArms(before);
  expect(before).toEqual(original);
  expect(after.functions.length - before.functions.length).toBe(added);
  for (const backend of ["wasmgc", "linear"] as const)
    expect(answers(after, backend), backend).toEqual(answers(before, backend));
});

it("leaves a throw in shared code to the handler around the call", () => {
  const arm: Code = [...LONG, ...work(3), { op: "throw", tagIdx: 0 }];
  const caught = (body: Code): Code => [
    {
      op: "block",
      blockType: RESULT,
      body: [{ op: "try_table", blockType: RESULT, catches: [{ kind: "catch", tagIdx: 0, depth: 0 }], body }],
    },
  ];
  const before = program(...twice(arm).map(caught));
  const after = shareArms(before);
  expect(after.functions).toHaveLength(before.functions.length + 1);
  expect(answers(after, "wasmgc")).toEqual(answers(before, "wasmgc"));
  expect(answers(after, "wasmgc")).not.toContain("throws");
});

it("passes only what differs, and leaves a module with imports alone", () => {
  const mod = program(...twice([...LONG, { op: "drop" }, constant(7), { op: "call", funcIdx: HELPER }]));
  const branch = shareArms(mod).functions[1]!.body[1]!;
  expect(branch).toMatchObject({ else: [get(0), { op: "call", funcIdx: mod.functions.length }] });
  mod.imports.push({ module: "env", name: "host", desc: { kind: "func", typeIdx: 0 } });
  expect(shareArms(mod)).toBe(mod);
});

it("decides for each function that holds the same list on its own", () => {
  const arm = structuredClone(LONG);
  const other = [...work(8, 2), get(2)];
  const mod = program(
    [get(0), choice([constant(1)], arm)],
    [get(0), choice([constant(1)], structuredClone(LONG))],
    [get(0), choice([constant(1)], arm), get(1), add, get(0), choice([constant(1)], other), add],
    [get(0), choice([constant(1)], structuredClone(other))],
  );
  const after = shareArms(mod);
  expect(after.functions).toHaveLength(mod.functions.length + 2);
  expect(answers(after, "wasmgc")).toEqual(answers(mod, "wasmgc"));
});

it("keeps an arm that a block of another type holds too", () => {
  const fails: Code = [...work(3), { op: "throw", tagIdx: 0 }];
  const both = (list: Code): Code => [
    get(0),
    { op: "if", blockType: EMPTY, then: list },
    { op: "block", blockType: RESULT, body: list },
  ];
  const mod = program(both(fails), both(structuredClone(fails)));
  expect(shareArms(mod)).toBe(mod);
});

it("keeps a child that a place outside the arm holds too, when it uses the arm's own local", () => {
  const child: Code = [get(1)];
  const arm = (): Code => [...work(3), get(0), choice(child, child)];
  const bodies = [0, 1].map(
    (): Code => [get(0), choice([constant(1)], arm()), { op: "drop" }, get(0), choice(child, child)],
  );
  expect(shareArms(program(...bodies)).functions).toHaveLength(3);
});

it("gives the call the place of the code it replaces, and the shared code none", () => {
  const bodies = twice(LONG);
  for (const [at, body] of bodies.entries()) {
    const branch = body[1]!;
    if (branch.op === "if")
      branch.else![2] = { ...branch.else![2]!, [SOURCE_POS]: { file: "a.js", line: at + 5, column: 1 } };
  }
  const { sourceMapEntries } = emitBinaryWithSourceMap(gcProgram(shareArms(program(...bodies))));
  expect(sourceMapEntries.flatMap(({ sourcePos }) => (sourcePos ? [sourcePos.line] : []))).toEqual([5, 6]);
});
