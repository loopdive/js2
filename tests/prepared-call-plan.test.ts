// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { preparedCallPlan } from "../src/ir/analysis/prepared-call-plan.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { preparedFieldRegions } from "../src/ir/analysis/prepared-field-regions.js";
import { irValueTypes } from "../src/ir/analysis/value-types.js";
import { irUnitFuncRef, irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { irClosureMethodReference } from "../src/ir/core/closure-invocation-callables.js";
import { irVal } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-call-plan");
const ref = irVal({ kind: "externref" }),
  i32 = irVal({ kind: "i32" });

function method(arity: number, duplicate = false) {
  const signature = { params: [ref], returnType: ref };
  function body() {
    const b = new IrFunctionBuilder(ids.next("method"), [ref]);
    b.addParam("closure", { kind: "closure", signature });
    const input = b.addParam("input", ref);
    b.openBlock();
    b.terminate({ kind: "return", values: [input] });
    return b.finish();
  }
  const target = body(),
    other = body();
  const c = new IrFunctionBuilder(ids.next("caller"), [ref]);
  const receiver = c.addParam("receiver", ref),
    arg = c.addParam("value", ref);
  c.openBlock();
  const prototypeMethod = "source:56";
  const closure = c.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod });
  if (duplicate) c.emitClosureNew(irUnitFuncRef(other), signature, [], [], { prototypeMethod });
  const callee = c.emitCoerceToExternref(closure);
  const result = c.emitCall(
    irClosureMethodReference(arity),
    [receiver, callee, ...Array.from({ length: arity }, () => arg)],
    ref,
    prototypeMethod,
  );
  c.terminate({ kind: "return", values: [result] });
  const caller = c.finish();
  const functions = [caller, target, other];
  return { caller, target, callee, receiver, arg, plan: preparedCallPlan(functions, () => 341) };
}

it("isolates method hit proofs and never carries them through a replaceable JS call", () => {
  const { caller, target, callee, receiver, arg, plan } = method(1);
  expect(plan.candidates).toHaveLength(1);
  const edge = plan.candidates[0]!;
  expect(edge.target).toBe(target);
  expect(edge.summary.returnsArgument).toBe(1);
  expect(edge.args).toEqual([callee, arg]);
  expect(edge.receiver).toBe(receiver);
  expect(edge.kind).toBe("guarded");
  expect(edge.heat).toBe(341);
  expect(plan.summaries.get(caller)?.result.kind).toBe("unknown");
  expect(plan.summaries.get(caller)?.writesLayouts).toBe("unknown");
  expect(plan.summaries.get(caller)?.writesValues).toBe("unknown");
});

it("models omitted trailing arguments without inventing a value id or alias", () => {
  const { callee, plan } = method(0);
  const edge = plan.candidates[0]!;
  expect(edge.args).toEqual([callee]);
  expect(edge.actualArity).toBe(0);
  expect(edge.missingArguments).toBe(1);
  expect(edge.summary.returnsArgument).toBeUndefined();
  expect(edge.summary.result.kind).toBe("undefined");
  expect(edge.argumentFacts).toEqual([{ kind: "unknown" }, { kind: "undefined" }]);
  expect(edge.summary.returned.size).toBe(0);
  expect(method(2).plan.edges.size).toBe(0);
  expect(method(1, true).plan.edges.size).toBe(0);
});

it.each([true, false])("solves slot identity across CFG backedges and direct calls (same=%s)", (same) => {
  const b = new IrFunctionBuilder(ids.next("loop"), [ref]);
  const slot = b.declareSlot("saved", { kind: "externref" });
  const x = b.addParam("x", ref),
    y = b.addParam("y", ref),
    cond = b.addParam("cond", i32);
  b.openBlock();
  b.emitSlotWrite(slot, x);
  const head = b.reserveBlockId(),
    exit = b.reserveBlockId();
  b.terminate({ kind: "br", branch: { target: head, args: [] } });
  b.openReservedBlock(head, []);
  const read = b.emitSlotRead(slot);
  b.emitSlotWrite(slot, same ? read : y);
  b.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target: exit, args: [] },
    ifFalse: { target: head, args: [] },
  });
  b.openReservedBlock(exit, []);
  b.terminate({ kind: "return", values: [read] });
  const loop = b.finish();
  const c = new IrFunctionBuilder(ids.next("forward"), [ref]);
  const a = c.addParam("a", ref),
    d = c.addParam("d", ref),
    test = c.addParam("test", i32);
  c.openBlock();
  const result = c.emitCall(irUnitFuncRef(loop), [d, a, test], ref);
  c.terminate({ kind: "return", values: [result] });
  const caller = c.finish();
  const plan = preparedCallPlan([caller, loop]);
  expect(plan.summaries.get(caller)?.returnsArgument).toBe(same ? 1 : undefined);
  expect(plan.summaries.get(loop)?.returnsArgument).toBe(same ? 0 : undefined);
});

