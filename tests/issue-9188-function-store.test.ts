// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9188) Functions from a store: the program is the same as without one, and a wrong answer is found out. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { openFunctionStore } from "../src/cli-function-store.js";
import { compile } from "../src/index.js";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import type { IrType } from "../src/ir/core/types.js";
import { type FunctionStore, useFunctionStore } from "../src/ir/function-objects/function-stage.js";
import { FunctionSymbols, relocatableBytes, relocated } from "../src/ir/function-objects/relocatable-function.js";
import { batchStringConcat } from "../src/ir/passes/batch-string-concat.js";
import { constantFold } from "../src/ir/passes/constant-fold.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { functionPasses } from "../src/ir/prepared-program/function-passes.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const checksItself = preparedValidationEnabled();

afterEach(() => {
  useFunctionStore(undefined);
  setPreparedValidation(checksItself);
});

function memoryStore() {
  const kept = new Map<string, Uint8Array>();
  const nameOf = (question: Uint8Array) => Buffer.from(question).toString("base64");
  const asked = { hits: 0, misses: 0 };
  const store: FunctionStore = {
    read(question) {
      const answer = kept.get(nameOf(question));
      asked[answer === undefined ? "misses" : "hits"]++;
      return answer;
    },
    write: (question, answer) => void kept.set(nameOf(question), answer),
  };
  return { store, kept, asked };
}

/** A function is asked for once before inlining, once for unrolling, once after it and once at the end. */
const MOST_STAGES = 4;

const HELPERS = `
// #9749 Both a retained entry guard and a folded guard must replay without minting new allocation sites.
export function prefix(n, k) { let r = 0; for (let i = 0; i < n; i++) r += ("x" + k + i).length; return r; }
export function once(k) { while (true) { return ("x" + k).length; } }
class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
function points(n) { const list = []; for (let i = 0; i < n; i++) list[i] = new Point(i, 0 / 0); return list; }
function text(n) { let s = "$i0"; for (let i = 0; i < n; i++) s = "a" + "b" + s; return s.length; }
`;
const FIRST = `${HELPERS} export function run() { return text(3) + points(2)[1].sum() + -0; }`;
const SECOND = `const before = { p: "first" }; export function other(a) { return a.length + before.p.length; }
${HELPERS} export function run() { return points(4).length + text(2) + Math.floor(2.5); }`;

async function build(source: string, target?: "linear"): Promise<Uint8Array> {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const result = await compile(source, { ir: true, fileName: "input.js", skipSemanticDiagnostics: true, target });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.binary;
}

