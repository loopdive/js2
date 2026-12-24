// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { preparedCallPlan } from "../src/ir/analysis/prepared-call-plan.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal, type IrValueId } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-call-frequency");
const i32 = irVal({ kind: "i32" });
const take = (target: Parameters<typeof irUnitFuncRef>[0], b: IrFunctionBuilder, input: IrValueId) =>
  b.emitCall(irUnitFuncRef(target), [input], i32)!;

function identity(name: string) {
  const b = new IrFunctionBuilder(ids.next(name), [i32]);
  const input = b.addParam("value", i32);
  b.openBlock();
  b.terminate({ kind: "return", values: [input] });
  return b.finish();
}

it("splits a CFG diamond, reunites its flow and ignores a detached block", () => {
  const leaf = identity("leaf");
  const b = new IrFunctionBuilder(ids.next("diamond"), [i32]);
  const cond = b.addParam("cond", i32);
  b.openBlock();
  const yes = b.reserveBlockId(),
    no = b.reserveBlockId(),
    join = b.reserveBlockId(),
    dead = b.reserveBlockId();
  const to = (target: typeof yes) => ({ target, args: [] });
  b.terminate({ kind: "br_if", condition: cond, ifTrue: to(yes), ifFalse: to(no) });
  b.openReservedBlock(yes, []);
  const left = take(leaf, b, cond);
  b.terminate({ kind: "br", branch: to(join) });
  b.openReservedBlock(no, []);
  const right = take(leaf, b, cond);
  b.terminate({ kind: "br", branch: to(join) });
  b.openReservedBlock(join, []);
  const both = take(leaf, b, cond);
  b.terminate({ kind: "return", values: [both] });
  b.openReservedBlock(dead, []);
  const disconnected = take(leaf, b, cond);
  b.terminate({ kind: "return", values: [disconnected] });
  const plan = preparedCallPlan([b.finish(), leaf]);
  const at = (id: IrValueId) => plan.candidates.find((edge) => edge.call.result === id)!.frequency;
  expect(at(left)).toEqual({ local: 0.5, estimated: 0.5 });
  expect(at(right)).toEqual({ local: 0.5, estimated: 0.5 });
  expect(at(both)).toEqual({ local: 1, estimated: 1 });
  expect(at(disconnected)).toEqual({ local: 0, estimated: 0 });
});

it("weights structured loop tests, trips, updates and nested trips separately without using estimates as training", () => {
  const leaf = identity("leaf");
  const b = new IrFunctionBuilder(ids.next("loops"), [i32]);
  const input = b.addParam("input", i32);
  b.openBlock();
  let condition!: IrValueId, trip!: IrValueId, step!: IrValueId, nested!: IrValueId;
  b.emitForLoop({
    cond: b.collectBodyInstrs(() => {
      condition = take(leaf, b, input);
    }),
    condValue: condition,
    body: b.collectBodyInstrs(() => {
      trip = take(leaf, b, input);
      b.emitWhileLoop({
        cond: [],
        condValue: input,
        body: b.collectBodyInstrs(() => {
          nested = take(leaf, b, input);
        }),
      });
    }),
    update: b.collectBodyInstrs(() => {
      step = take(leaf, b, input);
    }),
  });
  const after = take(leaf, b, input);
  b.terminate({ kind: "return", values: [after] });
  const caller = b.finish();
  const plan = preparedCallPlan([caller, leaf], (_, call) => (call.result === after ? 0.25 : 0));
  const at = (id: IrValueId) => plan.candidates.find((edge) => edge.call.result === id)!;
  expect(plan.candidates[0]!.call.result).toBe(after);
  expect(at(after).frequency).toEqual({ local: 1, estimated: 1, measured: 0.25 });
  expect(at(condition).frequency.estimated).toBe(9);
  expect(at(trip).frequency.estimated).toBe(8);
  expect(at(step).frequency.estimated).toBe(8);
  expect(at(nested).frequency.estimated).toBe(64);
  expect(at(nested).heat).toBe(0);
  expect(at(nested).trialCost.priority).toBeGreaterThan(at(trip).trialCost.priority);
});