it("unions integer ranges across early returns and recursive calls and excludes cyclic edges", () => {
  const id = ids.next("recursive");
  const b = new IrFunctionBuilder(id, [i32]);
  const cond = b.addParam("cond", i32);
  b.openBlock();
  b.emitIfStmt({
    cond,
    then: b.collectBodyInstrs(() => b.emitEarlyReturn(b.emitConst({ kind: "i32", value: -4 }, i32))),
    else: [],
  });
  const join = b.emitIfElseValue(
    cond,
    () => b.emitCall(irUnitFuncRef(id), [cond], i32),
    () => b.emitConst({ kind: "i32", value: 7 }, i32),
    i32,
  );
  b.terminate({ kind: "return", values: [join] });
  const recursive = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const input = c.addParam("input", i32);
  c.openBlock();
  const result = c.emitCall(irUnitFuncRef(recursive), [input], i32);
  c.terminate({ kind: "return", values: [result] });
  const caller = c.finish();
  const plan = preparedCallPlan([caller, recursive], () => 500);
  expect(plan.edges.size).toBe(2);
  expect(plan.candidates).toHaveLength(1);
  expect(plan.candidates[0]?.caller).toBe(caller);
  expect(plan.summaries.get(caller)?.result).toEqual({ kind: "i32", min: -4, max: 7 });
});

it("keeps fixed value writes separate from layout changes and ranks by measured hits per cost", () => {
  const cell = { kind: "boxed", inner: ref } as const;
  const b = new IrFunctionBuilder(ids.next("set"), [cell]);
  const box = b.addParam("box", cell),
    x = b.addParam("x", ref);
  b.openBlock();
  b.emitRefCellSet(box, x);
  b.terminate({ kind: "return", values: [box] });
  const set = b.finish();
  const c = new IrFunctionBuilder(ids.next("writer"), [cell]);
  const y = c.addParam("y", ref),
    obj = c.addParam("obj", cell);
  c.openBlock();
  c.emitCall(irUnitFuncRef(set), [obj, y], cell);
  const last = c.emitCall(irUnitFuncRef(set), [obj, y], cell);
  c.terminate({ kind: "return", values: [last] });
  const caller = c.finish();
  const plan = preparedCallPlan([caller, set], (_, call) => (call.result === last ? 50 : 5));
  expect(plan.candidates.map((c) => c.heat)).toEqual([50, 5]);
  expect(plan.summaries.get(caller)?.writesValues).toEqual(new Set([1]));
  expect(plan.summaries.get(caller)?.writesLayouts).toEqual(new Set());
});

it("keeps live cells but kills a saved field value across an alias store and ends the region at an unknown call", () => {
  const b = new IrFunctionBuilder(ids.next("region"), [ref]);
  const a = b.addParam("a", ref),
    alias = b.addParam("alias", ref);
  b.openBlock();
  const key = b.emitCoerceToExternref(b.emitStringConst("x"));
  const read = () => b.emitCall(irIntrinsicFuncRef("js.object.get"), [a, key, a], ref);
  const first = read();
  read();
  b.emitCall(irIntrinsicFuncRef("js.object.set"), [alias, key, first, alias], i32);
  read();
  b.emitCall(irClosureMethodReference(0), [a, alias], ref);
  const after = read();
  b.terminate({ kind: "return", values: [after] });
  const fn = b.finish();
  const { regions } = preparedFieldRegions(fn, irValueTypes(fn));
  expect(regions).toHaveLength(2);
  expect(regions[0]?.accesses.map((a) => [a.key, a.kind, a.reuseDescriptor, a.reuseValue])).toEqual([
    ["x", "read", false, undefined],
    ["x", "read", true, first],
    ["x", "write", false, undefined],
    ["x", "read", true, undefined],
  ]);
  expect(regions[1]?.accesses[0]?.reuseDescriptor).toBe(false);
  expect(regions[1]?.accesses[0]?.reuseValue).toBeUndefined();
});

