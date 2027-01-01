// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the rows that compute a value or call do to what `local-reference-facts.ts` knows, and which reads that saves. */
import { atPosition } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { FunctionFacts, ListWalk } from "./function-references.js";
import type { OpName } from "./reference-analysis.js";
import type { OperandEffect } from "./reference-operands.js";
import {
  fact,
  forgetMutable,
  newValue,
  nullableReference,
  type Proof,
  prove,
  reference,
  rememberField,
  type State,
  type Value,
} from "./reference-proofs.js";

export const isRead = (op: OpName | undefined) => op === "local.get" || op === "global.get";
const isPush = (op: OpName | undefined) => isRead(op) || op === "i32.const" || op === "object.null";

/** What a row does to the state, and to the top of the stack. */
export interface Transfer {
  readonly state: State | undefined;
  readonly value?: Value;
  /** The instruction in its place. */
  readonly output?: NeutralInstr;
  readonly signatureEffect?: OperandEffect;
}

/** The row takes the reference `top`, which traps unless it is an object. */
function proveObject(state: State, top: Value | undefined): Proof | undefined {
  const known = top && fact(state, top);
  if (top && known?.nonNull !== true) prove(state, top, { ...known, nonNull: true });
  return known;
}

/** A read of a field, whose value another read may have left in a local. */
function readField(ctx: FunctionFacts, row: number, state: State, top: Value | undefined, walk: ListWalk): Transfer {
  const { emit, producers, savedField } = ctx;
  const { code, fieldAt } = ctx.analysis;
  const owner = proveObject(state, top);
  const index = code.word(row, 1);
  const field = fieldAt(code.word(row, 0), index);
  const fresh = reference(field?.type);
  if (!top || !fresh || !field) return { state, value: fresh };
  const read = () => ({ walk, position: walk.out.length, type: field.type });
  const cell = state.fields.get(top)?.get(index);
  if (!cell) {
    if (rememberField(state, top, index, fresh, field.mutable !== false) && emit && nullableReference(field.type))
      producers.set(fresh, read());
    return { state, value: fresh };
  }
  const saved = emit && owner?.nonNull === true ? savedField(state, cell.value, field.type) : undefined;
  if (saved !== undefined) {
    // Keep a call, cast or tee on the owner.
    if (row > walk.from && isRead(code.name(row - 1)) && walk.out.at(-1) === row - 1) walk.out.pop();
    else walk.out.push({ op: "drop" });
    return { state, value: cell.value, output: { op: "local.get", index: saved } };
  }
  if (!emit || !nullableReference(field.type) || producers.has(cell.value)) return { state, value: cell.value };
  // The stored value can already be known on paths that
  // skip this read. Only a fresh field token may certify
  // the execution of this particular scratch producer.
  const value = newValue(fact(state, cell.value));
  rememberField(state, top, index, value, cell.mutable);
  producers.set(value, read());
  return { state, value };
}

/** A store of `top` into a field. Its operands are not read from the locals again: they may be overwritten since. */
function writeField(ctx: FunctionFacts, row: number, state: State, top: Value | undefined, owner: Value | undefined) {
  const { code, fieldAt, canWrite, writesReference } = ctx.analysis;
  const write = { type: code.word(row, 0), field: code.word(row, 1) };
  if (!writesReference(write.type, write.field)) return;
  forgetMutable(state, (other, slot) => canWrite(state, write, other, slot));
  const field = fieldAt(write.type, write.field);
  if (owner && top && field?.mutable && reference(field.type)) rememberField(state, owner, write.field, top, true);
}

