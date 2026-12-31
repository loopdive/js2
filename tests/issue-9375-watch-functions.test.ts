// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { printedBy } from "./helpers/prepared-stdout.js";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { irModuleGlobalRef, irModuleTdzGlobalBindingId, irSourceGlobalRef } from "../src/ir/abi-bindings.js";
import { constantFold, type ProgramAnswers } from "../src/ir/passes/constant-fold.js";
import { foldProgramConstants } from "../src/ir/passes/fold-program-constants.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { asAllocSiteId, type IrFunction } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import { previousFunctions, watchFunctions } from "../src/ir/function-objects/previous-functions.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const checking = preparedValidationEnabled();
beforeEach(() => {
  setPreparedValidation(false);
  watchFunctions(true);
});
afterEach(() => {
  watchFunctions(false);
  setPreparedValidation(checking);
});

const f64 = irVal({ kind: "f64" });
const ids = createTestIrFunctionIdentityFactory("watch-inline");
const leaf = ids.next("leaf"),
  mid = ids.next("mid"),
  top = ids.next("top"),
  other = ids.next("other");

function add(id: typeof leaf, amount: number, target?: IrFunction) {
  const b = new IrFunctionBuilder(id, [f64]);
  const x = b.addParam("x", f64);
  b.openBlock();
  const base = target ? b.emitCall(irUnitFuncRef(target), [x], f64) : x;
  const value = b.emitConst({ kind: "f64", value: amount }, f64);
  b.terminate({ kind: "return", values: [b.emitBinary("f64.add", base, value, f64)] });
  return b.finish();
}

function begin(variant = "normal") {
  const state = {
    allocations: new AllocSiteRegistry(),
    counters: createGvnCounters(),
    finished: new WeakSet<IrFunction>(),
  };
  return { state, rebuild: previousFunctions(variant, state)! };
}

function build(amount: number, change = 1) {
  const { state, rebuild } = begin();
  const callee = add(leaf, amount);
  const middle = add(mid, change, callee);
  const program = [callee, middle, add(top, 3, middle), add(other, 4)];
  const before = rebuild.stage("before inlining", (fn) => {
    state.counters.functions++;
    state.finished.add(fn);
    return fn;
  });
  const functions = program.map(before);
  const copies = inlineSmall({ functions }, state.allocations, { rebuild }).functions;
  const fresh = inlineSmall({ functions: program }).functions;
  expect(copies).toStrictEqual(fresh);
  expect(state.counters.functions).toBe(4);
  expect(functions.every((fn) => state.finished.has(fn))).toBe(true);
  return { functions, copies };
}

it("reuses unchanged expansions and invalidates exactly the copied dependency chain", () => {
  const first = build(1);
  const second = build(1);
  expect(second.copies[2]).not.toBe(second.functions[2]);
  expect(second.copies[2]).toBe(first.copies[2]);
  const edit = build(2);
  expect(edit.functions[2]).toBe(second.functions[2]);
  expect(edit.copies[1]).not.toBe(second.copies[1]);
  expect(edit.copies[2]).not.toBe(second.copies[2]);
  expect(edit.copies[3]).toBe(second.copies[3]);
  const middle = build(2, 7);
  expect(middle.copies[0]).toBe(edit.copies[0]);
  expect(middle.copies[2]).not.toBe(edit.copies[2]);
});

it("respects signed zero, locations, mode changes and a new session", () => {
  const stage = (variant?: string) => begin(variant).rebuild.stage("before inlining", (fn) => fn);
  const original = stage()(add(leaf, 0));
  const negative = add(leaf, -0);
  expect(stage()(negative)).toBe(negative);
  const moved = {
    ...negative,
    blocks: negative.blocks.map((block) => ({
      ...block,
      instrs: block.instrs.map((i) => ({ ...i, site: { file: "test.js", line: 2, column: 3 } })),
    })),
  };
  expect(stage()(moved)).toBe(moved);
  expect(stage()({ ...moved })).toBe(moved);
  expect(stage("other")({ ...moved })).not.toBe(moved);
  watchFunctions(true);
  expect(stage()({ ...original })).not.toBe(original);
  setPreparedValidation(true);
  expect(begin().rebuild).toBeUndefined();
});

it("does not transfer allocation identities and preserves the current range solver input on a no-op", () => {
  const fn = add(leaf, 1);
  const allocated = {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instrs: block.instrs.map((i) => ({ ...i, alloc: asAllocSiteId(0) })),
    })),
  };
  let calls = 0;
  for (let i = 0; i < 2; i++) {
    const { rebuild } = begin();
    const local = rebuild.stage("before inlining", (body) => {
      calls++;
      return body;
    });
    local({ ...allocated });
    const unroll = rebuild.stage("unrolled", (body) => {
      calls++;
      return body;
    });
    const current = { ...fn };
    expect(unroll(current)).toBe(current);
  }
  expect(calls).toBe(3);
});

