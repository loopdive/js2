// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9133: a loop reads the characters of a string without a call, and one that only puts a joined string together has no
 * memory to give back. Each program answers what the JS engine does, on both backends.
 */
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irIntrinsicFuncRef } from "../src/ir/callable-bindings.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import { asValueId, forEachInstrDeep, irVal, type IrInstr, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { forwardBoxedNumbers } from "../src/ir/passes/forward-boxed-numbers.js";
import { hoistInvariants } from "../src/ir/passes/hoist-invariants.js";
import { realmCall } from "../src/ir/program/dynamic-realm-calls.js";
import { carried, STRING } from "../src/ir/program/dynamic-value-types.js";
import { positions } from "../src/ir/program/string-positions.js";
import { bin, fn, forLoop, write } from "./helpers/slot-ir.js";
import { readFlatStrings } from "../src/ir/passes/read-flat-strings.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { constant, EMPTY, I32, INPUT, lower, nullable, run } from "./helpers/neutral-programs.js";
import { expectSameAsRead } from "./helpers/packed-columns.js";
import { expected, runAll, type VectorProgramTarget } from "./helpers/number-vector-programs.js";

const ids = createTestIrFunctionIdentityFactory("characters-without-a-call");
const F64 = irVal({ kind: "f64" });
const I32_TYPE = irVal({ kind: "i32" });

/** The realm functions an instruction sequence calls, in the order of the code. */
function called(instrs: readonly IrInstr[]): readonly string[] {
  const names: string[] = [];
  const note = (name: string | undefined): void => void (name && names.push(name.replace("js.object.", "")));
  for (const instr of instrs) forEachInstrDeep(instr, (at) => note(calledIntrinsic(at)));
  return names;
}

const verified = (fn: IrFunction): IrFunction => {
  expect(verifyIrFunction(fn)).toEqual([]);
  expectSameAsRead(fn);
  return fn;
};

/** A compile takes seconds, and much longer on a machine that is busy. */
const SLOW = 180_000;

/** Joined at run time, a slice of another string, two bytes a unit, surrogate pairs, empty. */
const TEXTS = `
  let joined = ""; for (let i = 0; i < 30; i++) joined = joined + "ab" + i;
  const texts = ["abc", "", joined, joined.substring(3, 20), "漢字かな漢", "a😀b\\ud83d", "x".repeat(300) + joined, "$1-$&"];
  let h = 7;
  const see = (v) => { h = (Math.imul(h, 31) + (v === v ? v | 0 : 99)) | 0; };`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "each unit, and two behind the end": `
    for (const t of texts) for (let i = 0; i < t.length + 2; i++) see(t.charCodeAt(i));`,
  "different bounds, skipped iterations and a replacement string": `
    for (const t of texts) {
      let s = t;
      for (let i = 0; i < t.length; i++) {
        if (i === 1) { s = "x"; continue; }
        see(s.charCodeAt(i));
      }
      for (let i = -1; i < t.length; i += 2) see(t.charCodeAt(i));
    }`,
  "an index that is no index": `
    const places = [-1, -0, 0.5, 1.99, NaN, Infinity, -Infinity, 1e10, -1e10, 2147483647, 4294967296, undefined, null, "2"];
    for (const t of texts) for (const at of places) see(t.charCodeAt(at));`,
  "outside of a loop": `
    see(texts[0].charCodeAt(1)); see(joined.charCodeAt(40)); see(texts[1].charCodeAt(0)); see(joined.charCodeAt(-1));`,
  "a string that grows in the loop that reads it": `
    let s = ""; for (let i = 0; i < 200; i++) { s = s + "k" + i; see(s.charCodeAt(i)); see(s.charCodeAt(s.length - 1)); }`,
  "another string in each pass": `
    for (let i = 0; i < 3000; i++) { const s = "p" + i + "q"; see(s.charCodeAt(i % 7)); }`,
  "a joined string that a loop finds first": `
    let late = "x"; for (let i = 0; i < 50; i++) late = late + i; let at = 0;
    while (at < late.length && late.charCodeAt(at) !== 57) at++; see(at);`,
  "code points": `
    for (const t of texts) { for (let i = 0; i <= t.length; i++) see(t.codePointAt(i)); for (const c of t) see(c.length); see([...t].length); }`,
  "templates of a replacement": `
    const read = (t) => { for (let i = 0; i < t.length; i++) see(t.charCodeAt(i)); };
    read("a-b-c".replace(/(b)/, "[$1$&$$$\`$'$2]")); read("aXbX".replaceAll("X", "$&$&")); read("a1b22".replace(/\\d+/g, "<$&>"));`,
  "the parts of a split": `
    const read = (t) => { for (let i = 0; i < t.length; i++) see(t.charCodeAt(i)); };
    for (const part of "a, b,c".split(/, ?/)) read(part); for (const part of joined.split("b")) see(part.length);`,
  "what JSON.rawJSON takes": `
    for (const t of ["12", " 1", "1 ", "\\t2", "[1]", joined, '"' + joined + '"']) {
      try { see(JSON.stringify({ a: JSON.rawJSON(t) }).length); } catch (error) { see(-1); }
    }`,
};