it("limits shared checks to a successful receiver transfer and the actual taken CFG edge", () => {
  const signature = { params: [ref], returnType: ref };
  const b = new IrFunctionBuilder(ids.next("method"), [ref]);
  b.addParam("closure", { kind: "closure", signature });
  b.addParam("arg", ref);
  b.openBlock();
  const receiver = b.emitCall(irIntrinsicFuncRef("js.closure.receiver"), [], ref);
  const key = () => b.emitCoerceToExternref(b.emitStringConst("input"));
  const read = () => b.emitCall(irIntrinsicFuncRef("js.object.get"), [receiver, key(), receiver], ref);
  const first = read();
  const head = b.reserveBlockId();
  b.terminate({ kind: "br", branch: { target: head, args: [] } });
  b.openReservedBlock(head, []);
  const second = read();
  b.terminate({ kind: "return", values: [second] });
  const target = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [ref]);
  const owner = c.addParam("owner", ref);
  c.openBlock();
  const prototypeMethod = "source:241";
  const method = c.emitCoerceToExternref(
    c.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod }),
  );
  const argument = c.emitCall(
    irIntrinsicFuncRef("js.object.get"),
    [owner, c.emitCoerceToExternref(c.emitStringConst("cursor")), owner],
    ref,
  );
  const call = () => c.emitCall(irClosureMethodReference(1), [owner, method, argument], ref, prototypeMethod);
  call();
  const result = call();
  c.terminate({ kind: "return", values: [result] });
  const [one, two] = preparedCallPlan([c.finish(), target]).candidates;
  expect(one?.carry?.before.map((a) => a.key)).toEqual(["cursor"]);
  expect(one?.carry?.prefix[0]?.instruction.result).toBe(first);
  expect(one?.continuations).toEqual([{ from: 0, to: head, owner: receiver, sharedKeys: ["input"] }]);
  expect(one?.regions[1]?.accesses[0]?.reuseValue).toBeUndefined();
  expect(two?.carry).toBeUndefined();
});

