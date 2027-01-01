// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10864) A function value is a slot here. Group equal, effect-free returns within each
// signature so dispatch can test a whole family without reading the function table.
import { slotTest } from "./emit.js";
import { rewriteChildren } from "../../wasm/model/instruction-walk.js";
import type { InvocationContextSlots } from "../../wasm/model/module-records.js";
import type { NeutralInstr as Op } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { DeclaredTypes } from "./declared-types.js";

type Program = PhysicalModuleStorage<Op> & { invocationContext?: InvocationContextSlots };
type Range = { first: number; count: number; missing: boolean };
type Groups = Map<number, Range[]>;

function resultOf(program: Program, index: number, missing: number) {
  const body = program.functions[index]!.body;
  if (body.length !== 1 && !(body.length === 2 && body[1]!.op === "return")) return;
  let value = body[0]!;
  if (value.op === "local.get" && value.index === 1) return "identity";
  if (value.op === "call") {
    const helper = program.functions[physicalFunctionIndex(program, value.funcIdx)]!;
    if (helper.body.length !== 1) return;
    value = helper.body[0]!;
  }
  if (value.op === "global.get" && value.index === missing) return "missing";
}

/** Table layout and dispatcher code depend on the same small part of the invocation contract. */
export function methodInputs(program: Program) {
  const slots = program.invocationContext;
  const methods = slots?.sourceMethods;
  if (!methods || program.globals[methods.undefinedGlobal]?.mutable !== false) return;
  const dispatchers = methods.dispatchers
    .filter((d) => d.arity === 2)
    .map((d) => physicalFunctionIndex(program, d.handle));
  if (dispatchers.length) return { dispatchers, missing: methods.undefinedGlobal, extras: slots.globals[2] };
}

export function groupMethodResults(program: Program, types: DeclaredTypes) {
  const inputs = methodInputs(program);
  if (!inputs) return;
  const groups: Groups = new Map();
  const order = (number: number, indices: number[], first: number) => {
    const type = program.functions[indices[0]!]!.typeIdx;
    const { params, results } = types.signature(type);
    if (
      params.length < 2 ||
      (params[0]?.kind !== "ref" && params[0]?.kind !== "ref_null") ||
      !types.isValue(params[1]!) ||
      results.length !== 1 ||
      !types.isValue(results[0]!)
    )
      return indices;
    const parts: Record<"identity" | "missing" | "other", number[]> = { identity: [], missing: [], other: [] };
    for (const i of indices) parts[resultOf(program, i, inputs.missing) ?? "other"].push(i);
    const { identity, missing, other } = parts;
    if (other.length === indices.length) return indices;

    groups.set(
      number,
      [
        { first, count: identity.length, missing: false },
        { first: first + identity.length, count: missing.length, missing: true },
      ].filter((r) => r.count),
    );
    return [...identity, ...missing, ...other];
  };
  const visit = (ops: Op[]): Op[] => {
    const invoke = ops.at(-1);
    if (invoke?.op !== "function.call") return ops.map((op) => rewriteChildren(op, visit));
    const selected = groups.get(types.range(invoke.type).first);
    return selected ? directMethodResults(ops, selected, inputs) : ops;
  };
  return {
    order,
    bodies: () =>
      groups.size
        ? new Map(inputs.dispatchers.map((index) => [index, visit(program.functions[index]!.body)]))
        : undefined,
  };
}

type Inputs = NonNullable<ReturnType<typeof methodInputs>>;

/** Invocation lifting may spill the checked function around context operands. The
 * last reload must be the same slot. A global vector has no lifted extras operand. */
function passesTarget(save: Op | undefined, tail: Op[], extras: number) {
  const [spill, ...loads] = tail;
  if (save?.op === "global.set") {
    if (save.index !== extras) return false;
    if (!tail.length) return true;
  } else if (save?.op !== "local.set") return false;
  const reload = loads.pop();
  if (spill?.op !== "local.set" || reload?.op !== "local.get" || spill.index !== reload.index) return false;
  if (save.op === "global.set") return loads.length === 1 && loads[0]?.op === "local.get";
  const vector = loads.at(-1);
  return (
    loads.length >= 1 &&
    loads.length <= 3 &&
    loads.every((op) => op.op === "local.get") &&
    vector?.op === "local.get" &&
    vector.index === save.index
  );
}

// Keep the dispatcher boundary around both paths. Only the private argument
// vector and the call go away. Preserve the self cast even on a hit.
export function directMethodResults(ops: Op[], groups: Range[], plan: Inputs) {
  const invoke = ops.at(-1);
  if (invoke?.op !== "function.call") return ops;
  const start = ops.findIndex((op) => op.op === "sequence.new_fixed") - 2;
  if (start < 0) return ops;
  const slow = ops.slice(start);
  const [size, extra, array, vector, save, self, cast, arg, code, check, ...rest] = slow;
  if (
    size?.op !== "i32.const" ||
    size.value !== 1 ||
    extra?.op !== "local.get" ||
    array?.op !== "sequence.new_fixed" ||
    array.length !== 1 ||
    vector?.op !== "record.new" ||
    self?.op !== "local.get" ||
    cast?.op !== "object.as" ||
    arg?.op !== "local.get" ||
    code?.op !== "local.get" ||
    check?.op !== "object.as" ||
    check.type !== invoke.type
  )
    return ops;
  if (
    !passesTarget(save, rest.slice(0, -1), plan.extras) ||
    (save?.op === "local.set" && [self, arg, code].some((op) => op.index === save.index))
  )
    return ops;
  let branch = slow;
  for (const entry of groups) {
    branch = [
      code,
      ...slotTest(entry.first, entry.count),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "eqref" } },
        then: [self, cast, { op: "drop" }, entry.missing ? { op: "global.get", index: plan.missing } : arg],
        else: branch,
      },
    ];
  }
  return [...ops.slice(0, start), ...branch];
}
