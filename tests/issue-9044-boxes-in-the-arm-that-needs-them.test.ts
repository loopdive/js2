// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9044 — the box of a number moves into the one arm of an `if` that has all its uses.
import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, irVal, verifyIrFunction, type IrFunction, type IrInstr } from "../src/ir/index.js";
import { sinkBoxedNumbers } from "../src/ir/passes/sink-boxed-numbers.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const identities = createTestIrFunctionIdentityFactory("issue-9044");
const [I32, F64, CARRIER] = (["i32", "f64", "externref"] as const).map((kind) => irVal({ kind })) as [
  never,
  never,
  never,
];

// Value 0 is the condition, 1 the number, 2 its box and 3 another value; 4 and up are for the row.
const [COND, NUMBER, BOX, OTHER] = [0, 1, 2, 3].map(asValueId) as [never, never, never, never];
const intrinsic = (id: string, arg: number, result: number, resultType: never): IrInstr =>
  ({ kind: "intrinsic", id, version: 1, args: [arg], result: asValueId(result), resultType }) as unknown as IrInstr;
const box = (): IrInstr => intrinsic("js.number.box", NUMBER, BOX, CARRIER);
const read = (value: number, result: number): IrInstr => intrinsic("js.number.unbox", value, result, F64);
const branch = (then: IrInstr[], otherwise: IrInstr[] = []): IrInstr =>
  ({ kind: "if.stmt", cond: COND, then, else: otherwise, result: null, resultType: null }) as IrInstr;
const choose = (thenValue: number, elseValue: number, then: IrInstr[], otherwise: IrInstr[]): IrInstr =>
  ({
    kind: "if",
    cond: COND,
    then,
    thenValue,
    else: otherwise,
    elseValue,
    result: asValueId(9),
    resultType: CARRIER,
  }) as IrInstr;
/** A `switch` whose last clause is the default, or has a test too. */
const clauses = (last: "default" | "tested", ...bodies: IrInstr[][]): IrInstr =>
  ({
    kind: "switch",
    disc: NUMBER,
    discSlot: 0,
    tests: bodies.map((_, index) => (last === "default" && index === bodies.length - 1 ? null : index)),
    bodies,
    breakLabel: 0,
    result: null,
    resultType: null,
  }) as unknown as IrInstr;
const block = (body: IrInstr[]): IrInstr =>
  ({ kind: "labeled.block", label: 0, body, result: null, resultType: null }) as unknown as IrInstr;
const loop = (body: IrInstr[]): IrInstr =>
  ({ kind: "while.loop", result: null, resultType: null, condValue: COND, cond: [], body }) as unknown as IrInstr;

function functionOf(instrs: IrInstr[], result: number = OTHER): IrFunction {
  return {
    ...identities.next("f"),
    params: [
      { value: COND, type: I32, name: "cond" },
      { value: NUMBER, type: F64, name: "number" },
      { value: OTHER, type: CARRIER, name: "other" },
    ],
    resultTypes: [CARRIER],
    exported: true,
    valueCount: 10,
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs,
        terminator: { kind: "return", values: [asValueId(result)] },
      },
    ],
  };
}

const fail = (): IrInstr => ({ kind: "throw", value: OTHER, result: null, resultType: null }) as IrInstr;

const MOVED: readonly (readonly [string, IrInstr[], IrInstr[], number?])[] = [
  ["the else arm", [box(), branch([], [read(BOX, 4)])], [branch([], [box(), read(BOX, 4)])]],
  [
    "the deepest arm with all uses",
    [box(), branch([branch([read(BOX, 4), read(BOX, 5)])])],
    [branch([branch([box(), read(BOX, 4), read(BOX, 5)])])],
  ],
  [
    "the arm around a test whose other side throws",
    [box(), branch([branch([read(BOX, 4)], [fail()])])],
    [branch([box(), branch([read(BOX, 4)], [fail()])])],
  ],
  [
    "an arm beside it, inside one whose other side throws",
    [branch([box(), branch([read(BOX, 4)])], [fail()])],
    [branch([branch([box(), read(BOX, 4)])], [fail()])],
  ],
  [
    "the arm around two arms that use it",
    [box(), branch([branch([read(BOX, 4)], [read(BOX, 5)])])],
    [branch([box(), branch([read(BOX, 4)], [read(BOX, 5)])])],
  ],
  [
    "an arm whose value it is",
    [box(), choose(BOX, OTHER, [read(OTHER, 4)], [])],
    [choose(BOX, OTHER, [box(), read(OTHER, 4)], [])],
    9,
  ],
  [
    "an empty arm whose value it is",
    [box(), branch([choose(BOX, OTHER, [], [])])],
    [branch([choose(BOX, OTHER, [box()], [])])],
  ],
  [
    "an arm in front of the loop in it",
    [box(), branch([loop([read(BOX, 4)])])],
    [branch([box(), loop([read(BOX, 4)])])],
  ],
  [
    "an arm of the same pass of a loop",
    [loop([box(), branch([read(BOX, 4)])])],
    [loop([branch([box(), read(BOX, 4)])])],
  ],
  [
    "the clause of a switch",
    [box(), clauses("default", [read(OTHER, 4)], [read(BOX, 5)])],
    [clauses("default", [read(OTHER, 4)], [box(), read(BOX, 5)])],
  ],
  [
    "the only clause of a switch, which can match nothing",
    [box(), clauses("tested", [read(BOX, 4)])],
    [clauses("tested", [box(), read(BOX, 4)])],
  ],
  [
    "a clause where all others throw, but none may match",
    [box(), clauses("tested", [read(BOX, 4)], [fail()])],
    [clauses("tested", [box(), read(BOX, 4)], [fail()])],
  ],
  [
    "an arm in a block of a clause",
    [box(), clauses("default", [block([branch([read(BOX, 4)])])], [])],
    [clauses("default", [block([branch([box(), read(BOX, 4)])])], [])],
  ],
];

