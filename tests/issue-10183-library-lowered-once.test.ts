// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10183 — the functions of a library that are lowered for linear memory serve the next program on it.
import { describe, expect, it } from "vitest";
import { KeptLibrary, type StoredLibrary } from "../src/backend/linear/kept-library.js";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { codeWithFacts } from "../src/backend/linear/stored-facts.js";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import {
  constant,
  EMPTY,
  I32,
  INPUT,
  instantiate,
  type NeutralModule,
  neutralModule,
} from "./helpers/neutral-programs.js";

const RECORD = 0;
const HANDLER = 1;
const LIBRARY = { types: 2, functions: 2, globals: 1 };
const [TOTAL, OWN] = [0, 1];
const NODE = { kind: "ref", typeIdx: RECORD } as const;
const FIELD = { type: RECORD, field: 0 } as const;

const defined = (name: string, body: NeutralInstr[], locals: NeutralModule["functions"][number]["locals"] = []) => ({
  name,
  typeIdx: HANDLER,
  body,
  locals,
  exported: false,
});

/** Adds the field of the library's record as often as its argument says, and calls a function value in each pass. */
const total = (own: number): NeutralInstr[] => [
  { op: "global.get", index: 0 },
  { op: "local.set", index: 1 },
  {
    op: "loop",
    ofProgram: true,
    blockType: EMPTY,
    body: [
      INPUT,
      {
        op: "if",
        blockType: EMPTY,
        then: [
          ...[
            { op: "local.get", index: 2 },
            { op: "local.get", index: 1 },
            { op: "record.get", ...FIELD },
          ],
          ...[{ op: "i32.add" }, { op: "local.set", index: 2 }],
          ...[INPUT, constant(1), { op: "i32.sub" }, { op: "local.set", index: 0 }],
          ...[INPUT, { op: "function.value", function: own }, { op: "function.call", type: HANDLER }, { op: "drop" }],
          { op: "br", depth: 1 },
        ] as NeutralInstr[],
      },
    ],
  },
  { op: "local.get", index: 2 },
];

/** What a program has beside the call of the library, by what it changes for the library's code. */
const ADDED: Readonly<Record<string, NeutralInstr[]>> = {
  "nothing more": [INPUT],
  "another function": [INPUT, constant(1), { op: "i32.add" }],
  "a write of the field that the library's loop reads": [
    { op: "global.get", index: 0 },
    INPUT,
    { op: "record.set", ...FIELD },
    INPUT,
  ],
  "a new record, which a function value may make in the library's loop": [
    INPUT,
    { op: "record.new", type: RECORD },
    { op: "record.get", ...FIELD },
  ],
};

function programWith(added: NeutralInstr[], change: (program: NeutralModule) => NeutralModule = (same) => same) {
  const locals = [
    { name: "record", type: { kind: "ref_null", typeIdx: RECORD } as const },
    { name: "sum", type: I32 },
  ];
  return change({
    ...neutralModule(),
    types: [
      { kind: "struct", name: "record", superTypeIdx: -1, fields: [{ name: "f", type: I32, mutable: true }] },
      { kind: "func", params: [I32], results: [I32] },
    ],
    globals: [{ name: "node", type: NODE, mutable: false, init: [constant(7), { op: "record.new", type: RECORD }] }],
    functions: [
      defined("total", total(OWN), locals),
      defined("own", [INPUT, constant(1), { op: "i32.add" }]),
      defined("main", [INPUT, { op: "call", funcIdx: TOTAL }]),
      defined("added", added),
    ],
    exports: ["main", "added"].map((name, i) => ({ name, desc: { kind: "func", index: LIBRARY.functions + i } })),
  });
}

const lowered = (program: NeutralModule, kept?: KeptLibrary) =>
  lowerToLinearMemory(program, { library: { ...LIBRARY, kept } });
/** Whether the second program gets the library's function that was made for the first. */
function isTakenOver(first: NeutralModule, second: NeutralModule): boolean {
  const kept = new KeptLibrary();
  const [a, b] = [lowered(first, kept), lowered(second, kept)];
  expect(emitBinary(b)).toEqual(emitBinary(lowered(second)));
  return a.functions[OWN] === b.functions[OWN];
}
const plain = programWith(ADDED["nothing more"]!);