function call(ctx: FunctionFacts, row: number, state: State, top: Value | undefined, walk: ListWalk): Transfer {
  const { mod, code, signatures, canWrite, graph, results } = ctx.analysis;
  const target = physicalFunctionIndex(mod, code.word(row, 0));
  let signatureEffect: OperandEffect | undefined;
  if (walk.operands) {
    if (!ctx.emit) ctx.argumentsAt(ctx.followed.sites.get(row), walk.operands, state);
    const callee = signatures[target];
    if (callee) signatureEffect = [callee.params.length, callee.results.length];
  }
  // Only the pure consumer changes. Leave a producing call, its cleanup
  // and any exception edge exactly where they were.
  if (ctx.emit && top && target === graph.truth?.check && code.name(row) === "call") {
    const { type, nonNull } = fact(state, top);
    if (nonNull && type === graph.truth.type) {
      const pos = code.position(row);
      walk.out.push(atPosition<NeutralInstr>({ op: "object.as", type, proven: true }, pos));
      return { state, signatureEffect, output: atPosition<NeutralInstr>({ op: "record.get", type, field: 0 }, pos) };
    }
  }
  const written = graph.structWrites[target];
  if (written === null) forgetMutable(state);
  else if (written)
    forgetMutable(state, (owner, slot) => {
      for (const write of written) if (canWrite(state, write, owner, slot)) return true;
      return false;
    });
  const proof = results[target];
  if (code.name(row) === "call") return { state, value: proof && newValue(proof), signatureEffect };
  ctx.result(proof);
  return { state: undefined, signatureEffect };
}

/** What a row does that computes a value or calls. Branches and the joins at their labels stay in the walk. */
export function transferReference(
  ctx: FunctionFacts,
  row: number,
  state: State,
  top: Value | undefined,
  walk: ListWalk,
): Transfer {
  const { code, definition, narrow, globals } = ctx.analysis;
  const { localType, local } = ctx;
  const op = code.name(row);
  switch (op) {
    case "local.get":
      return { state, value: local(state, code.word(row, 0)) };
    case "local.set":
    case "local.tee": {
      const index = code.word(row, 0);
      const type = reference(localType(index));
      const value = type && (top ?? type);
      if (value) {
        value.local = index;
        state.locals.set(index, value);
      } else state.locals.delete(index);
      return { state, value: op === "local.tee" ? value : undefined };
    }
    case "global.get": {
      const proof = globals[code.word(row, 0)];
      return { state, value: proof && newValue(proof) };
    }
    case "object.null":
    case "value.null":
    case "function.null":
      return { state, value: newValue({ nonNull: false }) };
    case "record.new":
    case "sequence.new":
    case "sequence.new_fixed":
    case "sequence.new_default": {
      const type = code.word(row, 0);
      const made = op === "record.new" && walk.operands ? definition(type) : undefined;
      const signatureEffect: OperandEffect | undefined = made?.kind === "struct" ? [made.fields.length, 1] : undefined;
      return { state, value: newValue({ nonNull: true, type }), signatureEffect };
    }
    case "integer.box":
      return { state, value: newValue({ nonNull: true, type: SMALL_INTEGER }) };
    case "function.value":
      return { state, value: newValue({ nonNull: true }) };
    case "object.as":
    case "object.non_null": {
      const old = top && fact(state, top);
      const proof = {
        ...old,
        nonNull: code.isMarked(row, "nullable") ? old?.nonNull : true,
        type: op === "object.non_null" ? old?.type : narrow(old?.type, code.word(row, 0)),
      };
      if (top) prove(state, top, proof);
      return { state, value: top ?? newValue(proof) };
    }
    case "record.get":
      return readField(ctx, row, state, top, walk);
    case "sequence.length":
    case "integer.unbox":
      proveObject(state, top);
      return { state };
    case "record.set":
    case "sequence.get":
    case "sequence.get_unsigned": {
      const receiver = walk.operands?.at(-2);
      if (op === "record.set") writeField(ctx, row, state, top, receiver);
      proveObject(state, receiver ?? pushedBefore(ctx, row, state, walk));
      const type = op === "sequence.get" ? definition(code.word(row, 0)) : undefined;
      return { state, value: type?.kind === "array" ? reference(type.element) : undefined };
    }
    case "call_indirect":
    case "function.call":
      forgetMutable(state);
      return { state };
    case "call":
    case "return_call":
      return call(ctx, row, state, top, walk);
  }
  return { state };
}

/**
 * The owner that two rows before `row` read from a local. Without a tracked operand, this adjacent pattern suffices only
 * for non-nullness: the last push cannot reassign the owner.
 */
function pushedBefore({ analysis: { code }, local }: FunctionFacts, row: number, state: State, { from }: ListWalk) {
  if (row - 2 < from || !isPush(code.name(row - 1))) return undefined;
  const source = code.name(row - 2);
  return source === "local.get" || source === "local.tee" ? local(state, code.word(row - 2, 0)) : undefined;
}
