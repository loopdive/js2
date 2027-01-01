// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8394: four iterations of an outer number loop run in one pass of its inner loop when no iteration sees what another
 * one stores. Each program runs against the same source in the JS engine. A jammed nest leaves two loops more in the
 * function: the one over full groups and its inner loop. The hand-built nests hold what no program lowers to today.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { affineForms } from "../src/ir/analysis/affine-index.js";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { jammableNest } from "../src/ir/analysis/loop-dependence.js";
import { slotSsaOf } from "../src/ir/analysis/slot-ssa.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal } from "../src/ir/nodes.js";
import type { IrInstrForLoop, IrType, IrValueId } from "../src/ir/nodes.js";
import { unrollAndJam } from "../src/ir/passes/unroll-and-jam.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { readBinaryAllFeatures } from "./helpers/binaryen-read.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { expectSameAsRead } from "./helpers/packed-columns.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watFunction } from "./helpers/wat-functions.js";

async function build(body: string, prefer?: "compact") {
  await yieldToRpc();
  const source = `export function run() { ${body} }`;
  const result = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), {
    target: "standalone",
    prefer,
  });
  if (!result.ok) throw new Error(result.error);
  const exports = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {}).exports as Record<
    string,
    () => number
  >;
  exports.__module_init?.();
  return { value: exports.run!(), jammed: jammedNests(result.binary, body.split("for (").length - 1) };
}

/** `undefined` when an array is one of the realm: a nest that calls to store says nothing about the proof. */
function jammedNests(binary: Uint8Array, loops: number): number | undefined {
  if (Buffer.from(binary).includes("Array.prototype.push")) return undefined;
  const module = readBinaryAllFeatures(binary);
  const emitted = watFunction(module.emitText(), "run").split("(loop ").length - 1;
  module.dispose();
  return (emitted - loops) / 2;
}

// `b` holds values whose sum depends on the order of the additions. The hash sees every element of `c` and `d`.
const FILL =
  "const a = []; const b = []; const c = []; const d = []; for (let i = 0; i < 130; i++) { a.push(i * 0.37 - 3); b.push((i % 5) * 1e15 + 0.1); c.push(i); d.push(1 - i); }";
const HASH =
  "let h = 0; for (let i = 0; i < 130; i++) h = (h * 31 + c[i] % 1000003 + d[i] % 1000003) % 1000003; return h";
const program = (nest: string): string => `${FILL} ${nest} ${HASH};`;
/** The nest over `i`, with `s` as the sum of its inner loop over `k`. */
const sum = (inner: string, after = "c[i] = s;", head = "let i = 0; i < 21; i++"): string =>
  `for (${head}) { let s = 0; for (let k = 0; k < 9; k++) { ${inner} } ${after} }`;

const product = (n: number): string =>
  `const N = ${n}; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { let s = 0; for (let k = 0; k < N; k++) s += a[i * N + k] * b[k * N + j]; c[i * N + j] = s; }`;