it("matches fresh output through an import edit, a changed side effect, recursion and a moved declaration", async () => {
  const versions: [string, string][] = [
    ["return x + 1;", "12 0"],
    ["return x + 2;", "14 0"],
    ["n++; return x + 2;", "14 1"],
    ["return x <= 1 ? 1 : x * value(x - 1);", "240 0"],
    ["const record = {a:x}; return record.a + 3;", "16 0"],
    ["return x + 1;", "12 0"],
  ];
  const compileVersion = async (change: string, index: number) => {
    const files = {
      "./entry.js":
        'import {value, count} from "./source.js"; function twice(x){return value(x)*2;} console.log(twice(5),count());',
      "./source.js":
        (index >= 4 ? "\n" : "") +
        "let n = 0; export function value(x){" +
        change +
        "} export function count(){return n;}",
    };
    const result = await compileMulti(files, "./entry.js", {
      target: "linear",
      optimize: false,
      preserveDebugNames: true,
      performanceReport: false,
      runtimeEvalProvider: false,
    });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    return result.binary!;
  };
  watchFunctions(false);
  const fresh: Uint8Array[] = [];
  for (const [i, [change]] of versions.entries()) fresh.push(await compileVersion(change, i));
  watchFunctions(true);
  for (const [i, [change, expected]] of versions.entries()) {
    const binary = await compileVersion(change, i);
    expect(printedBy(binary).trim()).toBe(expected);
    expect(Buffer.compare(binary, fresh[i]!)).toBe(0);
  }
});

it("recomputes the copy plan when only unrelated callers change", () => {
  function withCallers(extra: number) {
    const { rebuild } = begin();
    const callee = { ...add(leaf, 1), isForRareCase: true as const };
    const program = [
      callee,
      add(top, 2, callee),
      ...Array.from({ length: extra }, (_, i) => add(ids.next("more" + i), i, callee)),
    ];
    const functions = program.map(rebuild.stage("before inlining", (fn) => fn));
    const result = inlineSmall({ functions }, undefined, { rebuild }).functions;
    expect(result).toStrictEqual(inlineSmall({ functions: program }).functions);
    return { caller: functions[1], after: result[1] };
  }
  const first = withCallers(0);
  expect(first.after).not.toBe(first.caller);
  const next = withCallers(30);
  expect(next.caller).toBe(first.caller);
  expect(next.after).toBe(next.caller);
});