describe("#10183 functions of a library, lowered once", () => {
  it("give the same programs as when each is lowered alone, in any order", () => {
    const kept = new KeptLibrary();
    const programs = Object.values(ADDED).map((added) => programWith(added));
    for (const program of [...programs, ...programs.toReversed(), ...programs]) {
      const binary = emitBinary(lowered(program, kept));
      expect(binary).toEqual(emitBinary(lowered(program)));
      expect(instantiate(binary).main!(3)).toBe(21);
    }
  });

  it("serve a later process by what they tell, without their code (#10767)", () => {
    const kept = new KeptLibrary();
    lowered(plain, kept);
    const stored = JSON.parse(
      JSON.stringify(
        kept.store(
          () => false,
          (handle) => handle,
        ),
      ),
    ) as StoredLibrary;
    for (const [name, added] of Object.entries(ADDED)) {
      const whole = programWith(added);
      const functions = whole.functions.map((fn, at) => {
        const told = stored.functions[at];
        return told && "facts" in told ? { ...fn, body: codeWithFacts(told.facts, (place) => place) } : fn;
      });
      const later = new KeptLibrary(stored);
      const without = lowered({ ...whole, functions }, later);
      expect([name, later.isTaken]).toEqual([name, Object.keys(ADDED).indexOf(name) < 2]);
      if (!later.isTaken) continue;
      const own = ({ functions }: typeof without) => functions.slice(LIBRARY.functions).map(({ body }) => body);
      expect(without.functions[OWN]!.body).toEqual([{ op: "unreachable" }]);
      expect(own(without)).toEqual(own(lowered(whole)));
    }
  });

  it("serve the next program, also where a pass has written the same code again", () => {
    expect(isTakenOver(plain, programWith(ADDED["another function"]!))).toBe(true);
    expect(isTakenOver(plain, structuredClone(plain))).toBe(true);
  });

  it.each(Object.keys(ADDED).slice(2))("are made anew for a program with %s", (name) => {
    expect(isTakenOver(plain, programWith(ADDED[name]!))).toBe(false);
    expect(isTakenOver(programWith(ADDED[name]!), plain)).toBe(false);
  });

  it("are made anew where a pass has changed the library's code, or its host may pass any value", () => {
    const changed = programWith(ADDED["nothing more"]!, (program) => {
      program.functions[OWN]!.body = [INPUT, constant(2), { op: "i32.add" }];
      return program;
    });
    expect(isTakenOver(plain, changed)).toBe(false);
    const open = programWith(ADDED["nothing more"]!, (program) => {
      const typeIdx = program.types.push({ kind: "func", params: [{ kind: "anyref" }], results: [I32] }) - 1;
      const index = program.functions.push({ ...defined("open", [constant(1)]), typeIdx }) - 1;
      program.exports.push({ name: "open", desc: { kind: "func", index } });
      return program;
    });
    expect(isTakenOver(plain, open)).toBe(false);
  });

  it("may call a function that a pass has added for them behind the program's own", () => {
    const withForm = (added: NeutralInstr[]) =>
      programWith(added, (program) => {
        const form = program.functions.push(defined("own__tail", [INPUT, constant(3), { op: "i32.add" }])) - 1;
        program.functions[OWN]!.body = [INPUT, { op: "return_call", funcIdx: form }];
        return program;
      });
    const more = withForm(ADDED["another function"]!);
    more.functions.splice(LIBRARY.functions + 1, 0, defined("before", [INPUT]));
    more.exports[1]!.desc.index++;
    more.functions[OWN]!.body = [INPUT, { op: "return_call", funcIdx: more.functions.length - 1 }];
    expect(isTakenOver(withForm(ADDED["nothing more"]!), more)).toBe(true);
    const { main, added } = instantiate(emitBinary(lowered(more)));
    expect([main!(2), added!(2)]).toEqual([14, 3]);
  });

  it("are made anew where only a name, the place of a callee or an unusual key differs", () => {
    const withOwn = (change: (own: NeutralModule["functions"][number], program: NeutralModule) => void) =>
      programWith(ADDED["nothing more"]!, (program) => {
        change(program.functions[OWN]!, program);
        return program;
      });
    expect(
      isTakenOver(
        plain,
        withOwn((own) => (own.name = "own_")),
      ),
    ).toBe(false);

    /** The library's function calls two that a pass has added, which stand behind `before` others. */
    const withForms = (before: number, calls: readonly [number, number]) =>
      withOwn((own, program) => {
        for (let i = 0; i < before; i++) program.functions.push(defined(`before${i}`, [INPUT]));
        const first = program.functions.length;
        for (const add of [1, 10]) program.functions.push(defined("form", [INPUT, constant(add), { op: "i32.add" }]));
        own.body = [INPUT, ...calls.map((form): NeutralInstr => ({ op: "call", funcIdx: first + form }))];
      });
    expect(isTakenOver(withForms(0, [0, 1]), withForms(1, [0, 1]))).toBe(true);
    // Function 5 is the second form in one program and the first in the other.
    expect(isTakenOver(withForms(0, [1, 1]), withForms(1, [0, 0]))).toBe(false);

    const keyed = (key: object) => withOwn((own) => (own.body = [{ ...INPUT, ...key } as NeutralInstr]));
    expect(isTakenOver(keyed({ proven: undefined }), keyed({ nullable: true }))).toBe(false);
  });

  it("may not name a variable of the program", () => {
    const naming = programWith(ADDED["nothing more"]!, (program) => {
      program.globals.push({ name: "counter", type: I32, mutable: true, init: [constant(0)] });
      program.functions[OWN]!.body = [{ op: "global.get", index: LIBRARY.globals }];
      return program;
    });
    expect(() => lowered(naming, new KeptLibrary())).toThrow("the program's variable counter");
  });
});