const JAMMED: Record<string, string> = {
  "a matrix product that adds into the result":
    "for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) for (let k = 0; k < 9; k++) c[i * 9 + j] += a[i * 9 + k] * b[k * 9 + j];",
  "a matrix times a vector": sum("s += a[i * 5 + k] * b[k];"),
  "a filter over neighbours": sum("s += a[i + k] * b[k];"),
  "two sums and two results": sum("s += a[i + k]; t = t * 0.5 - b[i + k];", "c[i] = s; d[i] = t;").replace(
    "let s = 0;",
    "let s = 0; let t = 1;",
  ),
  "a count behind a test": sum("if (a[k] < a[i]) s++;"),
  // Without the `+` the store is refused: #11011.
  "a maximum": sum("const v = +a[(i * k) % 20]; if (v > s) s = v;"),
  "steps of three": sum("s += a[i + k];", "c[i] = s; c[i + 1] = s * 2;", "let i = 0; i <= 20; i += 3"),
  "a sum that varies only through a later assignment": sum("s = s * 0.5 + t; t = a[i + k] * 2;").replace(
    "let s = 0;",
    "let s = 0; let t = 0;",
  ),
  "a store in the inner loop that no other iteration reaches": sum(
    "s += a[i * 5 + k]; c[i * 10 + k] = s;",
    "",
    "let i = 0; i < 11; i++",
  ),
  "a load the outer loop never reaches": sum("s += a[k] * c[i + 30];"),
  "a store in front of the inner loop": sum("s += a[i + k] * d[i];").replace("let s = 0;", "let s = 0; d[i] = i * 3;"),
  "locals read after the loop": `let s = 0; let last = 0; for (let i = 0; i < 21; i++) { s = i; for (let k = 0; k < 9; k++) s += a[i + k]; last = s * 2; } c[0] = s * 1; c[1] = last * 1;`,
  "a local that only some iterations write and nothing reads": `let found = 0; ${sum("s += a[i + k];", "c[i] = s; if (a[i] > 1) found = i;")}`,
  "a local the inner loop leaves": `let found = 0; ${sum("s += a[i + k]; found = i * k;")} c[0] = found * 1;`,
  "a counter read after the loop": `let s = 0; let n = 0; for (n = 0; n < 21; n++) { s = n; for (let k = 0; k < 9; k++) s += a[k] * n; } c[0] = s * 1; c[1] = n * 1;`,
  "one length as the bound of both loops":
    "for (let i = 0; i < d.length; i++) { let s = 0; for (let k = 0; k < d.length && k < 9; k++) { s += b[k] * d[i]; } d[i] = s; }",
  "a length as the bound": sum("s += b[k] * d[i];", "d[i] = s;", "let i = 0; i < d.length; i++"),
  "a test all iterations share around a store that differs": `let flag = 0; if (a.length > 5) flag = 1; ${sum("s += a[i + k]; if (flag > 0) s = s * 0.5;")}`,
  "a store behind a test all iterations share that adds to the element": `let flag = 0; if (a.length > 5) flag = 1; ${sum("s += a[i + k];", "c[i] = s; if (flag > 0) d[3] = d[3] * 0.5 + 1;")}`,
  "two elements all iterations share that store into each other": `let flag = 0; if (a.length > 5) flag = 1; ${sum("s += a[i + k];", "c[i] = s; if (flag > 0) { d[3] = d[4] + 1; d[4] = d[3] * 2; }")}`,
  "an index computed in many steps": `let p = 1; ${"p = (p + p) | 0; ".repeat(40)} ${sum("s += a[(i + k + p) | 0];")}`,
  "a local all iterations share, stored twice": `let f = 3; ${sum("f = k; s += f * i; f = 2; s += f * a[i];")} c[0] = f * 1;`,
};

