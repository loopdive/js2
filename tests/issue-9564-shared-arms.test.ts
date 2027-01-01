// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary, emitBinaryWithSourceMap } from "../src/emit/binary.js";
import { SOURCE_POS } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { shareArms } from "../src/wasm/physical/shared-arms.js";
import { inGcForm } from "./helpers/gc-module.js";
import {
  constant,
  declines,
  EMPTY,
  I32,
  instantiate,
  type NeutralModule,
  neutralModule,
  onColumns,
} from "./helpers/neutral-programs.js";
import { answers as linearAnswers, engineAnswer, program as withObjects } from "./helpers/temporary-objects.js";

type Code = NeutralInstr[];
const share = (mod: NeutralModule): NeutralModule => onColumns(shareArms, mod);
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
  const lowered = backend === "linear" ? lowerToLinearMemory(mod) : inGcForm(mod);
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
  const after = share(before);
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
  const after = share(before);
  expect(after.functions).toHaveLength(before.functions.length + 1);
  expect(answers(after, "wasmgc")).toEqual(answers(before, "wasmgc"));
  expect(answers(after, "wasmgc")).not.toContain("throws");
});

it("passes only what differs, and leaves a module with imports alone", () => {
  const mod = program(...twice([...LONG, { op: "drop" }, constant(7), { op: "call", funcIdx: HELPER }]));
  const branch = share(mod).functions[1]!.body[1]!;
  expect(branch).toMatchObject({ else: [get(0), { op: "call", funcIdx: mod.functions.length }] });
  mod.imports.push({ module: "env", name: "host", desc: { kind: "func", typeIdx: 0 } });
  expect(declines(shareArms, mod)).toBe(true);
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
  const after = share(mod);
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
  expect(declines(shareArms, mod)).toBe(true);
});

it("keeps a child that a place outside the arm holds too, when it uses the arm's own local", () => {
  const child: Code = [get(1)];
  const arm = (): Code => [...work(3), get(0), choice(child, child)];
  const bodies = [0, 1].map(
    (): Code => [get(0), choice([constant(1)], arm()), { op: "drop" }, get(0), choice(child, child)],
  );
  expect(share(program(...bodies)).functions).toHaveLength(3);
});

it("keeps a local written only by a nested tee when the caller reads it later", () => {
  const write: Code = [constant(42), { op: "local.tee", index: 2 }];
  const arm: Code = [...work(3), get(0), choice(write, write)];
  const outside = twice(arm, [{ op: "drop" }, get(2)]);
  const inside = twice(arm);
  const before = program(...outside, ...inside);
  const after = share(before);
  expect(after.functions).toHaveLength(before.functions.length + 1);
  expect(after.functions.slice(1, 3)).toEqual(before.functions.slice(1, 3));
  for (const backend of ["wasmgc", "linear"] as const) {
    const result = answers(after, backend);
    expect(result).toEqual(answers(before, backend));
    expect(result.slice(0, 3)).toEqual([42, 0, 0]);
  }
});

it("gives the call the place of the code it replaces, and the shared code none", () => {
  const bodies = twice(LONG);
  for (const [at, body] of bodies.entries()) {
    const branch = body[1]!;
    if (branch.op === "if")
      branch.else![2] = { ...branch.else![2]!, [SOURCE_POS]: { file: "a.js", line: at + 5, column: 1 } };
  }
  const { sourceMapEntries } = emitBinaryWithSourceMap(inGcForm(share(program(...bodies))));
  expect(sourceMapEntries.flatMap(({ sourcePos }) => (sourcePos ? [sourcePos.line] : []))).toEqual([5, 6]);
});

const CALL: NeutralInstr = { op: "call", funcIdx: HELPER };
const global = (index: number): NeutralInstr => ({ op: "global.get", index });

it("tells a number from the global whose index it is", () => {
  const passes = (value: NeutralInstr): Code => [get(0), choice([constant(1)], [...LONG, { op: "drop" }, value, CALL])];
  const twoPlaces = (first: NeutralInstr, second: NeutralInstr): Code => [
    get(0),
    choice([constant(1)], [...LONG, { op: "drop" }, first, CALL, second, CALL, constant(3), { op: "i32.mul" }, add]),
  ];
  for (const [mod, added] of [
    [program(passes(constant(0)), passes(global(0))), 0],
    [program(twoPlaces(global(0), constant(0)), twoPlaces(global(1), constant(1))), 1],
  ] as const) {
    const after = share(mod);
    expect(after.functions).toHaveLength(mod.functions.length + added);
    for (const backend of ["wasmgc", "linear"] as const) expect(answers(after, backend)).toEqual(answers(mod, backend));
  }
});

it("tells apart arms that hold their lists twice in different places", () => {
  const list = (value: number): Code => [constant(value), CALL];
  const arm = (lists: Code[]): Code => [
    get(0),
    choice(
      [constant(1)],
      [
        ...LONG,
        ...lists.flatMap((each): Code => [constant(7), { op: "i32.mul" }, get(0), choice([constant(0)], each), add]),
      ],
    ),
  ];
  const [a, b, c, d] = [10, 20, 30, 40].map(list);
  const mod = program(arm([a!, a!, b!]), arm([c!, d!, d!]));
  const after = share(mod);
  expect(answers(after, "wasmgc")).toEqual(answers(mod, "wasmgc"));
  expect(answers(after, "linear")).toEqual(answers(mod, "linear"));
});

it("leaves an object that is free at the end of its function to that function", async () => {
  const long = (name: string): string =>
    Array.from({ length: 30 }, (_, i) => `${name}*${i + 1}.25`).reduce((sum, each) => `(${sum}*0.5+${each})`, name);
  const make = (name: string): string => `${name} > 0 ? new D(${long(name)}, ${name}) : null`;
  const source = withObjects(`
function three(n, m, k) { var p = ${make("n")}, q = ${make("m")}, r = ${make("k")}; return sum(p) + sum(q) * 3 + sum(r) * 7; }
function test() { var s = 0; for (var i = 1; i < 4; i++) s += three(i, i + 1, i + 2); return s; }`);
  expect((await linearAnswers(source)).answers[0]).toBe(engineAnswer(source));
}, 120_000);

it("says of shared code that it is lowered from source where its places are", () => {
  const mod = program(...twice(LONG), ...twice(LONG));
  for (const index of [1, 2]) mod.functions[index]!.ofProgram = true;
  const added = share(mod).functions.slice(mod.functions.length);
  expect(added.map(({ ofProgram }) => ofProgram).sort()).toEqual([true, undefined]);
  expect(new Set(added.map(({ name }) => name)).size).toBe(2);
});