it("reuses a global read only while the defining store and its export status still give the same answer", () => {
  const ref = irModuleGlobalRef(ids.sourceId, 0, "number");
  const ready = irSourceGlobalRef(irModuleTdzGlobalBindingId(ids.sourceId, 0), "ready");
  const reader = new IrFunctionBuilder(mid, [f64]);
  reader.openBlock();
  reader.terminate({ kind: "return", values: [reader.emitGlobalGet(ref, f64)] });
  const read = reader.finish();
  const build = (value: number, exported = false, call?: IrFunction) => {
    const { state, rebuild } = begin();
    const init = new IrFunctionBuilder(top, []);
    init.openBlock();
    init.emitGlobalSet(ref, init.emitConst({ kind: "f64", value }, f64));
    init.emitGlobalSet(ready, init.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" })));
    init.terminate({ kind: "return", values: [] });
    const fn = new IrFunctionBuilder(other, [f64]);
    fn.openBlock();
    const x = fn.emitGlobalGet(ref, f64);
    fn.terminate({ kind: "return", values: [call ? fn.emitCall(irUnitFuncRef(call), [x], f64) : x] });
    const functions = [init.finish(), read, fn.finish(), ...(call ? [call] : [])];
    const exports = new Set(exported ? [ref.binding.bindingId] : []);
    const fold = (body: IrFunction, answers: ProgramAnswers) => constantFold(body, undefined, "take-arm", answers);
    const inputs = functions.map(rebuild.stage("before inlining", (body) => body));
    const actual = foldProgramConstants(inputs, exports, fold, { finished: state.finished, rebuild });
    expect(actual).toStrictEqual(foldProgramConstants(functions, exports, fold));
    return actual[1];
  };
  const first = build(1, false, add(leaf, 1));
  expect(first).not.toBe(read);
  expect(build(1, false, add(leaf, 2))).toBe(first);
  expect(build(2)).not.toBe(first);
  expect(build(2, true)).toBe(read);
  expect(build(0)).not.toBe(build(-0));
});

it("recounts another module's writes before folding a previously constant global", () => {
  const ref = irModuleGlobalRef(ids.sourceId, 0, "number");
  const ready = irSourceGlobalRef(irModuleTdzGlobalBindingId(ids.sourceId, 0), "ready");
  const init = new IrFunctionBuilder(top, []);
  init.openBlock();
  init.emitGlobalSet(ref, init.emitConst({ kind: "f64", value: 3 }, f64));
  init.emitGlobalSet(ready, init.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" })));
  init.terminate({ kind: "return", values: [] });
  const first = init.finish();
  const writer = new IrFunctionBuilder(createTestIrFunctionIdentityFactory("other-module").next("set"), []);
  writer.openBlock();
  writer.emitGlobalSet(ref, writer.emitConst({ kind: "f64", value: 5 }, f64));
  writer.terminate({ kind: "return", values: [] });
  const second = writer.finish();
  const reader = new IrFunctionBuilder(mid, [f64]);
  reader.openBlock();
  reader.terminate({ kind: "return", values: [reader.emitGlobalGet(ref, f64)] });
  const read = reader.finish();
  const folded = (...stores: IrFunction[]) =>
    foldProgramConstants([read, ...stores], new Set(), (fn, answers) =>
      constantFold(fn, undefined, "take-arm", answers),
    )[0];
  expect(folded(first)).not.toBe(read);
  expect(folded(first, second)).toBe(read);
  expect(folded(second, first)).toBe(read);
  expect(folded(second)).toBe(read);
  expect(folded(first)).not.toBe(read);
});

it("keeps literal string sites only at the same live identity", () => {
  let runs = 0;
  const text = { kind: "string" } as const;
  const run = (shift = false, retired = false) => {
    const { state, rebuild } = begin();
    if (shift) state.allocations.fresh("string", text);
    const b = new IrFunctionBuilder(leaf, [text], false, state.allocations);
    b.openBlock();
    b.terminate({ kind: "return", values: [b.emitStringConst("message", true)] });
    const fn = b.finish();
    if (retired) state.allocations.retire(asAllocSiteId(shift ? 1 : 0));
    return rebuild.stage("before inlining", (body) => {
      runs++;
      return body;
    })(fn);
  };
  const first = run();
  expect(run()).toBe(first);
  const moved = run(true);
  expect(moved).not.toBe(first);
  expect(run(true, true)).not.toBe(moved);
  expect(runs).toBe(3);
});

function cell() {
  const { rebuild, state } = begin();
  const b = new IrFunctionBuilder(leaf, [f64], false, state.allocations);
  const x = b.addParam("x", f64);
  b.openBlock();
  const ref = b.emitRefCellNew(x, f64);
  b.terminate({ kind: "return", values: [b.emitRefCellGet(ref, f64)] });
  return { rebuild, state, fn: b.finish(), id: asAllocSiteId(0) };
}

it.each(["before inlining", "unrolled", "after inlining", "finished"] as const)(
  "reuses a stage with a live cell and checks the full site at %s",
  (stage) => {
    let calls = 0;
    function compile(changed = false, done = false) {
      const { rebuild, state, fn, id } = cell();
      if (changed) state.allocations.retypeToCarrierForm(id, { kind: "boxed", inner: irVal({ kind: "i32" }) });
      if (done) state.finished.add(fn);
      const result = rebuild.stage(stage, (input) => {
        calls++;
        const output = { ...input };
        state.counters.merged++;
        state.finished.add(output);
        return output;
      })(fn);
      expect(state.counters.merged).toBe(1);
      expect(state.finished.has(result)).toBe(true);
      return result;
    }
    const first = compile();
    expect(compile()).toBe(first);
    const changed = compile(true);
    expect(changed).not.toBe(first);
    expect(compile(true, true)).not.toBe(changed);
    expect(calls).toBe(3);
  },
);

it.each(["alias", "retire", "fork", "retype"])("reruns a stage that must %s an allocation", (operation) => {
  let calls = 0;
  for (let i = 0; i < 2; i++) {
    const { rebuild, state, fn, id } = cell();
    const registry = state.allocations;
    const second = registry.fresh("refcell", { kind: "boxed", inner: f64 });
    rebuild.stage("after inlining", (input) => {
      calls++;
      if (operation === "alias") registry.alias(id, second);
      if (operation === "retire") registry.retire(id);
      if (operation === "fork") registry.fresh("refcell", { kind: "boxed", inner: f64 });
      if (operation === "retype") registry.retypeToCarrierForm(id, { kind: "boxed", inner: f64 });
      return input;
    })(fn);
  }
  expect(calls).toBe(2);
});

it("reuses structural validation only for the same body in a compatible build", () => {
  let checks = 0;
  const fn = add(leaf, 2);
  const check = (body: IrFunction) => {
    checks++;
    return body;
  };
  expect(begin().rebuild.validated(fn, check)).toBe(fn);
  expect(begin().rebuild.validated(fn, check)).toBe(fn);
  expect(checks).toBe(1);
  begin().rebuild.validated({ ...fn }, check);
  begin().rebuild.validated(fn, check);
  begin("different").rebuild.validated(fn, check);
  expect(checks).toBe(4);
});