describe("#9188 the bytes of a function", () => {
  const roundTrip = (value: object) => {
    const symbols = new FunctionSymbols();
    const bytes = relocatableBytes(value, value as IrFunction, symbols);
    return { bytes, back: bytes && relocated(bytes, symbols) };
  };

  it("says every value, and the function read from it cannot change", () => {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setBigUint64(0, 0xfff8000000000001n);
    const nan = bits.getFloat64(0);
    const value = { a: [-0, 1.5, Infinity, nan, 7n, undefined, null, true], b: "$i0", c: "$", d: { alloc: 12 } };
    const { back } = roundTrip(value);
    expect(back).toStrictEqual(value);
    bits.setFloat64(0, (back as typeof value).a[3] as number);
    expect(bits.getBigUint64(0)).toBe(0xfff8000000000001n);
    expect(Object.isFrozen(back) && Object.isFrozen((back as typeof value).a)).toBe(true);
  });

  it("is the same whatever the identities and sites of the program are", () => {
    const fn = (id: string, site: number) => ({ unitId: `ir-unit:v1:${id}`, body: [{ alloc: site }, { alloc: site }] });
    expect(roundTrip(fn("a", 3)).bytes).toStrictEqual(roundTrip(fn("b", 900)).bytes);
    expect(roundTrip(fn("b", 900)).back).toStrictEqual(fn("b", 900));
  });

  it("is the same wherever its instructions stand in the source (#9476)", () => {
    const at = (line: number) => ({ site: { file: "$m.js", line, column: 4 } });
    const fn = (line: number) => ({ body: [at(line), at(line), at(line + 1)] });
    expect(roundTrip(fn(3)).bytes).toStrictEqual(roundTrip(fn(70)).bytes);
    expect(roundTrip(fn(70)).back).toStrictEqual(fn(70));
    expect(roundTrip({ body: [at(3), at(3), at(3)] }).bytes).not.toStrictEqual(roundTrip(fn(3)).bytes);
  });

  it("restores shared source places once and freezes nested locations", () => {
    const site = { file: "a.js", start: { line: 7, column: 2 } };
    const body = [{ site }, { site: { ...site } }];
    const back = roundTrip(body).back as typeof body;
    expect(back).toStrictEqual(body);
    expect(back[1]!.site).toBe(back[0]!.site);
    expect(Object.isFrozen(back[0]!.site.start)).toBe(true);
  });

  it("is the same after an edit that moves it in its file or adds a function before it (#9376)", () => {
    const fn = (closure: number, place: number) => ({
      unitId: `ir-unit:v1:${closure}`,
      name: `init__closure_${closure}`,
      ordinal: closure,
      body: [
        {
          kind: "call",
          target: {
            kind: "func",
            name: `init__closure_${closure + 1}`,
            binding: { kind: "unit", unitId: `ir-unit:v1:${closure + 1}` },
          },
          prototypeMethod: `m.js:${place}`,
        },
      ],
    });
    expect(roundTrip(fn(3, 70)).bytes).toStrictEqual(roundTrip(fn(4, 95)).bytes);
    expect(roundTrip(fn(4, 95)).back).toStrictEqual(fn(4, 95));
  });

  it("keeps the names and ordinals that mean something (#9376)", () => {
    const bytes = (part: object) => roundTrip({ name: "f", ordinal: 0, body: [part] }).bytes;
    const runtime = (name: string) => ({ kind: "func", name, binding: { kind: "intrinsic", symbol: "js.get" } });
    expect(bytes(runtime("a"))).not.toStrictEqual(bytes(runtime("b")));
    expect(bytes({ kind: "object.get", name: "x" })).not.toStrictEqual(bytes({ kind: "object.get", name: "y" }));
    expect(bytes({ name: "field", ordinal: 1 })).not.toStrictEqual(bytes({ name: "field", ordinal: 2 }));
  });

  it("is the same whether equal types are one object or several, and has them once", () => {
    const type = () => ({ kind: "ref", fields: [{ name: "x", type: "f64" }] });
    const shared = type();
    const body = (a: object, b: object) => ({ body: [{ resultType: a }, { resultType: b }, { resultType: null }] });
    const { bytes, back } = roundTrip(body(shared, shared));
    expect(bytes).toStrictEqual(roundTrip(body(type(), type())).bytes);
    expect(back).toStrictEqual(body(type(), type()));
    const [first, second] = (back as { body: { resultType: object }[] }).body;
    expect(first!.resultType).toBe(second!.resultType);
  });

  it("has room for long arrays, long texts and every character", () => {
    const value = {
      a: Array.from({ length: 200_000 }, (_, i) => i / 2),
      b: "\ud800\u0000ä€".repeat(50_001),
      c: 2 ** 28,
    };
    expect(roundTrip(value).back).toStrictEqual(value);
  });

  it("is the same whatever an error of the compiler says, and no other string is (#9555)", () => {
    const constant = (value: string, message?: true) =>
      roundTrip({ body: [{ kind: "string.const", value, ...(message && { message }) }] });
    expect(constant("line 3", true).bytes).toStrictEqual(constant("line 4", true).bytes);
    expect(constant("line 4", true).back).toMatchObject({ body: [{ value: "line 4" }] });
    expect(constant("line 3").bytes).not.toStrictEqual(constant("line 4").bytes);
  });

  it("is refused for what it cannot say", () => {
    expect(roundTrip(JSON.parse('{ "__proto__": 1 }')).bytes).toBeUndefined();
    expect(roundTrip({ a: new Map() }).bytes).toBeUndefined();
    expect(roundTrip({ a: { [Symbol("s")]: 1 } }).bytes).toBeUndefined();
  });
});

