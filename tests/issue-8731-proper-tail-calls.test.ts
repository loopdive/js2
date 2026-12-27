// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8731) §15.10 proper tail calls on the Prepared path: a call in tail position of strict code gives up its caller's
// frame, and with it the restore of `this`, the argument count and the extra arguments. The agreement programs look
// for a caller that sees its callee's values; the depth programs overflow the stack where one frame per call is kept.
// Each runs twice: alone, and with a class whose construction keeps the invocation state in globals.
import { describe, expect, it, vi } from "vitest";
import { irDynamic, irVal } from "../src/ir/core/nodes.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { IR_CLOSURE_EXTRAS_VECTOR, IR_CLOSURE_TAKE_NEW_TARGET } from "../src/ir/core/closure-invocation-callables.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedOptions } from "./helpers/prepared-node-agreement.js";
import { preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { AGREEMENT, DEEP, DEEP_LINES, DEPTH, TARGET } from "./helpers/tail-call-programs.js";

vi.setConfig({ testTimeout: 300_000 });

const AMBIENT = "class Ambient { constructor(a) { this.a = a; } }\nprint(new Ambient(1).a);\n";
const MODES = [
  ["alone", "print('start');\n"],
  ["beside a constructed class", AMBIENT],
] as const;

describe.each(MODES)("#8731 a program %s", (_mode, prelude) => {
  it.each(Object.entries(AGREEMENT))("keeps the values of %s", (_name, body) => printsAsNode(prelude + TARGET + body));
});

describe("#8731 one frame for a chain of tail calls", () => {
  // `self` alone reads no invocation state; beside `count` only `this` becomes a parameter.
  it.each([
    ["alone", ""],
    ["beside a direct call that counts its arguments", "function count() { return arguments.length; } count(1);\n"],
  ])("reaches a depth no stack holds, %s", async (_name, prelude) => {
    expect(await preparedLines(prelude + DEEP)).toEqual(DEEP_LINES);
  });
  it("keeps the frame of a sloppy function", async () => {
    await expect(
      preparedLines(`var f = function (n) { return n === 0 ? 0 : f(n - 1); }; print(f(3)); print(f(${10 * DEPTH}));`),
    ).rejects.toThrow(RangeError);
  });
});

describe("#8731 a numeric module", () => {
  const compiled = async (target: "standalone" | "wasi"): Promise<(n: number) => number> => {
    const source = "export function f(n: number): number { return n === 0 ? 1 : f(n - 1); }";
    const result = await compileAfterRpc(source, { ...preparedOptions(), target, fileName: "entry.ts" });
    return instantiatePreparedArtifact(result).instance.exports.f as (n: number) => number;
  };
  it.each(["standalone", "wasi"] as const)("gives up its frames for the target %s", async (target) => {
    expect((await compiled(target))(10 * DEPTH)).toBe(1);
  });
});

/** Exports whose direct calls tail call a method of `target`, and one that reads what the host's call gives it. */
const ENTRIES = `
var target = { m: function () { return arguments.length; }, e: function () { throw 1; }, k: 7 };
function direct() { return target.m(1, 2, 3); }
function fails() { return target.e(1, 2); }
var seen = 0;
Promise.resolve(1).then(function () { direct(); }).then(function () { seen = this ? 1 : 2; });
export function leave(): number { direct(); return 1; }
export function tail(): number { return target.m(); }
export function abrupt(): number { fails(); return 1; }
export function job(): number { return seen; }
export function read(): number { return this ? this.k : 0; }
export function write(): number { if (this) this.k = 9; return target.k; }
`;
describe("#8731 what the host calls starts clean", () => {
  const CLASS = "class Ambient { constructor(a) { this.a = a; } }\nvar am = new Ambient(1);\n";
  type Exports = Record<string, () => number>;
  const exportsOf = async (source: string, extra: Partial<Test262CompileOptions> = {}): Promise<Exports> => {
    const options = { ...preparedOptions(), fileName: "entry.ts", ...extra };
    return instantiatePreparedArtifact(await compileAfterRpc(source, options)).instance.exports as Exports;
  };
  /** Each export that leaves state behind, and `read` and `write` after it. The jobs run at the end of the start. */
  const staysClean = (exports: Exports): void => {
    const clean = () => expect([exports.read!(), exports.write!()]).toEqual([0, 7]);
    clean();
    expect(exports.job!()).toBe(2);
    expect(exports.leave!()).toBe(1);
    clean();
    expect(exports.tail!()).toBe(0);
    clean();
    expect(() => exports.abrupt!()).toThrow();
    clean();
  };
  it.each([
    ["alone", ENTRIES],
    ["beside a constructed class", CLASS + ENTRIES],
    ["beside a rest parameter", `function rest(...all) { return all.length; }\nrest(1, 2);\n${ENTRIES}`],
    ["after a direct call at its top level", `${CLASS + ENTRIES}direct();`],
  ])("in a module %s", async (_name, source) => staysClean(await exportsOf(source)));
  it("in a quick build (#10013)", async () => staysClean(await exportsOf(CLASS + ENTRIES, { prefer: "quick-build" })));
  it("where the host calls the module's start after an export", async () => {
    const exports = await exportsOf(`${CLASS + ENTRIES}direct();`, { deferTopLevelInit: true });
    expect(() => exports.leave!()).toThrow();
    exports.__module_init!();
    staysClean(exports);
  });
});

describe("#8731 a function takes its frame at entry", () => {
  const ids = createTestIrFunctionIdentityFactory("issue-8731");
  const externref = irVal({ kind: "externref" });
  const callee = irUnitFuncRef(ids.next("callee"));
  const readers: Record<string, (builder: IrFunctionBuilder) => unknown> = {
    this: (b) => b.emitDynCurrentThis(true),
    "arguments.length": (b) => b.emitDynArgumentsLength(0),
    "the extra arguments": (b) => b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_EXTRAS_VECTOR), [], externref),
    "new.target": (b) =>
      b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_TAKE_NEW_TARGET), [b.emitDynCurrentThis(true)], irDynamic()),
  };
  it.each(Object.entries(readers))("refuses a read of %s after a direct call or in a loop", (_name, read) => {
    const builder = (): IrFunctionBuilder => {
      const b = new IrFunctionBuilder(ids.next("reader"), []);
      b.openBlock();
      return b;
    };
    expect(() => read(builder())).not.toThrow();
    const after = builder();
    after.emitCall(callee, [], irDynamic());
    expect(() => read(after)).toThrow(/after the function's entry/);
    const nested = builder();
    expect(() => nested.collectBodyInstrs(() => void read(nested))).toThrow(/after the function's entry/);
  });
});