it.each(["pair", "alias", "other-key", "getter", "argument-effect", "receiver", "copy-four"] as const)(
  "keeps layout and field values distinct across the guarded edge (%s)",
  (mode) => {
    const signature = { params: [ref], returnType: ref };
    const method = new IrFunctionBuilder(ids.next("method"), [ref]);
    method.addParam("self", { kind: "closure", signature });
    method.addParam("arg", ref);
    method.openBlock();
    const receiver = method.emitCall(irIntrinsicFuncRef("js.closure.receiver"), [], ref);
    const read = method.emitCall(
      irIntrinsicFuncRef("js.object.get"),
      [receiver, method.emitCoerceToExternref(method.emitStringConst("type")), receiver],
      ref,
    );
    method.terminate({ kind: "return", values: [read] });
    const target = method.finish();

    const caller = new IrFunctionBuilder(ids.next("caller"), [ref]);
    const owner = caller.addParam("owner", ref);
    const alias = caller.addParam("alias", ref);
    const value = caller.addParam("value", ref);
    caller.openBlock();
    const key = (name: string) => caller.emitCoerceToExternref(caller.emitStringConst(name));
    const effect = () => caller.emitCall(irClosureMethodReference(0), [owner, alias], ref);
    const prototypeMethod = "source:401";
    caller.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod });
    const field = key("type");
    const companion = key("value");
    if (mode === "copy-four") {
      const copied = caller.emitCall(
        irIntrinsicFuncRef("js.object.try-copy-four-own-data"),
        [owner, ...["end", "lastEnd", "start", "lastStart", "a", "lastA", "b", "lastB"].map(key)],
        i32,
      );
      const missed = caller.emitUnary("i32.eqz", copied, i32);
      caller.emitIfStmt({ cond: missed, then: [], else: [] });
    } else {
      const previous = caller.emitCall(
        irIntrinsicFuncRef("js.object.try-replace-data-pair"),
        [owner, field, companion, value, alias],
        ref,
      );
      caller.emitIfElseValue(caller.emitRefIsNull(previous), effect, () => caller.emitCoerceToExternref(previous), ref);
    }
    if (mode === "alias" || mode === "other-key") {
      caller.emitCall(
        irIntrinsicFuncRef("js.object.set"),
        [alias, mode === "alias" ? field : companion, owner, alias],
        i32,
      );
    }
    if (mode === "getter") effect();
    const functionValue = caller.emitCall(irIntrinsicFuncRef("js.object.get"), [owner, key("method"), owner], ref);
    if (mode === "argument-effect") effect();
    const result = caller.emitCall(
      irClosureMethodReference(1),
      [
        caller.emitCoerceToExternref(mode === "receiver" ? alias : owner),
        caller.emitCoerceToExternref(functionValue),
        value,
      ],
      ref,
      prototypeMethod,
    );
    caller.terminate({ kind: "return", values: [result] });
    const plan = preparedCallPlan([caller.finish(), target], () => 809);
    const edge = plan.candidates[0]!;
    expect(edge.summary.writesValues).toBe("unknown");
    expect(edge.summary.writesLayouts).toBe("unknown");
    if (mode === "argument-effect" || mode === "receiver") {
      expect(edge.carry).toBeUndefined();
      return;
    }
    expect(edge.carry?.methodLookup?.instruction.result).toBe(functionValue);
    expect(edge.trialCost.reusedReceiverChecks).toBe(1);
    expect(edge.carry?.prefix[0]?.instruction.result).toBe(read);
    if (mode === "getter" || mode === "copy-four") {
      expect(edge.carry?.before.length).toBe(mode === "getter" ? 0 : 8);
      expect(edge.carry?.sharedFields).toEqual([]);
      return;
    }
    const shared = edge.carry?.sharedFields[0];
    expect(shared?.source.success?.kind).toBe("if");
    expect(shared?.source.kind).toBe("write");
    expect(shared?.source.key).toBe("type");
    expect(shared?.value).toBe(mode === "alias" ? undefined : value);
    expect(edge.trialCost.reusedDescriptorReads).toBe(mode === "alias" ? 1 : 0);
    expect(edge.trialCost.reusedFieldValues).toBe(mode === "alias" ? 0 : 1);
  },
);