const LEFT_ALONE: Record<string, string> = {
  "a store the next iteration reads": sum("s += a[k] * c[i - 1];", "c[i] = s;", "let i = 1; i < 21; i++"),
  "a load of what a later iteration stores": sum("s += a[k] * c[i + 3];"),
  "a store that scatters": "for (let i = 0; i < 21; i++) for (let k = 0; k < 9; k++) c[i + k] += a[i] * b[k];",
  "a store both counters move": sum("s += a[i + k]; c[i + k] = s;", ""),
  "a store two steps of the inner loop apart": sum("s += a[i + k]; c[i + k * 2] = s;", ""),
  "two stores that meet": sum("s += a[i + k];", "c[i] = s; c[i + 2] = s * 2;"),
  "one element for all": sum("s += a[i + k] + c[3];"),
  "one element all of them add to": sum("c[3] += a[i + k];", ""),
  "one element all of them add to, which the condition reads as well": sum(
    "s += a[k] * i;",
    "c[3] = c[3] * 0.5 + s;",
    "let i = 0; c[3] * 0.5, i < 21; i++",
  ),
  "another name of the stored array": `const e = c; ${sum("s += a[k] * e[i - 1];", "c[i] = s;", "let i = 1; i < 21; i++")}`,
  "a triangle": sum("s += a[k] * b[i];").replace("k < 9", "k < i"),
  "a sum over both loops":
    "let s = 0; for (let i = 0; i < 12; i++) for (let k = 0; k < 9; k++) s = s * 0.5 + a[i * 9 + k]; c[0] = s;",
  "a sum that starts afresh only sometimes": `let s = 0; for (let i = 0; i < 21; i++) { if (a[i] > 1) s = 0; for (let k = 0; k < 9; k++) s = s * 0.5 + a[i + k]; c[i] = s; }`,
  "a local that only some iterations write": `let found = 5; ${sum("s += a[i + k];", "c[i] = s; if (i < 18) found = i;")} c[0] = found * 1;`,
  "a local that only some iterations write, stored again behind a test": `let found = 5; ${sum("s += a[i + k];", "c[i] = s; if (i < 18) found = i;")} if (a[0] > 5) found = 1; c[0] = found * 1;`,
  "a local that only some iterations write, read by the next round of a loop around the nest": `let g = 7; let r = 0; for (let n = 0; n < 3; n++) { r = r * 10 + g; ${sum("s += a[i + k];", "c[i] = s; if (i < 18) g = i;")} } c[0] = r * 1;`,
  "a local that only some iterations write, read and stored in a later loop": `let g = 7; let r = 0; ${sum("s += a[i + k];", "c[i] = s; if (i < 18) g = i;")} for (let n = 0; n < 5; n++) { r = r * 10 + g; g = 1; } c[0] = r * 1;`,
  "a local that only some steps of the inner loop write": `let found = 5; ${sum("s += a[i + k]; if (s < 9) found = k;")} c[0] = found * 1;`,
  "a condition that stores what the body reads": `let s = 0; let f = 0; let n = 0; for (n = 0; (f = n * 2, n) < 21; n++) { s = f; for (let k = 0; k < 9; k++) s += a[n + k]; } c[0] = s * 1; c[1] = f * 1;`,
  "steps so wide that a group passes the greatest int32": sum(
    "s += b[k] * d[i];",
    "d[i] = s;",
    "let i = 0; i < d.length; i += 536870912",
  ),
  "a counter close to the greatest int32": sum(
    "s += a[k] * i;",
    "c[i - 2147483638] = s;",
    "let i = 2147483638; i < 2147483647; i++",
  ),
  "a counter that may start close to the greatest int32": `let n = 0; if (a.length > 5) n = 2147483646; let s = 0; for (; n < 21; n++) { s = n; for (let k = 0; k < 9; k++) s += a[k] * n; } c[0] = s * 1; c[1] = n * 1;`,
  "a counter that starts past every length": `let s = 0; for (let n = 2147483646; n < a.length; n++) { s = n; for (let k = 0; k < 9; k++) s += a[k] * n; } c[0] = s * 1;`,
  "an inner loop whose condition is computed in front of the nest": `const go = a.length < 0; ${sum("s += a[i + k];").replace("k < 9", "go")}`,
  "an inner loop whose condition each iteration computes in front of it": sum("s += a[i];").replace(
    "for (let k = 0; k < 9;",
    "const go = a[i] > 1e9; for (let k = 0; go;",
  ),
  "a local that only some iterations write, read behind a switch": `let g = 7; let r = 0; for (let n = 0; n < 3; n++) { ${sum("s += a[i + k];", "c[i] = s; if (i < 6) g = s;")} switch (n) { case 0: r = r + g; g = 1; break; default: r = r + g * 2; g = 3; } } c[0] = r * 1;`,
  "a break": sum("if (a[k] > -1) break; s += a[i + k];"),
  "a continue of the outer loop": sum("s += a[i + k];").replace("let s = 0;", "if (a[i] < 0) continue; let s = 0;"),
  "an array that grows": sum("s += a[i + k];", "c[i] = s; d.push(s);"),
  "an inner loop that waits for nothing":
    "for (let i = 0; i < 9; i++) for (let k = 0; k < 9; k++) c[i * 10 + k] = a[i * 9 + k] * 2;",
  "more sums than there are registers for four copies": `for (let i = 0; i < 21; i++) { let p = 0; let q = 1; let r = 2; let s = 3; for (let k = 0; k < 9; k++) { p += a[i + k]; q += b[i + k]; r -= a[i + k]; s -= b[i + k]; } c[i] = p + q; d[i] = r + s; }`,
  "a nest whose copies would be much code": sum("s = s * 0.5 + a[i + k] * b[k]; ".repeat(24)),
  "fewer than four iterations": sum("s += a[i + k];", "c[i] = s;", "let i = 0; i < 3; i++"),
};