it("bounds a CFG feedback loop and does not apply its estimated iterations to the exit", () => {
  const leaf = identity("leaf");
  const b = new IrFunctionBuilder(ids.next("cfg-loop"), [i32]);
  const cond = b.addParam("cond", i32);
  b.openBlock();
  const pre = take(leaf, b, cond);
  const head = b.reserveBlockId(),
    body = b.reserveBlockId(),
    exit = b.reserveBlockId();
  const to = (target: typeof head) => ({ target, args: [] });
  b.terminate({ kind: "br", branch: to(head) });
  b.openReservedBlock(head, []);
  const test = take(leaf, b, cond);
  b.terminate({ kind: "br_if", condition: cond, ifTrue: to(body), ifFalse: to(exit) });
  b.openReservedBlock(body, []);
  const inside = take(leaf, b, cond);
  b.terminate({ kind: "br", branch: to(head) });
  b.openReservedBlock(exit, []);
  const after = take(leaf, b, cond);
  b.terminate({ kind: "return", values: [after] });
  const plan = preparedCallPlan([b.finish(), leaf]);
  const at = (id: IrValueId) => plan.candidates.find((edge) => edge.call.result === id)!.frequency.estimated;
  expect(at(pre)).toBe(1);
  expect(at(test)).toBeGreaterThan(at(inside));
  expect(at(inside)).toBeGreaterThan(3);
  expect(at(test)).toBeLessThan(8);
  expect(at(after)).toBeGreaterThan(0.5);
  expect(at(after)).toBeLessThanOrEqual(1);
});

it("propagates bounded recursive SCC activity to real downstream calls without admitting recursive edges", () => {
  const leaf = identity("leaf");
  const first = ids.next("first"),
    second = ids.next("second");
  const a = new IrFunctionBuilder(first, [i32]);
  const x = a.addParam("value", i32);
  a.openBlock();
  const toSecond = take(second, a, x);
  a.terminate({ kind: "return", values: [toSecond] });
  const b = new IrFunctionBuilder(second, [i32]);
  const y = b.addParam("value", i32);
  b.openBlock();
  take(first, b, y);
  const fromSecond = take(leaf, b, y);
  b.terminate({ kind: "return", values: [fromSecond] });
  const entry = new IrFunctionBuilder(ids.next("entry"), [i32]);
  const z = entry.addParam("value", i32);
  entry.openBlock();
  const call = take(first, entry, z);
  entry.terminate({ kind: "return", values: [call] });
  const root = entry.finish(),
    left = a.finish(),
    right = b.finish();
  const plan = preparedCallPlan([root, left, right, leaf]);
  const internal = [...plan.edges.values()].filter((edge) => edge.recursive);
  expect(internal.map((edge) => edge.frequency.estimated)).toEqual([4, 4]);
  expect(plan.candidates.map((edge) => edge.frequency.estimated)).toEqual([4, 1]);
  expect(plan.candidates[0]!.target).toBe(leaf);
});

it("continues an initial trip through a recursive component larger than the repeat budget", () => {
  const identities = Array.from({ length: 10 }, (_, index) => ids.next("cycle" + index));
  const leaf = identity("leaf");
  const cycle = identities.map((id, index) => {
    const b = new IrFunctionBuilder(id, [i32]);
    const input = b.addParam("value", i32);
    b.openBlock();
    const next = take(identities[(index + 1) % identities.length]!, b, input);
    const value = index === 9 ? take(leaf, b, next) : next;
    b.terminate({ kind: "return", values: [value] });
    return b.finish();
  });
  const b = new IrFunctionBuilder(ids.next("entry"), [i32]);
  const input = b.addParam("value", i32);
  b.openBlock();
  const result = take(cycle[0]!, b, input);
  b.terminate({ kind: "return", values: [result] });
  const plan = preparedCallPlan([b.finish(), ...cycle, leaf]);
  expect(plan.candidates.find((edge) => edge.target === leaf)?.frequency.estimated).toBe(4);
  expect([...plan.edges.values()].filter((edge) => edge.recursive)).toHaveLength(10);
});

it("credits proven context folds without reducing the code-growth budget or activating an unmeasured edge", () => {
  const b = new IrFunctionBuilder(ids.next("predicate"), [i32]);
  const input = b.addParam("value", i32);
  b.openBlock();
  const predicate = b.emitUnary("i32.eqz", input, i32);
  b.terminate({ kind: "return", values: [predicate] });
  const target = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const unknown = c.addParam("value", i32);
  c.openBlock();
  const cold = take(target, c, unknown);
  const known = take(target, c, c.emitConst({ kind: "i32", value: 0 }, i32));
  c.terminate({ kind: "return", values: [known] });
  const plan = preparedCallPlan([c.finish(), target]);
  const at = (id: IrValueId) => plan.candidates.find((edge) => edge.call.result === id)!;
  expect(at(known).integerContext?.result).toEqual({ min: 1, max: 1 });
  expect(at(known).trialCost.integerFolds).toBe(1);
  expect(at(cold).trialCost.integerFolds).toBe(0);
  expect(at(known).trialCost.codeSize).toBe(at(cold).trialCost.codeSize);
  expect(at(known).trialCost.remainingWork).toBeLessThan(at(cold).trialCost.remainingWork);
  expect(at(known).heat).toBe(0);
  expect(plan.candidates[0]!.call.result).toBe(known);
});
