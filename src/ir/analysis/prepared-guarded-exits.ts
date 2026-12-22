// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { IR_CLOSURE_RECEIVER } from "../core/closure-invocation-callables.js";
import type {
  IrBlock,
  IrBranch,
  IrFunction,
  IrInstr,
  IrInstrCall,
  IrTerminatorBrIf,
  IrTerminatorReturn,
  IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  preparedNormalizedRead,
  type PreparedFieldAccess,
  type PreparedFieldRegion,
} from "./prepared-field-regions.js";

interface ExitRead {
  readonly instruction: IrInstrCall;
  readonly owner: IrValueId;
  readonly key: string;
  readonly isReceiver: boolean;
  readonly normalization?: { readonly check: IrInstrCall; readonly branch: Extract<IrInstr, { kind: "if" }> };
}

type Choice = { readonly terminator: IrTerminatorBrIf; readonly taken: boolean };

/** A normal exit without observable writes only after the caller has proved
 * every exact own-data read and follows these original control-flow edges.
 * Checked reads are prerequisites, not facts about ordinary Get. A failed
 * prerequisite requires the original execution at the outstanding operation. */
export interface PreparedGuardedExit {
  readonly block: IrBlock["id"];
  readonly terminator: IrTerminatorReturn;
  readonly result:
    | { readonly kind: "boolean"; readonly value: boolean }
    | { readonly kind: "values"; readonly values: readonly IrValueId[] };
  readonly reads: readonly ExitRead[];
  readonly branches: readonly Choice[];
}

type Bit = "raw-false" | "raw-true" | "boxed-false" | "boxed-true";
type Path = {
  readonly reads: readonly ExitRead[];
  readonly branches: readonly Choice[];
  readonly bits: ReadonlyMap<IrValueId, Bit>;
};

const raw = (value: boolean): Bit => (value ? "raw-true" : "raw-false");
const boxed = (value: boolean): Bit => (value ? "boxed-true" : "boxed-false");
const rawValue = (bit?: Bit) => (bit === "raw-true" ? true : bit === "raw-false" ? false : undefined);
const boxedValue = (bit?: Bit) => (bit === "boxed-true" ? true : bit === "boxed-false" ? false : undefined);
const pureBinary = new Set([
  "i32.eq",
  "i32.ne",
  "i32.lt_s",
  "i32.lt_u",
  "i32.le_s",
  "i32.le_u",
  "i32.gt_s",
  "i32.gt_u",
  "i32.ge_s",
  "i32.ge_u",
  "i32.add",
  "i32.sub",
  "i32.mul",
  "i32.and",
  "i32.or",
  "i32.xor",
]);
const maxGuardSites = 32;

function pure(op: IrInstr) {
  switch (op.kind) {
    case "const":
    case "string.const":
    case "coerce.to_externref":
    case "select":
      return true;
    case "binary":
      return pureBinary.has(op.op);
    case "unary":
      return op.op === "i32.eqz" || op.op === "ref.is_null";
    case "intrinsic":
      return (
        !op.provider &&
        op.version === 1 &&
        (op.id === "js.value.strict_eq" ||
          op.id === "js.value.to_boolean" ||
          op.id === "js.boolean.box" ||
          op.id === "js.value.undefined")
      );
    default:
      return false;
  }
}

function knownBit(
  op: IrInstr,
  bits: ReadonlyMap<IrValueId, Bit>,
  types: ReadonlyMap<IrValueId, IrType>,
): Bit | undefined {
  if (op.kind === "const") {
    if (op.value.kind === "bool") return raw(op.value.value);
    if (op.value.kind === "i32") return raw((op.value.value | 0) !== 0);
  }
  if (op.kind === "coerce.to_externref") {
    const input = types.get(op.value);
    const bit = boxedValue(bits.get(op.value));
    if (input?.kind === "val" && input.val.kind === "externref" && bit !== undefined) return boxed(bit);
  }
  if (op.kind === "unary" && op.op === "i32.eqz") {
    const bit = rawValue(bits.get(op.rand));
    if (bit !== undefined) return raw(!bit);
  }
  if (op.kind === "intrinsic" && op.args.length === 1) {
    const input = bits.get(op.args[0]!);
    if (op.id === "js.boolean.box") {
      const bit = rawValue(input);
      if (bit !== undefined) return boxed(bit);
    }
    if (op.id === "js.value.to_boolean") {
      const bit = boxedValue(input);
      if (bit !== undefined) return raw(bit);
    }
  }
}

// Decline conflicting incoming histories: an arbitrary predecessor or loop
// iteration cannot inherit a different path's authenticated reads or decisions.
function samePath(a: Path, b: Path): boolean {
  return (
    a.reads.length === b.reads.length &&
    a.branches.length === b.branches.length &&
    a.bits.size === b.bits.size &&
    a.reads.every((read, i) => {
      const other = b.reads[i]!;
      return (
        read.instruction === other.instruction &&
        read.owner === other.owner &&
        read.key === other.key &&
        read.normalization?.check === other.normalization?.check &&
        read.normalization?.branch === other.normalization?.branch
      );
    }) &&
    a.branches.every(
      ({ terminator, taken }, i) => b.branches[i]!.terminator === terminator && b.branches[i]!.taken === taken,
    ) &&
    [...a.bits].every(([id, bit]) => b.bits.get(id) === bit)
  );
}

