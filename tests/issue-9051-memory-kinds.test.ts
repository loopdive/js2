// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9051) Effects name the kinds of memory they touch, and value numbering reuses a read as long as nothing on the way
// wrote its kind.
import { describe, expect, it } from "vitest";
import {
  asBlockId,
  asLabelId,
  asValueId,
  irVal,
  irVec,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../src/ir/nodes.js";
import type { IrElementMemory } from "../src/ir/core/call-effects.js";
import { effectsConflict, effectsOf, ownEffectsOf, writesMemory } from "../src/ir/analysis/effects.js";
import { createGvnCounters, gvnCore } from "../src/ir/passes/gvn-core.js";
import { itAnswersLikeJavaScript } from "./helpers/program-answers.js";
import { f64, identityFunction } from "./helpers/typed-middleend-fixtures.js";

const i32 = irVal({ kind: "i32" });
const id = asValueId;
const VEC = 0;
const INDEX = 1;
const VALUE = 2;
const target = (name: string) =>
  ({
    kind: "global",
    name,
    binding: { kind: "support", bindingId: `ir-binding:v1:global:${name}` },
  }) as unknown as Extract<IrInstr, { kind: "global.get" }>["target"];

const none = { result: null, resultType: null } as const;
const getGlobal = (name: string, result: number): IrInstr => ({
  kind: "global.get",
  target: target(name),
  result: id(result),
  resultType: f64,
});
const setGlobal = (name: string, value = VALUE): IrInstr => ({
  kind: "global.set",
  target: target(name),
  value: id(value),
  ...none,
});
const element = (result: number): IrInstr => ({
  kind: "vec.get",
  vec: id(VEC),
  index: id(INDEX),
  memory: "vector numbers",
  result: id(result),
  resultType: f64,
});
const storeInto = (memory: IrElementMemory): IrInstr => ({
  kind: "vec.set",
  vec: id(VEC),
  index: id(INDEX),
  newValue: id(VALUE),
  memory,
  ...none,
});
const setElement = storeInto("vector numbers");
const setLength: IrInstr = { kind: "vec.set_length", vec: id(VEC), length: id(INDEX), ...none };
const call: IrInstr = {
  kind: "call",
  target: { kind: "func", name: "f", binding: { kind: "intrinsic", symbol: "f" } },
  args: [],
  ...none,
};
const thrown = { kind: "throw", value: id(VALUE), ...none } as unknown as IrInstr;
const when = (then: readonly IrInstr[]): IrInstr => ({ kind: "if.stmt", cond: id(INDEX), then, else: [], ...none });
const loop = (body: readonly IrInstr[]): IrInstr =>
  ({ kind: "while.loop", cond: [], condValue: id(INDEX), body, ...none }) as unknown as IrInstr;
const block = (body: readonly IrInstr[]): IrInstr =>
  ({ kind: "labeled.block", label: asLabelId(0), body, ...none }) as unknown as IrInstr;

function program(instrs: readonly IrInstr[], over: Partial<IrFunction> = {}): IrFunction {
  const fn = identityFunction();
  return {
    ...fn,
    params: [
      { name: "vec", value: id(VEC), type: irVec(f64, false) },
      { name: "index", value: id(INDEX), type: i32 },
      { name: "value", value: id(VALUE), type: f64 },
    ],
    valueCount: 20,
    blocks: [{ ...fn.blocks[0]!, instrs, terminator: { kind: "return", values: [id(11)] } }],
    ...over,
  };
}

/** What the function returns once values are numbered: 11 is its own read. */
function answer(instrs: readonly IrInstr[], over?: Partial<IrFunction>): number {
  const [{ terminator }] = gvnCore(program(instrs, over), {}, createGvnCounters()).blocks as [IrFunction["blocks"][0]];
  if (terminator.kind !== "return") throw new Error(terminator.kind);
  return terminator.values[0]!;
}

describe("#9051 — the kinds of memory an instruction touches", () => {
  const conflict = (a: IrInstr, b: IrInstr) => effectsConflict(effectsOf(a), effectsOf(b));

  it("only the same kind conflicts, and a call conflicts with all", () => {
    expect(conflict(getGlobal("a", 10), setGlobal("a"))).toBe(true);
    expect(conflict(getGlobal("a", 10), setGlobal("b"))).toBe(false);
    expect(conflict(setGlobal("a"), setGlobal("b"))).toBe(false);
    expect(conflict(element(10), setElement)).toBe(true);
    // (#11090) An array holds its numbers and its references apart.
    expect(conflict(element(10), storeInto("vector references"))).toBe(false);
    expect(conflict(element(10), setLength)).toBe(false);
    expect(conflict(element(10), setGlobal("a"))).toBe(false);
    for (const access of [getGlobal("a", 10), element(10), setElement, setLength])
      expect(conflict(access, call)).toBe(true);
  });

  it("tells a throw from a write, and an instruction from what its buffers do", () => {
    expect(writesMemory(effectsOf(thrown))).toBe(false);
    expect(conflict(thrown, element(10))).toBe(true);
    expect(writesMemory(effectsOf(when([setElement])))).toBe(true);
    expect(writesMemory(ownEffectsOf(when([setElement])))).toBe(false);
    expect(writesMemory(effectsOf(call))).toBe(true);
  });
});

describe("#9051 — a read is reused until its kind of memory is written", () => {
  it.each<[string, readonly IrInstr[]]>([
    ["nothing between", []],
    ["a write of another kind", [setGlobal("a"), setLength]],
    ["a write of another kind in an arm", [when([setGlobal("a")])]],
    ["a loop that writes another kind", [loop([setGlobal("a")])]],
    ["a throw in an arm", [when([thrown])]],
  ])("%s", (_, between) => {
    expect(answer([element(10), ...between, element(11)])).toBe(10);
  });

  it.each<[string, readonly IrInstr[]]>([
    ["a write", [setElement, call]],
    ["a call", [call]],
    ["a write in an arm", [when([setElement])]],
    ["a write in a loop", [loop([setElement])]],
    ["a write in a labeled block", [block([setElement])]],
    ["a call two buffers deep", [block([when([call])])]],
  ])("not across %s", (_, between) => {
    expect(answer([element(10), ...between, element(11)])).toBe(11);
  });

  it("a read behind a write of the same location is the written value, and a call ends that", () => {
    expect(answer([setElement, element(11)])).toBe(VALUE);
    expect(answer([setGlobal("a"), getGlobal("a", 11)])).toBe(VALUE);
    expect(answer([setGlobal("a"), getGlobal("b", 11)])).toBe(11);
    expect(answer([setGlobal("a"), call, getGlobal("a", 11)])).toBe(11);
    expect(answer([setGlobal("a"), setGlobal("a", 3), getGlobal("a", 11)], { params: [] })).toBe(11);
  });

  it("a read in a loop does not see one in front of it if the loop writes further down", () => {
    const inLoop = (rest: readonly IrInstr[]) => {
      const fn = gvnCore(
        program([element(10), loop([element(11), setGlobal("a", 11), ...rest])]),
        {},
        createGvnCounters(),
      );
      const [, repeated] = fn.blocks[0]!.instrs;
      if (repeated?.kind !== "while.loop") throw new Error("no loop");
      return (repeated.body[1] as Extract<IrInstr, { kind: "global.set" }>).value;
    };
    expect(inLoop([])).toBe(10);
    expect(inLoop([setElement])).toBe(11);
  });

  it("a block with two predecessors forgets what may have been written on the way", () => {
    const branch = (to: number) => ({ target: asBlockId(to), args: [] });
    const blockOf = (at: number, instrs: readonly IrInstr[], terminator: IrFunction["blocks"][0]["terminator"]) => ({
      id: asBlockId(at),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator,
    });
    const fn = program([], {
      blocks: [
        blockOf(0, [element(10)], { kind: "br_if", condition: id(INDEX), ifTrue: branch(1), ifFalse: branch(2) }),
        blockOf(1, [element(11)], { kind: "return", values: [id(11)] }),
        blockOf(2, [], { kind: "br_if", condition: id(INDEX), ifTrue: branch(3), ifFalse: branch(4) }),
        blockOf(3, [element(12)], { kind: "return", values: [id(12)] }),
        blockOf(4, [setElement], { kind: "br", branch: branch(3) }),
      ],
    });
    const returned = gvnCore(fn, {}, createGvnCounters()).blocks.map(({ terminator }) =>
      terminator.kind === "return" ? terminator.values[0] : undefined,
    );
    expect([returned[1], returned[3]]).toEqual([10, 12]);
  });

  it("tells the numbers apart that JSON writes alike", () => {
    const number = (value: number, result: number): IrInstr => ({
      kind: "const",
      value: { kind: "f64", value },
      result: id(result),
      resultType: f64,
    });
    expect(answer([number(0, 10), number(0, 11)])).toBe(10);
    expect(answer([number(0, 10), number(-0, 11)])).toBe(11);
    expect(answer([number(Infinity, 10), number(-Infinity, 11)])).toBe(11);
    expect(answer([number(Infinity, 10), number(NaN, 11)])).toBe(11);
  });

  it("a repeated value that nothing uses is no change, so it asks for no further round", () => {
    const fn = program([element(10), element(11)]);
    const unused = { ...fn, blocks: [{ ...fn.blocks[0]!, terminator: { kind: "return" as const, values: [id(10)] } }] };
    expect(gvnCore(unused, {}, createGvnCounters())).toBe(unused);
  });

  it("no read is reused in a function that suspends, and no new object stands for another", () => {
    expect(answer([element(10), element(11)], { funcKind: "generator" })).toBe(11);
    const fresh = (result: number): IrInstr =>
      ({
        kind: "refcell.new",
        value: id(VALUE),
        result: id(result),
        resultType: { kind: "boxed", inner: { kind: "f64" } },
      }) as IrInstr;
    expect(answer([fresh(10), fresh(11)])).toBe(11);
  });
});

describe("#9139 — what the condition of a loop computes serves the rest of the pass and what follows the loop", () => {
  const LABEL = asLabelId(1);
  const jump = (mode: "break" | "continue", label = LABEL): IrInstr => ({ kind: "br.label", label, mode, ...none });
  const testing = (cond: readonly IrInstr[], body: readonly IrInstr[], over: object = {}): IrInstr =>
    ({ kind: "while.loop", cond, condValue: id(INDEX), body, loopLabel: LABEL, ...none, ...over }) as IrInstr;
  const inner = { loopLabel: asLabelId(2) };

  it.each<[string, readonly IrInstr[], object?]>([
    ["nothing", []],
    ["a write", [setElement, call]],
    ["a write and a jump to the next pass", [setElement, when([jump("continue")]), call]],
    ["a write and a loop with a break of its own", [call, testing([], [jump("break", inner.loopLabel)], inner)]],
    ["a break without a write", [when([jump("break")])]],
    ["an update", [call], { kind: "for.loop", update: [call] }],
    ["a write and no label, so without a break", [call], { loopLabel: undefined }],
  ])("behind a loop with %s", (_, body, over) => {
    expect(answer([testing([element(10)], body, over), element(11)])).toBe(10);
  });

  it.each<[string, IrInstr]>([
    ["a write in the condition", testing([element(10), call], [])],
    ["a write in front of a break", testing([element(10)], [call, when([jump("break")])])],
    ["a condition at the end of each pass", testing([element(10)], [], { postCond: true })],
    ["a value of the body", testing([], [element(10)])],
  ])("not %s", (_, before) => {
    expect(answer([before, element(11)])).toBe(11);
  });

  it("in the body and the update until they write", () => {
    const stored = (first: IrInstr): readonly number[] => {
      const body = [element(11), setGlobal("a", 11), first, element(12), setGlobal("a", 12)];
      const update = [element(13), setGlobal("a", 13)];
      const loop = testing([element(10)], body, { kind: "for.loop", update });
      const [changed] = gvnCore(program([loop]), {}, createGvnCounters()).blocks[0]!.instrs;
      if (changed?.kind !== "for.loop") throw new Error("no loop");
      return [...changed.body, ...changed.update].flatMap((instr) => (instr.kind === "global.set" ? instr.value : []));
    };
    expect(stored(setLength)).toEqual([10, 10, 10]);
    expect(stored(call)).toEqual([10, 12, 13]);
  });
});

describe("#9139 — an `if` with a value is a value like others", () => {
  /** `index ? vec[index] : 0`, whose arms define `result + 1` and `result + 2`. */
  const choice = (result: number, over: object = {}): IrInstr =>
    ({
      kind: "if",
      cond: id(INDEX),
      then: [element(result + 1)],
      thenValue: id(result + 1),
      else: [{ kind: "const", value: { kind: "f64", value: 0 }, result: id(result + 2), resultType: f64 }],
      elseValue: id(result + 2),
      result: id(result),
      resultType: f64,
      ...over,
    }) as IrInstr;

  it("with the same arms, whatever the ids in them", () => {
    expect(answer([choice(5), setLength, choice(11)])).toBe(5);
  });

  /** `index ? vec[index] : NaN`, compared with `value` or added to it. */
  const missing = (result: number): IrInstr =>
    choice(result, {
      else: [{ kind: "const", value: { kind: "f64", value: NaN }, result: id(result + 2), resultType: f64 }],
    });
  const used = (op: "f64.lt" | "f64.add", lhs: number, result: number): IrInstr => ({
    kind: "binary",
    op,
    lhs: id(lhs),
    rhs: id(VALUE),
    result: id(result),
    resultType: op === "f64.add" ? f64 : i32,
  });
  /** The left operand of the instruction behind two equal branches, which uses the second one. */
  const second = (behind: IrInstr, branch = missing): IrValueId => {
    const fn = program([branch(5), used("f64.lt", 5, 8), branch(11), behind]);
    const user = gvnCore(fn, {}, createGvnCounters()).blocks[0]!.instrs.at(-1);
    if (user?.kind !== "binary") throw new Error("no user");
    return user.lhs;
  };

  it("unless comparisons alone use it and an arm is NaN: they move into the arms, each into its own branch", () => {
    const fn = program([missing(5), used("f64.add", 5, 8), missing(11), used("f64.add", 11, 14)]);
    expect(answer(fn.blocks[0]!.instrs)).toBe(5);
    expect(second(used("f64.lt", 11, 14))).toBe(11);
    expect(second(used("f64.lt", 11, 14), choice)).toBe(5);
  });

  it("unless it answers a boolean, which becomes a jump for each operand", () => {
    const boolean = { resultType: irVal({ kind: "i32", boolean: true }) };
    expect(answer([choice(5, boolean), choice(11, boolean)])).toBe(11);
  });

  it.each<[string, readonly IrInstr[]]>([
    [
      "with another of the values an arm computes",
      [5, 11].map((at, n) =>
        choice(at, { then: [element(at + 1), getGlobal("a", at + 3)], thenValue: id(at + 1 + 2 * n) }),
      ),
    ],
    ["with another condition", [choice(5, { cond: id(VEC) }), choice(11)]],
    ["with another value of an arm", [choice(5, { thenValue: id(VALUE) }), choice(11)]],
    ["with other instructions in an arm", [choice(5, { then: [getGlobal("a", 6)] }), choice(11)]],
    ["across a write of what an arm reads", [choice(5), call, choice(11)]],
    ["with a write in an arm", [choice(5, { then: [call, element(6)] }), choice(11, { then: [call, element(12)] })]],
  ])("not %s", (_, instrs) => {
    expect(answer(instrs)).toBe(11);
  });
});

describe("#9051 — compiled programs answer what JavaScript answers", () => {
  itAnswersLikeJavaScript({
    "a global that a called function changes": `
      let g = 1; let h = 2;
      function bump(n) { g = g + n; return g; }
      export function run(n) { let s = g; h = h + 1; s = s * 10 + g; bump(n); s = s * 10 + g; g = 7; return s * 10 + g + h; }`,
    "elements read again after stores through another name": `
      export function run(n) {
        const a = [n, n + 1, n + 2]; const b = n > 2 ? a : [9, 9, 9];
        let s = a[0] + a[0]; b[0] = 50; s = s * 100 + a[0]; a[1] = a[1] + a[0]; return s * 100 + a[1] + b[1];
      }`,
    "a sort, which reads what it has just compared": `
      export function run(n) {
        const a = []; for (let i = 0; i < 12; i++) a[i] = (i * 7 + n) % 11;
        for (let i = 0; i < a.length; i++) for (let j = 0; j + 1 < a.length; j++)
          if (a[j] > a[j + 1]) { const t = a[j]; a[j] = a[j + 1]; a[j + 1] = t; }
        let s = 0; for (let i = 0; i < a.length; i++) s = s * 3 + a[i]; return s;
      }`,
    "a captured variable written by a closure": `
      export function run(n) {
        let c = n; const add = () => { c = c + 5; }; let s = c + c; add(); s = s * 100 + c; c = 1; add(); return s * 100 + c;
      }`,
    "a store that a throw skips": `
      let g = 3;
      export function run(n) { const before = g; try { if (n > 2) throw 1; g = 9; } catch (e) { g = g + 20; } return before * 100 + g; }`,
    "a scanner that asks its condition again in the pass and behind it": `
      const text = [7, 7, 1, 2, 3, 7, 4, 7, 7]; let pos = 0;
      const peek = () => (pos < text.length ? text[pos] : -1);
      export function run(n) {
        let s = 0; pos = 0;
        while (peek() !== -1) {
          while (peek() === 7) pos++;
          if (peek() === -1) break;
          let v = 0;
          while (peek() !== 7 && peek() !== -1) { v = v * 10 + peek(); if (v > 100 * n) break; pos++; }
          s = s * 50 + v + peek(); pos++;
        }
        return s * 10 + pos;
      }`,
    "a loop left by a break behind a store": `
      let g = 0;
      export function run(n) {
        g = n; let s = 0;
        while (g < 20) { g = g + 7; if (g % 3 === 0) { g = 40; break; } s = s * 10 + g; }
        return s * 100 + g;
      }`,
    "a loop in a try that ends in the middle of a pass": `
      let g = 0;
      export function run(n) {
        g = n; let s = 0;
        try { while (g < 20) { g = g + 7; if (g > 12) throw g; s += g; } } catch (e) { s = s * 100 + g; }
        return s * 100 + g;
      }`,
    "a getter between two reads": `
      let g = 1;
      export function run(n) { const o = { get x() { g = g + n; return 1; } }; let s = g; s = s * 100 + o.x; return s * 100 + g; }`,
  });
});