it.each([
  "selector",
  "direct",
  "join",
  "other-owner",
  "other-callee-owner",
  "other-key",
  "unrelated-condition",
  "write",
  "getter",
  "argument-effect",
  "callee-effect",
  "other-selector",
  "wrong-method",
  "builtin-arm",
] as const)("limits a conditional read handoff to the exact checked call leg (%s)", (mode) => {
  const prototypeMethod = "source:conditional";
  const signature = { params: [ref], returnType: ref };
  const b = new IrFunctionBuilder(ids.next("consumer"), [ref]);
  b.addParam("closure", { kind: "closure", signature });
  const param = b.addParam("skip", ref);
  b.openBlock();
  const receiver = b.emitCall(irIntrinsicFuncRef("js.closure.receiver"), [], ref);
  const skip = b.emitIntrinsic("js.value.to_boolean", [param]);
  const result = b.emitIfElseValue(
    b.emitUnary("i32.eqz", skip, i32),
    () => {
      if (mode === "callee-effect") b.emitCall(irClosureMethodReference(0), [receiver, param], ref);
      const owner = mode === "other-callee-owner" ? param : receiver;
      const key = b.emitCoerceToExternref(b.emitStringConst(mode === "other-key" ? "b" : "a"));
      const ordinary = b.emitCall(irIntrinsicFuncRef("js.object.is-ordinary-carrier"), [owner], i32);
      const base = b.emitIfElseValue(
        ordinary,
        () => b.emitCoerceToExternref(owner),
        () => param,
        ref,
      );
      const read = b.emitCall(irIntrinsicFuncRef("js.object.get"), [base, key, owner], ref);
      return b.emitIntrinsic("js.value.to_boolean", [read]);
    },
    () => b.emitConst({ kind: "i32", value: 0 }, i32),
    i32,
  );
  b.terminate({ kind: "return", values: [b.emitIntrinsic("js.boolean.box", [result])] });
  const target = b.finish();

  const c = new IrFunctionBuilder(ids.next("producer"), [ref]);
  const owner = c.addParam("owner", ref);
  const value = c.addParam("value", ref);
  c.openBlock();
  c.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod });
  const key = (name: string) => c.emitCoerceToExternref(c.emitStringConst(name));
  const field = c.emitCall(irIntrinsicFuncRef("js.object.get"), [owner, key("a"), owner], ref);
  const condition = c.emitIntrinsic("js.value.strict_eq", [mode === "unrelated-condition" ? owner : field, value]);
  const taken = c.reserveBlockId();
  const exit = c.reserveBlockId();
  c.terminate({ kind: "br_if", condition, ifTrue: { target: taken, args: [] }, ifFalse: { target: exit, args: [] } });
  c.openReservedBlock(taken, []);
  if (mode === "write") c.emitCall(irIntrinsicFuncRef("js.object.set"), [value, key("a"), value, value], ref);
  const methodOwner = mode === "other-owner" ? value : owner;
  const method = c.emitCall(irIntrinsicFuncRef("js.object.get"), [methodOwner, key("step"), methodOwner], ref);
  if (mode === "getter") c.emitCall(irIntrinsicFuncRef("js.object.get"), [owner, key("extra"), owner], ref);
  const actual = c.emitCoerceToExternref(owner);
  const fn = c.emitCoerceToExternref(method);
  const invoke = () => {
    if (mode === "argument-effect") c.emitCall(irClosureMethodReference(0), [owner, value], ref);
    return c.emitCall(
      irClosureMethodReference(0),
      [actual, mode === "wrong-method" ? value : fn],
      ref,
      prototypeMethod,
    );
  };
  const guarded = () => {
    const selector = c.emitConst({ kind: "i32", value: 1 }, i32);
    const held = c.emitCall(irIntrinsicFuncRef("js.object.intrinsic"), [selector], ref);
    const test = c.emitIntrinsic("js.value.strict_eq", [mode === "other-selector" ? value : fn, held]);
    return mode === "builtin-arm"
      ? c.emitIfElseValue(test, invoke, () => value, ref)
      : c.emitIfElseValue(test, () => value, invoke, ref);
  };
  c.terminate({ kind: "return", values: [mode === "direct" ? invoke() : guarded()] });
  c.openReservedBlock(exit, []);
  if (mode === "join") c.terminate({ kind: "br", branch: { target: taken, args: [] } });
  else c.terminate({ kind: "return", values: [value] });
  const plan = preparedCallPlan([c.finish(), target]);
  expect(plan.edges.size).toBe(1);
  const edge = plan.candidates[0]!;
  expect(edge.missingArguments).toBe(1);
  expect(edge.carry).toBeUndefined();
  expect(edge.conditionalRead).toEqual(mode === "selector" || mode === "direct" ? { key: "a" } : undefined);
});