/** The IR of `((input + "a") + "b") + ("c" + "d")`. */
function joined(message?: true): IrFunction {
  const text: IrType = { kind: "string" };
  const builder = new IrFunctionBuilder(createTestIrFunctionIdentityFactory("issue-9555").next("joined"), [text]);
  const input = builder.addParam("input", text);
  builder.openBlock();
  const constant = (value: string) => builder.emitStringConst(value, message);
  const start = builder.emitStringConcat(builder.emitStringConcat(input, constant("a")), constant("b"));
  const end = builder.emitStringConcat(constant("c"), constant("d"));
  builder.terminate({ kind: "return", values: [builder.emitStringConcat(start, end)] });
  return builder.finish();
}

describe("#9555 a pass that is a stage does not read an error's message", () => {
  const textsAfter = (pass: (fn: IrFunction) => IrFunction, message?: true) =>
    pass(joined(message)).blocks.flatMap(({ instrs }) =>
      instrs.flatMap((instr) => (instr.kind === "string.const" ? [instr.value] : [])),
    );
  it.each([
    ["constant folding", (fn: IrFunction) => constantFold(fn)],
    ["batching of concatenations", (fn: IrFunction) => batchStringConcat(fn, undefined, 5)],
  ])("%s", (_, pass) => {
    expect(
      textsAfter(pass).some((text) => text.length > 1),
      "other texts are joined",
    ).toBe(true);
    expect(textsAfter(pass, true)).toStrictEqual(["a", "b", "c", "d"]);
  });
});

it("skips the store for settled arithmetic, still checks the result and reconsiders replacement bodies", () => {
  const { store, asked } = memoryStore();
  useFunctionStore(store);
  const finished = new WeakSet<IrFunction>();
  const passes = functionPasses(
    {
      standalone: true,
      nativeNumbers: true,
      nativeBoolean: true,
      gvnMode: "on",
      groupsIterations: true,
      widensLoops: true,
      searchesInRuns: true,
      bulkElements: undefined,
      batch: "native",
      verifyDominanceNaive: false,
      verifyIntermediateAllocations: false,
      validatesSteps: true,
    },
    { allocations: new AllocSiteRegistry(), counters: createGvnCounters(), finished },
  );
  const type: IrType = { kind: "val", val: { kind: "f64" } };
  const b = new IrFunctionBuilder(createTestIrFunctionIdentityFactory("issue-9375").next("double"), [type]);
  const x = b.addParam("x", type);
  b.openBlock();
  b.terminate({ kind: "return", values: [b.emitBinary("f64.add", x, x, type)] });
  const clean = passes.hygiene(b.finish());
  expect(passes.finished(passes.afterInlining(passes.unrolled(clean)))).toBe(clean);
  expect(asked).toEqual({ hits: 0, misses: 0 });
  const invalid = { ...clean, resultTypes: [] };
  finished.add(invalid);
  expect(() => passes.finished(invalid)).toThrow();
  expect(asked.misses).toBe(0);
  const replacement = { ...clean };
  passes.unrolled(replacement);
  expect(asked.misses).toBe(1);
  const strings = joined();
  finished.add(strings);
  passes.afterInlining(strings);
  expect(asked.misses).toBe(2);
});

