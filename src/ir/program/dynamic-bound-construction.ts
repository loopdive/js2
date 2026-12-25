// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IR_CLOSURE_ARGUMENTS, IR_CLOSURE_BOUND } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import { readSlot, writeSlot, VALUE } from "./dynamic-index-loop.js";
import { argumentOf, closureCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst } from "./dynamic-value-types.js";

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
  const probe = b.fresh(),
    candidate = b.fresh(),
    absent = b.fresh(),
    bound = b.fresh(),
    more = unwraps ? b.fresh() : bound;
  const record = b.fresh();
  const next = argumentOf(b, record, 0);
  body.push(
    closureCall(IR_CLOSURE_BOUND, [target.current], record),
    ...next.instrs,
    writeSlot(target.slot, next.value),
  );
  let args;
  if (call) {
    const list = state("bound arguments", call.list);
    const nt = state("bound newTarget", call.newTarget);
    const [start, combined, same, updated] = Array.from({ length: 4 }, b.fresh);
    body.push(
      numberConst(2, start),
      closureCall(IR_CLOSURE_ARGUMENTS, [record, start, list.current], combined),
      writeSlot(list.slot, combined),
      b.intrinsic(instr, "js.value.strict_eq", [nt.current, target.current], same),
      b.branch(
        same,
        (r) => [carried(next.value, r)],
        (r) => [carried(nt.current, r)],
        updated,
        CARRIER,
      ),
      writeSlot(nt.slot, updated),
    );
    args = { list: list.final, newTarget: nt.final };
  }
  const loop: IrInstr = {
    kind: "while.loop",
    cond: [
      readSlot(target.slot, probe, CARRIER),
      closureCall(IR_CLOSURE_BOUND, [probe], candidate),
      { kind: "unary", op: "ref.is_null", rand: candidate, result: absent, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: absent, result: bound, resultType: BOOLEAN },
      ...(unwraps ? [b.branch(bound, unwraps(probe), (r) => [booleanConst(false, r)], more, BOOLEAN)] : []),
    ],
    condValue: more,
    body,
    result: null,
    resultType: null,
  };
  return { instrs: [...init, loop, ...done], target: target.final, args };
}