it.each([
  "tail",
  "wrong-symbol",
  "wrong-receiver",
  "wrong-key",
  "wrong-test",
  "wrong-arm",
  "effect-before",
  "effect-on-hit",
  "effect-after",
  "other-result",
  "other-return",
  "ambiguous",
  "unit",
] as const)("summarizes only the checked non-null return of a receiver array tail (%s)", (mode) => {
  const signature = { params: [], returnType: ref };
  const b = new IrFunctionBuilder(ids.next("tail"), [ref]);
  b.addParam("closure", { kind: "closure", signature });
  b.openBlock();
  const receiver = b.emitCall(irIntrinsicFuncRef("js.closure.receiver"), [], ref);
  const owner = b.emitCoerceToExternref(receiver);
  const key = b.emitCoerceToExternref(b.emitStringConst("items"));
  const effect = () => b.emitCall(irIntrinsicFuncRef("js.object.get"), [owner, key, owner], ref);
  if (mode === "effect-before") effect();
  const symbol = "js.object.try-array-tail-read";
  const probe = b.emitCall(
    irIntrinsicFuncRef(mode === "wrong-symbol" ? "js.object.try-element-field-read" : symbol, symbol),
    [mode === "wrong-receiver" ? key : owner, mode === "wrong-key" ? owner : key],
    ref,
  );
  const miss = b.emitRefIsNull(mode === "wrong-test" ? owner : probe);
  const hit = () => {
    if (mode === "effect-on-hit") effect();
    return b.emitCoerceToExternref(mode === "other-result" ? owner : probe);
  };
  const value =
    mode === "wrong-arm" ? b.emitIfElseValue(miss, hit, effect, ref) : b.emitIfElseValue(miss, effect, hit, ref);
  if (mode === "effect-after") effect();
  b.terminate({ kind: "return", values: [mode === "other-return" ? owner : value] });
  const target = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [ref]);
  const input = c.addParam("input", ref);
  c.openBlock();
  const prototypeMethod = "source:tail";
  const closure = c.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod });
  const other = { ...target, ...ids.next("other") };
  if (mode === "ambiguous") c.emitClosureNew(irUnitFuncRef(other), signature, [], [], { prototypeMethod });
  const answer =
    mode === "unit"
      ? c.emitCall(irUnitFuncRef(target), [closure], ref)
      : c.emitCall(irClosureMethodReference(0), [input, c.emitCoerceToExternref(closure)], ref, prototypeMethod);
  c.terminate({ kind: "return", values: [answer] });
  const plan = preparedCallPlan([c.finish(), target, ...(mode === "ambiguous" ? [other] : [])]);
  expect(plan.edges.size).toBe(mode === "ambiguous" ? 0 : 1);
  if (mode === "ambiguous") return;
  const edge = plan.candidates[0]!;
  if (mode !== "tail") {
    expect(edge.arrayTailRead).toBeUndefined();
    return;
  }
  expect(edge.target).toBe(target);
  expect(edge.arrayTailRead?.key).toBe("items");
  expect(edge.arrayTailRead?.probe.result).toBe(probe);
  expect(edge.arrayTailRead?.branch.result).toBe(value);
  // A getter in the original fallback remains observable.
  expect(edge.summary.writesValues).toBe("unknown");
  expect(edge.summary.writesLayouts).toBe("unknown");
});