describe("#9188 a program built from stored functions", { timeout: 120_000 }, () => {
  it.each([undefined, "linear"] as const)("has the bytes of one built without a store (%s)", async (target) => {
    const plain = [await build(FIRST, target), await build(SECOND, target)];
    const { store, asked } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(false);
    expect(await build(FIRST, target)).toStrictEqual(plain[0]);
    const { misses } = asked;
    expect(await build(FIRST, target)).toStrictEqual(plain[0]);
    expect(asked).toStrictEqual({ hits: expect.any(Number), misses });
    const { hits } = asked;
    expect(await build(SECOND, target)).toStrictEqual(plain[1]);
    expect(asked.hits, "the second program uses functions of the first").toBeGreaterThan(hits);
  });

  it("asks again for little more than what was edited or added (#9376)", async () => {
    const program = (first: string) => `${first}
      function Reader(n) { this.at = n; }
      Reader.prototype.next = function () { this.at = this.at + 1; return this.at; };
      Reader.prototype.twice = function () { this.next(); return this.next(); };
      Reader.prototype.far = function () { return this.twice() + this.twice(); };
      export function run(a) { return new Reader(a).far(); }`;
    const added = "function Before() {} Before.prototype.one = function () { return 1; };";
    const plain = await build(program(added));
    const { store, asked } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(false);
    await build(program(""));
    const { misses } = asked;
    expect(await build(program(added))).toStrictEqual(plain);
    // The added method, and the start-up code that stores it.
    expect(asked.misses - misses).toBeLessThanOrEqual(MOST_STAGES * 2);
  });

  it("finds a function again whose unsupported code moved to another line (#9555)", async () => {
    const program = (first: string) => `${first}
      function refused(a) { if (a) return /a{10001}/; return 1; }
      function sometimes(a) { return new RegExp(a + "{10001}"); }
      export function run(a) { return refused(a) || sometimes(a); }`;
    const moved = await build(program("\n\n"));
    const { store, asked } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(false);
    const first = await build(program(""));
    const { misses } = asked;
    const again = await build(program("\n\n"));
    expect(again).toStrictEqual(moved);
    expect(again, "the message names the line").not.toStrictEqual(first);
    expect(asked.misses).toBe(misses);
  });

  it("tells apart two functions that differ in a string that looks like an identity", async () => {
    const program = (text: string) =>
      `function f() { return "x-" + "${text}"; } export function run() { return f().length; }`;
    const plain = await build(program("ir-a:cccc"));
    useFunctionStore(memoryStore().store);
    setPreparedValidation(false);
    await build(program("ir-a:bb"));
    expect(await build(program("ir-a:cccc"))).toStrictEqual(plain);
  });

  it.each([false, true])("makes a function again whose answer is damaged (self-check: %s)", async (checked) => {
    const program = "export function run(a) { return a + 1; }";
    const { store, kept } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(checked);
    const plain = await build(program);
    const whole = new Map(kept);
    const damages = [
      () => new Uint8Array(),
      (answer: Uint8Array) => answer.slice(0, -4),
      (answer: Uint8Array) => answer.with(answer.length >> 1, answer[answer.length >> 1]! ^ 1),
    ];
    let next = 0;
    for (const [question, answer] of whole) kept.set(question, damages[next++ % damages.length]!(answer));
    expect(await build(program)).toStrictEqual(plain);
    expect(kept).toStrictEqual(whole);
  });

  it("finds a wrong answer out where the compiler checks itself", async () => {
    const { store, kept } = memoryStore();
    useFunctionStore(store);
    setPreparedValidation(true);
    await build(FIRST);
    await build(FIRST);
    const wrong = relocatableBytes({}, {} as IrFunction, new FunctionSymbols())!;
    for (const question of kept.keys()) kept.set(question, wrong);
    await expect(build(FIRST)).rejects.toThrow("has another result");
  });
});

describe("#9188 the store of the command line", () => {
  it("keeps a function for the next process, and not for another compiler", () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-functions-"));
    const bytes = (text: string) => Buffer.from(text);
    try {
      const compiler = (name: string, text: string) => {
        mkdirSync(join(directory, name));
        writeFileSync(join(directory, name, "index.js"), text);
        writeFileSync(join(directory, name, "cli.js"), "");
        return join(directory, name, "cli.js");
      };
      const [first, same, other] = [compiler("a", "1"), compiler("b", "1"), compiler("c", "2")];
      const current = openFunctionStore(directory, first);
      const answer = bytes("answer");
      current.write(bytes("question"), answer);
      answer.fill(0);
      const read = current.read(bytes("question"))!;
      expect(read).toEqual(bytes("answer"));
      read.fill(0);
      expect(current.read(bytes("question"))).toEqual(bytes("answer"));
      expect(openFunctionStore(directory, same).read(bytes("question"))).toEqual(bytes("answer"));
      expect(openFunctionStore(directory, same).read(bytes("another"))).toBeUndefined();
      expect(openFunctionStore(directory, other).read(bytes("question"))).toBeUndefined();
      const larger = Buffer.alloc(8192, 1);
      current.write(bytes("question"), larger);
      expect(current.read(bytes("question"))).toEqual(larger);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
