// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IR_CLOSURE_ARGUMENTS, IR_CLOSURE_BOUND } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import { readSlot, writeSlot, VALUE } from "./dynamic-index-loop.js";
import { argumentOf, closureCall, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst } from "./dynamic-value-types.js";
import { wrapsFunction } from "./prototype-chain-links.js";

/** Whether the function object `fn` is a bound one. */
const isBound =
  (b: FunctionOperationBuilders, fn: IrValueId): Arm =>
  (r) => {
    const [record, absent] = [b.fresh(), b.fresh()];
    return [
      closureCall(IR_CLOSURE_BOUND, [fn], record),
      { kind: "unary", op: "ref.is_null", rand: record, result: absent, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: absent, result: r, resultType: BOOLEAN },
    ];
  };

/** The function that the bound function `fn` binds, and the `record` of its bind. */
function boundTarget(b: FunctionOperationBuilders, fn: IrValueId) {
  const record = b.fresh();
  const target = argumentOf(b, record, 0);
  return { record, target: target.value, instrs: [closureCall(IR_CLOSURE_BOUND, [fn], record), ...target.instrs] };
}

/** The loop that runs `body` while `more` answers true. */
const loopWhile = (more: IrValueId, cond: IrInstr[], body: IrInstr[]): IrInstr => ({
  kind: "while.loop",
  cond,
  condValue: more,
  body,
  result: null,
  resultType: null,
});

/**
 * (#9676) What decides whether the function object `fn` has a [[Construct]]: the target of its binds and, where the
 * program holds proxies, of the proxies among them (§10.5.14), in any order.
 */
export function constructorBase(b: FunctionOperationBuilders, instr: IrInstr, fn: IrValueId) {
  if (!b.admitted.includes("proxy")) return unwrapBound(b, instr, fn);
  const slot = b.slot("constructor base", VALUE);
  const [probe, isProxy, more, wrapper, proxied, next, base] = Array.from({ length: 7 }, b.fresh);
  const ofProxy: Arm = (r) => [realmCall("js.object.proxy-target", [wrapper], r)];
  const ofBound: Arm = (r) => {
    const { instrs, target } = boundTarget(b, wrapper);
    return [...instrs, carried(target, r)];
  };
  const wraps = [
    readSlot(slot, probe, CARRIER),
    ...wrapsFunction(b, probe, isProxy),
    b.branch(isProxy, (r) => [booleanConst(true, r)], isBound(b, probe), more, BOOLEAN),
  ];
  const unwrap = [
    readSlot(slot, wrapper, CARRIER),
    ...wrapsFunction(b, wrapper, proxied),
    b.branch(proxied, ofProxy, ofBound, next, CARRIER),
    writeSlot(slot, next),
  ];
  return { instrs: [writeSlot(slot, fn), loopWhile(more, wraps, unwrap), readSlot(slot, base, CARRIER)], target: base };
}

/**
 * The function `fn` binds, through any number of binds (§10.4.1.2), or `fn` itself. A bound target always predates its
 * wrapper, so the chain is finite. With `call`, the arguments and `new.target` of a [[Construct]] walk along;
 * `unwraps` ends the walk at a bound function for which it answers false.
 */
export function unwrapBound(
  b: FunctionOperationBuilders,
  instr: IrInstr,
  fn: IrValueId,
  { call, unwraps }: { call?: { list: IrValueId; newTarget: IrValueId }; unwraps?: (bound: IrValueId) => Arm } = {},
) {
  const init: IrInstr[] = [],
    body: IrInstr[] = [],
    done: IrInstr[] = [];
  function state(name: string, initial: IrValueId) {
    const slot = b.slot(name, VALUE),
      current = b.fresh(),
      final = b.fresh();
    init.push(writeSlot(slot, initial));
    body.push(readSlot(slot, current, CARRIER));
    done.push(readSlot(slot, final, CARRIER));
    return { slot, current, final };
  }
  const target = state("bound target", fn);
  const [probe, bound] = [b.fresh(), b.fresh()];
  const more = unwraps ? b.fresh() : bound;
  const next = boundTarget(b, target.current);
  body.push(...next.instrs, writeSlot(target.slot, next.target));
  let args;
  if (call) {
    const list = state("bound arguments", call.list);
    const nt = state("bound newTarget", call.newTarget);
    const [start, combined, same, updated] = Array.from({ length: 4 }, b.fresh);
    body.push(
      numberConst(2, start),
      closureCall(IR_CLOSURE_ARGUMENTS, [next.record, start, list.current], combined),
      writeSlot(list.slot, combined),
      b.intrinsic(instr, "js.value.strict_eq", [nt.current, target.current], same),
      b.branch(
        same,
        (r) => [carried(next.target, r)],
        (r) => [carried(nt.current, r)],
        updated,
        CARRIER,
      ),
      writeSlot(nt.slot, updated),
    );
    args = { list: list.final, newTarget: nt.final };
  }
  const wraps = [
    readSlot(target.slot, probe, CARRIER),
    ...isBound(b, probe)(bound),
    ...(unwraps ? [b.branch(bound, unwraps(probe), (r) => [booleanConst(false, r)], more, BOOLEAN)] : []),
  ];
  return { instrs: [...init, loopWhile(more, wraps, body), ...done], target: target.final, args };
}