it.each(["checked", "raw", "wrong-base", "effect-before-read"] as const)(
  "certifies only the normal false exit with exact field prerequisites (%s)",
  (mode) => {
    const signature = { params: [ref], returnType: ref };
    const b = new IrFunctionBuilder(ids.next("predicate"), [ref]);
    b.addParam("self", { kind: "closure", signature });
    const input = b.addParam("input", ref);
    b.openBlock();
    const owner = b.emitCall(irIntrinsicFuncRef("js.closure.receiver"), [], ref);
    if (mode === "effect-before-read") b.emitCall(irClosureMethodReference(0), [owner, input], ref);
    const key = b.emitCoerceToExternref(b.emitStringConst("type"));
    const ordinary =
      mode === "raw" ? undefined : b.emitCall(irIntrinsicFuncRef("js.object.is-ordinary-carrier"), [owner], i32);
    const base =
      ordinary === undefined
        ? owner
        : b.emitIfElseValue(
            ordinary,
            () => b.emitCoerceToExternref(mode === "wrong-base" ? input : owner),
            () => b.emitCall(irClosureMethodReference(0), [owner, input], ref),
            ref,
          );
    const field = b.emitCall(irIntrinsicFuncRef("js.object.get"), [base, key, owner], ref);
    const condition = b.emitIntrinsic("js.value.strict_eq", [field, input]);
    const miss = b.emitConst({ kind: "i32", value: 0 }, i32);
    const hit = b.reserveBlockId(),
      exit = b.reserveBlockId();
    b.terminate({
      kind: "br_if",
      condition,
      ifTrue: { target: hit, args: [] },
      ifFalse: { target: exit, args: [miss] },
    });
    b.openReservedBlock(hit);
    b.emitCall(irClosureMethodReference(0), [owner, input], ref);
    b.terminate({
      kind: "return",
      values: [b.emitIntrinsic("js.boolean.box", [b.emitConst({ kind: "i32", value: 1 }, i32)])],
    });
    b.openReservedBlock(exit, [i32]);
    b.terminate({ kind: "return", values: [b.emitIntrinsic("js.boolean.box", [b.blockArg(0)])] });
    const callee = b.finish();

    const c = new IrFunctionBuilder(ids.next("caller"), [ref]);
    const arg = c.addParam("arg", ref);
    c.openBlock();
    const method = "predicate:345";
    const closure = c.emitCoerceToExternref(
      c.emitClosureNew(irUnitFuncRef(callee), signature, [], [], { prototypeMethod: method }),
    );
    const result = c.emitCall(irClosureMethodReference(1), [arg, closure, arg], ref, method);
    c.terminate({ kind: "return", values: [result] });
    const plan = preparedCallPlan([c.finish(), callee]);
    const edge = plan.candidates[0]!;
    expect(edge.summary.writesValues).toBe("unknown");
    expect(edge.summary.writesLayouts).toBe("unknown");
    expect(edge.guardedExits).toBe(plan.guardedExits.get(callee));
    if (mode === "wrong-base" || mode === "effect-before-read") {
      expect(edge.guardedExits).toEqual([]);
      return;
    }
    expect(edge.guardedExits).toHaveLength(1);
    const candidate = edge.guardedExits[0]!;
    expect(candidate.block).toBe(exit);
    expect(candidate.terminator).toBe(callee.blocks[2]!.terminator);
    expect(candidate.result).toEqual({ kind: "boolean", value: false });
    expect(candidate.branches).toEqual([{ terminator: callee.blocks[0]!.terminator, taken: false }]);
    expect(candidate.reads).toHaveLength(1);
    const dependency = candidate.reads[0]!;
    expect(dependency).toMatchObject({ owner, key: "type", isReceiver: true });
    expect(dependency.instruction).toBe(callee.blocks[0]!.instrs.find((op) => op.result === field));
    if (mode === "raw") expect(dependency.normalization).toBeUndefined();
    else {
      expect(dependency.normalization?.check).toBe(callee.blocks[0]!.instrs.find((op) => op.result === ordinary));
      expect(dependency.normalization?.branch).toBe(callee.blocks[0]!.instrs.find((op) => op.result === base));
    }
  },
);

it.each(["effectful-join", "backedge", "compatible", "unreachable-effect"] as const)(
  "handles the CFG without deriving facts from a conflicting predecessor (%s)",
  (mode) => {
    const b = new IrFunctionBuilder(ids.next(mode), [ref]);
    const owner = b.addParam("owner", ref);
    const cond = b.addParam("cond", i32);
    b.openBlock();
    const join = b.reserveBlockId(),
      uncertain = b.reserveBlockId();
    const key = b.emitCoerceToExternref(b.emitStringConst("x"));
    const value = b.emitCall(irIntrinsicFuncRef("js.object.get"), [owner, key, owner], ref);
    const target = { target: join, args: [value] };
    const alternate = mode === "compatible" ? target : { target: uncertain, args: [] };
    const branch = mode === "unreachable-effect" ? b.emitConst({ kind: "i32", value: 1 }, i32) : cond;
    b.terminate({ kind: "br_if", condition: branch, ifTrue: target, ifFalse: alternate });
    b.openReservedBlock(join, [ref]);
    const result = b.blockArg(0);
    if (mode === "backedge") {
      const exit = b.reserveBlockId();
      b.terminate({ kind: "br_if", condition: cond, ifTrue: { target: exit, args: [] }, ifFalse: target });
      b.openReservedBlock(exit);
    }
    b.terminate({ kind: "return", values: [result] });
    b.openReservedBlock(uncertain);
    b.emitCall(irClosureMethodReference(0), [owner, value], ref);
    b.terminate({ kind: "br", branch: target });
    const fn = b.finish();
    const exits = preparedCallPlan([fn]).guardedExits.get(fn)!;
    if (mode === "compatible" || mode === "unreachable-effect") {
      expect(exits).toHaveLength(1);
      expect(exits[0]!.result).toEqual({ kind: "values", values: [result] });
      expect(exits[0]!.branches).toEqual([]);
      expect(exits[0]!.reads[0]).toMatchObject({ owner, key: "x", isReceiver: false });
    } else expect(exits).toEqual([]);
  },
);
