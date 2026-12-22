// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IR_CLOSURE_ARGUMENTS, IR_CLOSURE_BOUND } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import { readSlot, writeSlot, VALUE } from "./dynamic-index-loop.js";
import { argumentOf, closureCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";

/** §10.4.1.2. A bound target always predates its wrapper. Walk that finite chain
 * without calling user code. IsConstructor only needs the final target, and (#8470) `super(…)` no newTarget, which is
 * never the bound function there. */
export function unwrapConstructor(
  b: FunctionOperationBuilders,
  instr: IrInstr,
  fn: IrValueId,
  call?: { list: IrValueId; newTarget?: IrValueId },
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
    more = b.fresh();
  const record = b.fresh();
  const next = argumentOf(b, record, 0);
  body.push(
    closureCall(IR_CLOSURE_BOUND, [target.current], record),
    ...next.instrs,
    writeSlot(target.slot, next.value),
  );
  /** The newTarget, which becomes a bound function's target where it is that function. */
  const substituted = (newTarget: IrValueId): IrValueId => {
    const nt = state("bound newTarget", newTarget);
    const [same, updated] = [b.fresh(), b.fresh()];
    body.push(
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
    return nt.final;
  };
  let args;
  if (call) {
    const list = state("bound arguments", call.list);
    const [start, combined] = [b.fresh(), b.fresh()];
    body.push(
      numberConst(2, start),
      closureCall(IR_CLOSURE_ARGUMENTS, [record, start, list.current], combined),
      writeSlot(list.slot, combined),
    );
    const { newTarget } = call;
    args = { list: list.final, newTarget: newTarget === undefined ? undefined : substituted(newTarget) };
  }
  const loop: IrInstr = {
    kind: "while.loop",
    cond: [
      readSlot(target.slot, probe, CARRIER),
      closureCall(IR_CLOSURE_BOUND, [probe], candidate),
      { kind: "unary", op: "ref.is_null", rand: candidate, result: absent, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: absent, result: more, resultType: BOOLEAN },
    ],
    condValue: more,
    body,
    result: null,
    resultType: null,
  };
  return { instrs: [...init, loop, ...done], target: target.final, args };
}