describe("#8394 unroll-and-jam", () => {
  it.each(Array.from({ length: 11 }, (_, n) => n + 1))("multiplies matrices of size %i as JS does", async (n) => {
    const { value, jammed } = await build(program(product(n)));
    expect(value).toBe(new Function(program(product(n)))());
    // (#11009) Inner loops with fewer turns are written out, so the count of loops says nothing about them.
    if (n > 4) expect(jammed).toBe(1);
  });

  it("runs a loop without iterations", async () => {
    expect((await build(program(product(0)))).value).toBe(new Function(program(product(0)))());
  });

  it.each(Object.entries(JAMMED))("jams %s", async (_, nest) => {
    const { value, jammed } = await build(program(nest));
    expect(value).toBe(new Function(program(nest))());
    expect(jammed).toBe(1);
  });

  // An allocation has loops of its own. A compact build jams nothing and has the same loops otherwise.
  it("jams a nest over typed arrays whose length only the run knows", async () => {
    const nest = program(
      `const n = a[5] < 9 ? 11 : 13; const e = new Float64Array(n); const f = new Float64Array(40); for (let i = 0; i < 40; i++) f[i] = a[i]; ${sum("s += f[k] * i;", "e[i] = s;", "let i = 0; i < e.length; i++")} c[0] = e[10];`,
    );
    const [fast, compact] = [await build(nest), await build(nest, "compact")];
    expect(fast.value).toBe(new Function(nest)());
    expect(fast.jammed! - compact.jammed!).toBe(1);
  });

  it.each(Object.entries(LEFT_ALONE))("leaves %s alone", async (_, nest) => {
    const { value, jammed } = await build(program(nest));
    expect(value).toBe(new Function(program(nest))());
    expect(jammed).toBe(0);
  });
});

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const NUMBERS: IrType = { kind: "vec", elementType: F64, nullable: false };
const identities = createTestIrFunctionIdentityFactory("issue-8394");

/** What a hand-built nest puts where; `i` and `k` are the slots of the counters, `tested` what the outer condition read
 * from `i`, `other` an array nothing else uses. */
interface Parts {
  readonly from?: "own array" | "any array";
  /** The inner loop ends at the length of an array instead of at 4. */
  readonly innerEnd?: "length";
  /** What the outer update puts into `i`, instead of `i + 1`. */
  readonly next?: (b: IrFunctionBuilder, i: number, k: number) => IrValueId;
  readonly inInner?: (b: IrFunctionBuilder, i: number, k: number, other: IrValueId) => void;
  readonly update?: (b: IrFunctionBuilder, to: IrValueId, i: number) => void;
  readonly after?: (
    b: IrFunctionBuilder,
    to: IrValueId,
    i: number,
    tested: IrValueId,
    other: IrValueId,
    k: number,
  ) => void;
  /** What follows the nest; `s` is the slot of its sum. */
  readonly behind?: (b: IrFunctionBuilder, s: number) => void;
}

/** `for (i = 0; i < 8; i++) { s = 0; for (k = 0; k < 4; k++) s = s + from[i + 1]; to[i] = s; <after> }` */
function handBuilt({ from = "own array", innerEnd, next, inInner, update, after, behind }: Parts) {
  const b = new IrFunctionBuilder(identities.next("nest"), [F64], true);
  const any = b.addParam("any", NUMBERS);
  b.openBlock();
  const i = b.declareSlot("i", { kind: "i32" });
  const k = b.declareSlot("k", { kind: "i32" });
  const s = b.declareSlot("s", { kind: "f64" });
  const i32 = (value: number) => b.emitConst({ kind: "i32", value }, I32);
  const loaded = from === "own array" ? b.emitVecNewFixed([], F64, NUMBERS, 8) : any;
  const to = b.emitVecNewFixed([], F64, NUMBERS, 8);
  const other = b.emitVecNewFixed([], F64, NUMBERS, 8);
  const plusOne = (slot: number) => b.emitBinary("i32.add", b.emitSlotRead(slot), i32(1), I32);
  const isBelow = (tested: IrValueId, end: number | "length"): IrValueId =>
    end === "length"
      ? b.emitBinary("f64.lt", b.emitUnary("f64.convert_i32_s", tested, F64), b.emitVecLen(loaded), I32)
      : b.emitBinary("i32.lt_s", tested, i32(end), I32);
  const loop = (
    slot: number,
    end: number | "length",
    body: (tested: IrValueId) => void,
    step = () => b.emitSlotWrite(slot, plusOne(slot)),
  ): void => {
    b.emitSlotWrite(slot, i32(0));
    let tested!: IrValueId;
    let condValue!: IrValueId;
    const cond = b.collectBodyInstrs(() => {
      tested = b.emitSlotRead(slot);
      condValue = isBelow(tested, end);
    });
    const instrs = b.collectBodyInstrs(() => body(tested));
    b.emitForLoop({ cond, condValue, body: instrs, update: b.collectBodyInstrs(step) });
  };
  const outer = (tested: IrValueId): void => {
    b.emitSlotWrite(s, b.emitConst({ kind: "f64", value: 0 }, F64));
    loop(k, innerEnd ?? 4, () => {
      b.emitSlotWrite(s, b.emitBinary("f64.add", b.emitSlotRead(s), b.emitVecGet(loaded, plusOne(i), F64), F64));
      inInner?.(b, i, k, other);
    });
    b.emitVecSet(to, b.emitSlotRead(i), b.emitSlotRead(s));
    after?.(b, to, i, tested, other, k);
  };
  loop(i, 8, outer, () => {
    update?.(b, to, i);
    b.emitSlotWrite(i, next ? next(b, i, k) : plusOne(i));
  });
  behind?.(b, s);
  b.terminate({ kind: "return", values: [b.emitConst({ kind: "f64", value: 0 }, F64)] });
  const fn = b.finish();
  const nest = fn.blocks[0]!.instrs.find((instr): instr is IrInstrForLoop => instr.kind === "for.loop")!;
  return { fn, nest, facts: { defs: definitionsOf(fn), ssa: slotSsaOf(fn)! } };
}