const KEPT: readonly (readonly [string, IrInstr[], number?])[] = [
  ["both arms use it", [box(), branch([read(BOX, 4)], [read(BOX, 5)])]],
  ["it is used beside the arm", [box(), branch([read(BOX, 4)]), read(BOX, 5)]],
  ["the function returns it", [box(), branch([read(BOX, 4)])], BOX],
  ["a loop would make it again", [box(), loop([branch([read(BOX, 4)])])]],
  ["two clauses of a switch use it", [box(), clauses("default", [read(BOX, 4)], [read(BOX, 5)])]],
  ["nothing passes a block by", [box(), block([read(BOX, 4)])]],
  ["every other clause throws", [box(), clauses("default", [read(BOX, 4)], [fail()])]],
  ["the other side throws", [box(), branch([read(BOX, 4)], [fail()])]],
  ["it stands where it is used, and the other side throws", [branch([box(), read(BOX, 4)], [fail()])]],
];

describe("#9044 where the box of a number goes", () => {
  it.each(MOVED)("%s", (_, instrs, expected, result) => {
    const moved = sinkBoxedNumbers(functionOf(instrs, result));
    expect(moved.blocks[0]!.instrs).toEqual(expected);
    expect(verifyIrFunction(moved)).toEqual([]);
  });

  it.each(KEPT)("nowhere where %s", (_, instrs, result) => {
    const fn = functionOf(instrs, result);
    expect(sinkBoxedNumbers(fn)).toBe(fn);
  });

  it("into one of two arms that share a list", () => {
    const shared = [read(OTHER, 4)].map((instr) => ({ ...instr, result: null, resultType: null }) as IrInstr);
    const moved = sinkBoxedNumbers(functionOf([box(), choose(BOX, OTHER, shared, shared)], 9));
    expect(moved.blocks[0]!.instrs).toEqual([choose(BOX, OTHER, [box(), ...shared], shared)]);
  });

  it("nowhere where another block uses it", () => {
    const fn = functionOf([box(), branch([read(BOX, 4)])]);
    const [first] = fn.blocks;
    const next = { kind: "br", branch: { target: asBlockId(1), args: [] } } as const;
    const two = {
      ...fn,
      blocks: [
        { ...first!, terminator: next },
        { ...first!, id: asBlockId(1), instrs: [branch([read(BOX, 5)])] },
      ],
    };
    expect(sinkBoxedNumbers(two)).toBe(two);
  });
});

const PROGRAM = `var out = "";
function put(v) { out += String(v) + ";"; }
var list = [1.5, -0, 3], object = { 0: "zero", "1.5": "text", NaN: "nan" }, words = new Float32Array(3), text = "word";
function read(o, i) { i = +i; return o[i]; }
function update(o, i, v) { i = +i; o[i] += v; o[i]++; return o[i]; }
function pick(c, x) { x = +x; var y = c ? x : "none"; return [y, c && x, c || x, typeof y].join(); }
function many(o, i) { i = +i; var s = ""; for (var k = 0; k < 3; k++) { if (k !== 1) s += o[i + k]; else if (o === list) s += o[i]; } return s; }
function keep(i) { i = +i; var all = []; try { all.push(i); if (i > 1) throw i; all.push(object[i]); } catch (e) { all.push(e === i, e); } return all.join(); }
var places = [0, 1, 1.5, 2, NaN, -1, 1e10];
for (var p = 0; p < places.length; p++) {
  for (var o of [list, object, words, text]) { put(read(o, places[p])); put(many(o, places[p])); }
  for (o of [list, object, words]) put(update(o, places[p], 0.25));
  put(pick(true, places[p])); put(pick(false, places[p])); put(keep(places[p]));
}
put(list.length);`;

describe.each(["wasmgc", "linear"] as const)("#9044 on %s", (backend) => {
  it(
    "programs that use a number as a key and as a value agree with node",
    async () => {
      await agreesWithNode(PROGRAM, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    SLOW,
  );
});