export function preparedGuardedExits(
  fn: IrFunction,
  regions: readonly PreparedFieldRegion[],
  types: ReadonlyMap<IrValueId, IrType>,
): readonly PreparedGuardedExit[] {
  const entry = fn.blocks[0];
  if (!entry || fn.asyncPlan || (fn.funcKind && fn.funcKind !== "regular")) return [];
  const receiver = entry.instrs[0];
  const receiverRead =
    receiver?.kind === "call" &&
    receiver.args.length === 0 &&
    receiver.target.binding.kind === "intrinsic" &&
    receiver.target.binding.symbol === IR_CLOSURE_RECEIVER
      ? receiver
      : undefined;
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  const sites = new Map<IrBlock["id"], Map<IrInstrCall, PreparedFieldAccess>>();
  for (const region of regions) {
    const reads = sites.get(region.block) ?? new Map<IrInstrCall, PreparedFieldAccess>();
    for (const access of region.accesses)
      if (access.kind === "read" && !access.requireCopyHit) reads.set(access.instruction, access);
    if (reads.size) sites.set(region.block, reads);
  }
  const incoming = new Map<IrBlock["id"], Path | null>([[entry.id, { reads: [], branches: [], bits: new Map() }]]);
  const pending = new Set([entry.id]);
  const exits = new Map<IrBlock["id"], PreparedGuardedExit>();
  function enqueue(branch: IrBranch, path: Path | null) {
    const block = blocks.get(branch.target);
    if (!block) return;
    const prior = incoming.get(block.id);
    if (prior === null) return;
    let next = path;
    if (next && block.blockArgs.length !== branch.args.length) next = null;
    if (next && block.blockArgs.length) {
      const bits = new Map(next.bits);
      for (const [i, id] of block.blockArgs.entries()) {
        const bit = next.bits.get(branch.args[i]!);
        if (bit === undefined) bits.delete(id);
        else bits.set(id, bit);
      }
      next = { ...next, bits };
    }
    if (prior && next && samePath(prior, next)) return;
    incoming.set(block.id, prior ? null : next);
    pending.add(block.id);
  }
  while (pending.size) {
    const id = pending.values().next().value!;
    pending.delete(id);
    const block = blocks.get(id)!;
    let path = incoming.get(id) ?? null;
    if (path) {
      const bits = new Map(path.bits);
      const reads = [...path.reads];
      const indexed = sites.get(id);
      for (let i = 0; i < block.instrs.length; i++) {
        const op = block.instrs[i]!;
        if (op === receiverRead && block === entry && i === 0) continue;
        const normalization = op.kind === "call" && indexed ? preparedNormalizedRead(block.instrs, i) : undefined;
        const access = normalization
          ? indexed?.get(normalization.read)
          : op.kind === "call"
            ? indexed?.get(op)
            : undefined;
        if (access && reads.length < maxGuardSites) {
          reads.push({
            instruction: access.instruction,
            owner: access.owner,
            key: access.key,
            isReceiver: access.owner === receiverRead?.result,
            ...(normalization && { normalization: { check: normalization.check, branch: normalization.branch } }),
          });
          if (normalization) i += 2;
        } else if (pure(op)) {
          const bit = knownBit(op, bits, types);
          if (op.result != null && bit !== undefined) bits.set(op.result, bit);
        } else {
          path = null;
          break;
        }
      }
      if (path) path = { ...path, bits, reads };
    }
    const term = block.terminator;
    if (term.kind === "return") {
      if (!path) {
        exits.delete(id);
        continue;
      }
      const bit = term.values.length === 1 ? path.bits.get(term.values[0]!) : undefined;
      const type = fn.resultTypes[0];
      const literal =
        type?.kind === "val" && type.val.kind === "i32" && type.val.boolean ? rawValue(bit) : boxedValue(bit);
      exits.set(id, {
        block: id,
        terminator: term,
        reads: path.reads,
        branches: path.branches,
        result: literal === undefined ? { kind: "values", values: term.values } : { kind: "boolean", value: literal },
      });
    } else if (term.kind === "br") {
      enqueue(term.branch, path);
    } else if (term.kind === "br_if") {
      const bit = rawValue(path?.bits.get(term.condition));
      if (bit !== undefined) enqueue(bit ? term.ifTrue : term.ifFalse, path);
      else if (
        term.ifTrue.target === term.ifFalse.target &&
        term.ifTrue.args.every((v, i) => term.ifFalse.args[i] === v) &&
        term.ifTrue.args.length === term.ifFalse.args.length
      )
        enqueue(term.ifTrue, path);
      else
        for (const taken of [true, false]) {
          const guarded =
            path && path.branches.length < maxGuardSites
              ? { ...path, branches: [...path.branches, { terminator: term, taken }] }
              : null;
          enqueue(taken ? term.ifTrue : term.ifFalse, guarded);
        }
    }
  }
  return [...exits.values()];
}