describe.each<VectorProgramTarget>(["standalone", "linear"])("#9133 characters on %s", (target) => {
  it(
    "are those of the JS engine",
    async () => {
      const titles = Object.keys(PROGRAMS);
      const names = titles.map((_, at) => `f${at}`);
      const source = names
        .map((name, at) => `export function ${name}() {${TEXTS}${PROGRAMS[titles[at]!]} return h; }`)
        .join("\n");
      const { values } = await runAll(source, names, target);
      expect(Object.fromEntries(titles.map((title, at) => [title, values[at]]))).toEqual(
        Object.fromEntries(titles.map((title, at) => [title, expected(source, names[at])])),
      );
    },
    SLOW,
  );
});

describe("#9133 a read of a unit", () => {
  /** `text.charCodeAt(at)` in front of a loop, and in the arm of an `if` in it. */
  function readsTwice(): IrFunction {
    const b = new IrFunctionBuilder(ids.next("reads"), [F64]);
    const text = b.addParam("text", { kind: "string" });
    const at = b.addParam("at", I32_TYPE);
    const more = b.addParam("more", irVal({ kind: "i32", boolean: true }));
    b.openBlock();
    const read = () => b.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text, at], F64)!;
    const first = read();
    const slot = b.declareSlot("unit", { kind: "f64" });
    const body = b.collectBodyInstrs(() => {
      b.emitIfStmt({ cond: more, then: b.collectBodyInstrs(() => b.emitSlotWrite(slot, read())), else: [] });
    });
    b.emitWhileLoop({ cond: [], condValue: more, body });
    b.terminate({ kind: "return", values: [first] });
    return verified(b.finish());
  }

  it("keeps the call outside of a loop, and has none in it unless the string has to be joined", () => {
    expect(called(verified(readFlatStrings(readsTwice())).blocks[0]!.instrs)).toEqual([
      "string-char-code-at",
      "string-is-flat",
      "string-flatten",
      "flat-string-unit",
    ]);
  });

  it("leaves a conditional read in its arm", () => {
    const input = verified(readFlatStrings(readsTwice()));
    expect(hoistInvariants(input, true)).toBe(input);
  });

  it("changes nothing where no loop reads one", () => {
    const b = new IrFunctionBuilder(ids.next("none"), [F64]);
    b.openBlock();
    b.terminate({ kind: "return", values: [b.emitConst({ kind: "f64", value: 1 }, F64)] });
    const fn = b.finish();
    expect(readFlatStrings(fn)).toBe(fn);
  });
});

describe("#9906 a string scanned from zero", () => {
  function scan(start = 0, stride = 1, same = true, barrier = false) {
    const i = asValueId(70);
    const text = asValueId(90);
    const other = asValueId(91);
    const before: IrInstr[] = [];
    const cond: IrInstr[] = [];
    let id = 1;
    const fresh = () => asValueId(id++);
    const init = positions(fresh, before);
    const initial = init.constant(start);
    const step = init.constant(stride);
    const p = positions(fresh, cond);
    const input = fresh();
    const projected = fresh();
    cond.push(carried(text, input), {
      kind: "intrinsic",
      id: "js.value.as_string",
      version: 1,
      args: [input],
      result: projected,
      resultType: STRING,
    });
    const test = p.below(i, p.length(projected));
    const body: IrInstr[] = [];
    if (barrier) body.push(realmCall("js.object.get", [input, input, input], asValueId(22)));
    const readText = fresh();
    body.push({
      kind: "intrinsic",
      id: "js.value.as_string",
      version: 1,
      args: [input],
      result: readText,
      resultType: STRING,
    });
    body.push(realmCall("js.object.string-char-code-at", [same ? readText : other, i], asValueId(20)), write(20));
    const loop = forLoop(cond, test, body, [bin(21, "i32.add", i, step)]);
    if (loop.kind !== "for.loop") throw Error("expected for loop");
    const param = { kind: "loop.param", name: "i", result: i, resultType: I32_TYPE } as const;
    const f = fn([...before, { ...loop, params: [param], inits: [initial], nexts: [asValueId(21)] }]);
    const params = [text, other].map((value) => ({ name: "s" + value, value, type: { kind: "string" } as const }));
    return verified(readFlatStrings(verified({ ...f, params })));
  }

  it("guards flattening once and reuses the loop test only for the same index and text", () => {
    const input = scan();
    const host = verified(hoistInvariants(input)).blocks[0]!.instrs.find((i) => i.kind === "for.loop")!;
    expect(host.body.some((i) => i.kind === "binary" && i.op === "i32.lt_u")).toBe(true);
    expect(
      host.body.some((i) => i.kind === "if" && i.else.some((x) => calledIntrinsic(x) === "js.object.string-flatten")),
    ).toBe(true);
    for (const source of [input, scan(-1), scan(0, 2), scan(0, 1, false)]) {
      const instrs = verified(hoistInvariants(source, true)).blocks[0]!.instrs;
      const loop = instrs.find((i) => i.kind === "for.loop")!;
      expect(
        instrs.some((i) => i.kind === "if" && i.then.some((x) => calledIntrinsic(x) === "js.object.string-flatten")),
      ).toBe(true);
      expect(loop.body.some((i) => i.kind === "binary" && i.op === "i32.lt_u")).toBe(source !== input);
      expect(called(loop.body)).not.toContain("string-flatten");
      expect(called(loop.body)).toContain("flat-string-unit");
    }
  });

  it("keeps a read behind an operation that can run user code", () => {
    const input = scan(0, 1, true, true);
    const loop = verified(hoistInvariants(input, true)).blocks[0]!.instrs.find((i) => i.kind === "for.loop")!;
    expect(loop.body.some((i) => i.kind === "intrinsic" && i.id === "js.value.as_string")).toBe(true);
    expect(called(loop.body)).toContain("string-flatten");
  });
});