const isJammable = (parts: Parts): boolean => {
  const { nest, facts } = handBuilt(parts);
  return jammableNest(nest, 4, facts) !== undefined;
};

describe("#8394 the nest of hand-built IR", () => {
  const zero = (b: IrFunctionBuilder) => b.emitConst({ kind: "f64", value: 0 }, F64);

  it("is jammable as it is, and not when it loads from an array that may be the stored one", () => {
    expect(isJammable({})).toBe(true);
    expect(isJammable({ from: "any array" })).toBe(false);
  });

  it("puts the loop over groups in front of the old one, in the columns of the function", () => {
    const { fn, nest } = handBuilt({});
    const jammed = unrollAndJam(fn);
    expect(verifyIrFunction(jammed)).toEqual([]);
    expectSameAsRead(jammed);
    const loops = jammed.blocks[0]!.instrs.filter(({ kind }) => kind === "for.loop");
    expect(loops).toHaveLength(2);
    expect(loops[1]).toBe(nest);
    // Three of the four copies have a sum of their own.
    expect(jammed.slots).toHaveLength(fn.slots!.length + 3);
    const alone = handBuilt({ from: "any array" }).fn;
    expect(unrollAndJam(alone)).toBe(alone);
  });

  it("is not jammable when the update stores an element: it runs once for a whole group", () => {
    expect(isJammable({ update: (b, to, i) => b.emitVecSet(to, b.emitSlotRead(i), zero(b)) })).toBe(false);
  });

  it("is not jammable when the body uses a value of the outer condition, which only the last copy computes", () => {
    const store = (b: IrFunctionBuilder, to: IrValueId, tested: IrValueId) =>
      b.emitVecSet(to, b.emitBinary("i32.add", tested, b.emitConst({ kind: "i32", value: 20 }, I32), I32), zero(b));
    expect(isJammable({ after: (b, to, _, tested) => store(b, to, tested) })).toBe(false);
    const inArm = (b: IrFunctionBuilder, i: number, other: IrValueId, tested: IrValueId) =>
      b.emitIfStmt({ cond: b.emitSlotRead(i), then: b.collectBodyInstrs(() => store(b, other, tested)), else: [] });
    expect(isJammable({ after: (b, _, i, tested, other) => inArm(b, i, other, tested) })).toBe(false);
  });

  it("is not jammable when the update stores an element behind a test", () => {
    const update = (b: IrFunctionBuilder, to: IrValueId, i: number) => {
      const stored = () => {
        b.emitVecSet(to, b.emitSlotRead(i), zero(b));
        return zero(b);
      };
      b.emitIfElseValue(b.emitSlotRead(i), stored, () => zero(b), F64);
    };
    expect(isJammable({ update })).toBe(false);
  });

  const plus = (b: IrFunctionBuilder, slot: number, value: number) =>
    b.emitBinary("i32.add", b.emitSlotRead(slot), b.emitConst({ kind: "i32", value }, I32), I32);

  it("is not jammable when the outer counter is not one", () => {
    expect(isJammable({ next: (b, i) => plus(b, i, 2) })).toBe(true);
    expect(isJammable({ next: (b, i) => plus(b, i, 0) })).toBe(false);
    expect(isJammable({ next: (b, i) => plus(b, i, -1) })).toBe(false);
    expect(isJammable({ next: (b, _, k) => plus(b, k, 1) })).toBe(false);
    expect(isJammable({ update: (b, _, i) => b.emitSlotWrite(i, plus(b, i, 1)) })).toBe(false);
  });

  /** `other[i * perOuter + k * perInner]` */
  const at = (b: IrFunctionBuilder, i: number, k: number, perOuter: number, perInner: number): IrValueId => {
    const scaled = (slot: number, value: number) =>
      b.emitBinary("i32.mul", b.emitSlotRead(slot), b.emitConst({ kind: "i32", value }, I32), I32);
    return b.emitBinary("i32.add", scaled(i, perOuter), scaled(k, perInner), I32);
  };
  const stores =
    (perOuter: number, perInner: number): Parts["inInner"] =>
    (b, i, k, other) =>
      b.emitVecSet(other, at(b, i, k, perOuter, perInner), zero(b));

  it("counts the value the inner counter has after its loop", () => {
    // `other[i * 4 + 4]` behind the inner loop is `other[(i + 1) * 4 + 0]` in the next iteration.
    const inInner = stores(4, 1);
    const after: Parts["after"] = (b, to, i, _, other, k) =>
      b.emitVecSet(to, b.emitSlotRead(i), b.emitVecGet(other, at(b, i, k, 4, 1), F64));
    expect(isJammable({ inInner, after })).toBe(false);
    expect(isJammable({ inInner: stores(5, 1) })).toBe(true);
  });

  it("lets an inner counter without a known end reach every index", () => {
    expect(isJammable({ inInner: stores(1000, 1) })).toBe(true);
    expect(isJammable({ inInner: stores(1000, 1), innerEnd: "length" })).toBe(false);
  });

  it("compares indexes modulo 2^32", () => {
    // `i * 2^30 + k * 3 * 2^29`: two steps of `k` pass 2^32 and land where one step of `i` back does.
    expect(isJammable({ inInner: stores(2 ** 30, 3 * 2 ** 29) })).toBe(false);
  });

  it("does not compare indexes through a slot whose value the nest decides", () => {
    // `at = 1; if (i) at = <moved>; other[i + at] = other[i + at];`: with 0 or 1 in `at`, two iterations may meet.
    const update =
      (branch: boolean) => (b: IrFunctionBuilder, _: IrValueId, i: number, __: IrValueId, other: IrValueId) => {
        const at = b.declareSlot("at", { kind: "i32" });
        const i32 = (value: number) => b.emitConst({ kind: "i32", value }, I32);
        b.emitSlotWrite(at, i32(1));
        const moved = b.collectBodyInstrs(() => b.emitSlotWrite(at, i32(0)));
        if (branch) b.emitIfStmt({ cond: b.emitSlotRead(i), then: moved, else: [] });
        const index = () => b.emitBinary("i32.add", b.emitSlotRead(i), b.emitSlotRead(at), I32);
        b.emitVecSet(other, index(), b.emitVecGet(other, index(), F64));
      };
    expect(isJammable({ after: update(false) })).toBe(true);
    expect(isJammable({ after: update(true) })).toBe(false);
  });

  it("looks at a function of any length", () => {
    const behind = (b: IrFunctionBuilder, s: number) => {
      const cond = b.emitConst({ kind: "i32", value: 1 }, I32);
      for (let n = 0; n < 20_000; n++) {
        b.emitIfStmt({ cond, then: b.collectBodyInstrs(() => b.emitSlotWrite(s, zero(b))), else: [] });
      }
      b.emitSlotRead(s);
    };
    expect(isJammable({ behind })).toBe(true);
  });

  it("gives up on an index computed in very many steps", () => {
    let index!: IrValueId;
    const { facts } = handBuilt({
      after: (b, _, i) => {
        index = b.emitSlotRead(i);
        for (let n = 0; n < 20_000; n++) index = b.emitBinary("i32.add", index, index, I32);
      },
    });
    expect(affineForms(facts, () => undefined)(index)).toBeUndefined();
  });

  it("computes an index modulo 2^32, as i32 arithmetic does", () => {
    let index!: IrValueId;
    const { facts } = handBuilt({
      after: (b, _, i) => {
        const factor = b.emitConst({ kind: "i32", value: 65536 }, I32);
        const wrapped = b.emitBinary("i32.mul", b.emitBinary("i32.mul", b.emitSlotRead(i), factor, I32), factor, I32);
        const three = b.emitConst({ kind: "i32", value: 3 }, I32);
        const scaled = b.emitBinary("i32.mul", three, b.emitSlotRead(i), I32);
        index = b.emitBinary("i32.sub", b.emitBinary("i32.add", wrapped, scaled, I32), three, I32);
      },
    });
    const form = affineForms(facts, (value) => facts.ssa.reaching.get(value))(index)!;
    expect([form.constant, ...form.terms.values()]).toEqual([-3, 3]);
  });
});