describe("#9133 the carrier of a string", () => {
  /** What `js.value.as_string` of the carrier that `box` makes of a parameter of type `type` becomes. */
  function asString(
    type: Parameters<IrFunctionBuilder["addParam"]>[1],
    box: (b: IrFunctionBuilder, value: IrValueId) => IrValueId,
  ) {
    const b = new IrFunctionBuilder(ids.next("carrier"), [{ kind: "string" }]);
    const value = b.addParam("value", type);
    b.openBlock();
    const text = b.emitIntrinsic("js.value.as_string", [box(b, value)]);
    b.terminate({ kind: "return", values: [text] });
    const { instrs, terminator } = verified(deadCode(verified(forwardBoxedNumbers(b.finish())))).blocks[0]!;
    return {
      left: instrs.map(({ kind }) => kind),
      isParameter: terminator.kind === "return" && terminator.values[0] === value,
    };
  }

  it("is the string", () => {
    const answer = asString({ kind: "string" }, (b, value) => b.emitCoerceToExternref(b.emitCoerceToExternref(value)));
    expect(answer).toEqual({ left: [], isParameter: true });
  });

  it("is looked at where it may hold something else", () => {
    const unknown = asString(irVal({ kind: "externref" }), (b, value) => b.emitCoerceToExternref(value));
    expect(unknown).toEqual({ left: ["coerce.to_externref", "intrinsic"], isParameter: false });
    const number = asString(F64, (b, value) => b.emitIntrinsic("js.number.box", [value]));
    expect(number).toEqual({ left: ["intrinsic", "intrinsic"], isParameter: false });
  });
});

describe("#9133 a loop whose calls allocate only what their argument keeps", () => {
  /** Each pass asks a box for the box it keeps, which it makes when it is asked first. */
  const program =
    (isKept: boolean) =>
    (tx: PhysicalModuleReservations): void => {
      const [counter, box] = [1, 2];
      const type = tx.reserveType("box", {
        kind: "struct",
        name: "box",
        superTypeIdx: -1,
        fields: [{ name: "kept", type: { kind: "anyref" }, mutable: true }],
      }).typeIndex;
      const keptBy = tx.reserveFunction("keptBy", "keptBy", { params: [nullable(type)], results: [] });
      const entry = tx.reserveFunction("run", "run", { params: [I32], results: [I32] });
      tx.freezeReservations();
      const newBox: NeutralInstr[] = [{ op: "object.null" }, { op: "record.new", type }];
      const kept: NeutralInstr[] = [
        { op: "local.get", index: 0 },
        { op: "record.get", type, field: 0 },
        { op: "object.is_null" },
      ];
      const make: NeutralInstr[] = [{ op: "local.get", index: 0 }, ...newBox, { op: "record.set", type, field: 0 }];
      tx.fillFunction(keptBy, { locals: [], body: [...kept, { op: "if", blockType: EMPTY, then: make }] });
      const pass: NeutralInstr[] = [
        { op: "local.get", index: box },
        { op: "call", funcIdx: keptBy.handle, ...(isKept && { keptByArgument: true }) },
        { op: "local.get", index: counter },
        constant(1),
        { op: "i32.add" },
        { op: "local.tee", index: counter },
        INPUT,
        { op: "i32.lt_u" },
        { op: "br_if", depth: 0 },
      ];
      tx.fillFunction(entry, {
        locals: [
          { name: "counter", type: I32 },
          { name: "box", type: nullable(type) },
        ],
        body: [
          ...newBox,
          { op: "local.set", index: box },
          { op: "loop", ofProgram: true, blockType: EMPTY, body: pass },
          { op: "local.get", index: counter },
        ],
      });
      tx.defineExport("export run", "run", entry);
    };

  it("does not look at its memory", () => {
    const looks = (isKept: boolean): boolean => {
      const { body } = lower("linear", program(isKept)).functions.find(({ name }) => name === "run")!;
      return JSON.stringify(body.find(({ op }) => op === "loop")).includes("global.get");
    };
    expect([looks(true), looks(false)]).toEqual([false, true]);
    for (const isKept of [true, false]) expect(run("linear", program(isKept)).run!(100_000)).toBe(100_000);
  });
});
