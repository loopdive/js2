// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { IR_CLOSURE_RECEIVER } from "../core/closure-invocation-callables.js";
import type { IrBlockId, IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { blockSuccessors, rawPredecessorCounts } from "./dominance.js";

export interface PreparedFieldAccess {
  readonly instruction: IrInstrCall;
  readonly owner: IrValueId;
  readonly key: string;
  readonly kind: "read" | "write";
  /** Prior live cell, never proof of writability by itself. */
  readonly reuseDescriptor: boolean;
  readonly reuseValue?: IrValueId;
  /** A batch contributes only on the else edge of its exact miss test. */
  readonly success?: Extract<IrInstr, { kind: "if" | "if.stmt" }>;
  readonly requireCopyHit: boolean;
  /** Caller SSA value after this access on its checked data path. */
  readonly currentValue?: IrValueId;
}

/** All properties are conditional on live, ordinary own data checks.
 * Every store also requires writability. Test each owner only when its SSA
 * definition has executed. On any failure resume at the outstanding access;
 * never replay a preceding store or enter a later region with stale facts. */
export interface PreparedFieldRegion {
  readonly block: IrBlockId;
  readonly start: number;
  readonly end: number;
  readonly accesses: readonly PreparedFieldAccess[];
  readonly sharedReceiverChecks: number;
  readonly descriptorReuses: number;
  readonly valueReuses: number;
}

interface FieldTransfer {
  readonly owner: IrValueId;
  readonly before: readonly PreparedFieldAccess[];
  /** The already evaluated method is a live data read on this edge.
   * It may be inherited. A getter returning the same target proves nothing. */
  readonly methodLookup?: PreparedFieldAccess;
}

export interface PreparedFieldCarry extends FieldTransfer {
  readonly prefix: readonly PreparedFieldAccess[];
  /** A single receiver check may cover the two segments only on the
   * authenticated, effect-free transfer edge with the identical receiver. */
  readonly sharedKeys: readonly string[];
  /** Exact same receiver and key, conditional on every listed access and
   * method resolution taking its checked data path. */
  readonly sharedFields: readonly {
    readonly source: PreparedFieldAccess;
    readonly use: PreparedFieldAccess;
    readonly value?: IrValueId;
  }[];
}

function named<S extends string>(
  i: IrInstr | undefined,
  name: S,
): i is IrInstrCall & { target: { binding: { kind: "intrinsic"; symbol: S } } } {
  return i?.kind === "call" && i.target.binding.kind === "intrinsic" && i.target.binding.symbol === name;
}

/** Successful arm of lowerArrayTailRead, after dynamic legalization. The
 * intrinsic checks the ordinary receiver, its own array field, live length
 * and last own data element. A null result is a miss, including JS null.
 * The miss arm may have arbitrary effects and stays in the original method. */
export function preparedArrayTailRead(fn: IrFunction) {
  const block = fn.blocks[0];
  if (
    !block ||
    fn.blocks.length !== 1 ||
    fn.params.length !== 1 ||
    fn.params[0]?.type.kind !== "closure" ||
    fn.asyncPlan ||
    (fn.funcKind && fn.funcKind !== "regular")
  )
    return;
  const ops = block.instrs;
  const [receiver, owner, key, literal, probe, miss, branch] = ops;
  if (
    ops.length !== 7 ||
    !named(receiver, IR_CLOSURE_RECEIVER) ||
    receiver.args.length !== 0 ||
    owner?.kind !== "coerce.to_externref" ||
    owner.value !== receiver.result ||
    key?.kind !== "string.const" ||
    literal?.kind !== "coerce.to_externref" ||
    literal.value !== key.result ||
    !named(probe, "js.object.try-array-tail-read") ||
    probe.args.length !== 2 ||
    probe.args[0] !== owner.result ||
    probe.args[1] !== literal.result ||
    miss?.kind !== "unary" ||
    miss.op !== "ref.is_null" ||
    miss.rand !== probe.result ||
    branch?.kind !== "if" ||
    branch.cond !== miss.result ||
    branch.else.length !== 1
  )
    return;
  const result = branch.else[0];
  const exit = block.terminator;
  if (
    result?.kind !== "coerce.to_externref" ||
    result.value !== probe.result ||
    result.result !== branch.elseValue ||
    exit.kind !== "return" ||
    exit.values.length !== 1 ||
    exit.values[0] !== branch.result
  )
    return;
  return { key: key.value, probe, branch };
}

function transparent(op: IrInstr) {
  switch (op.kind) {
    case "const":
    case "string.const":
    case "coerce.to_externref":
    case "binary":
    case "unary":
    case "slot.read":
    case "slot.write":
    case "select":
      return true;
    case "intrinsic":
      return (
        !op.provider &&
        (op.id === "js.value.undefined" ||
          op.id === "js.value.to_boolean" ||
          op.id === "js.value.strict_eq" ||
          op.id === "js.boolean.box" ||
          op.id === "js.number.box")
      );
    default:
      return false;
  }
}

// Treat the standard normalization diamond as part of the Get only on
// its exact ordinary arm. The diagnostic/primitive path stays untouched.
export function preparedNormalizedRead(ops: readonly IrInstr[], i: number) {
  const check = ops[i],
    arm = ops[i + 1],
    read = ops[i + 2];
  if (
    !named(check, "js.object.is-ordinary-carrier") ||
    check.args.length !== 1 ||
    arm?.kind !== "if" ||
    arm.cond !== check.result ||
    arm.then.length !== 1 ||
    !named(read, "js.object.get") ||
    read.args.length !== 3
  )
    return;
  const alias = arm.then[0]!;
  if (
    alias.kind !== "coerce.to_externref" ||
    alias.value !== check.args[0] ||
    alias.result !== arm.thenValue ||
    arm.result !== read.args[0] ||
    check.args[0] !== read.args[2]
  )
    return;
  return { check, branch: arm, read };
}

function dataBatch(ops: readonly IrInstr[], i: number) {
  const call = ops[i],
    missed = ops[i + 1],
    success = ops[i + 2];
  if (
    call?.kind !== "call" ||
    call.result == null ||
    missed?.kind !== "unary" ||
    missed.rand !== call.result ||
    (success?.kind !== "if" && success?.kind !== "if.stmt") ||
    success.cond !== missed.result
  )
    return;
  if (named(call, "js.object.try-copy-four-own-data")) {
    if (call.args.length !== 9 || missed.op !== "i32.eqz" || success.kind !== "if.stmt" || success.else.length) return;
    return { call, success, kind: "copy-four" as const };
  }
  if (missed.op !== "ref.is_null" || success.kind !== "if" || success.else.length !== 1) return;
  const value = success.else[0]!;
  if (value.kind !== "coerce.to_externref" || value.value !== call.result || value.result !== success.elseValue) return;
  if (named(call, "js.object.try-copy-own-data") && call.args.length === 3)
    return { call, success, kind: "copy" as const };
  if (named(call, "js.object.try-replace-data-pair") && call.args.length === 5)
    return { call, success, kind: "replace" as const };
}

/** This evidence belongs to a single taken edge. Even at joins/backedges
 * never make the successor unconditional. A miss or another predecessor
 * must still enter with the original checks. */
export interface PreparedFieldContinuation {
  readonly from: IrBlockId;
  readonly to: IrBlockId;
  readonly owner: IrValueId;
  readonly sharedKeys: readonly string[];
}

function connectRegions(
  fn: IrFunction,
  regions: readonly PreparedFieldRegion[],
  receiver: IrValueId | null | undefined,
) {
  const heads = new Map(regions.filter((r) => r.start === 0).map((r) => [r.block, r]));
  const tails = new Map(regions.map((r) => [r.block, r]));
  const stable = new Set(fn.params.map((p) => p.value));
  if (receiver != null) stable.add(receiver);
  const paths: PreparedFieldContinuation[] = [];
  for (const block of fn.blocks) {
    const tail = tails.get(block.id);
    if (!tail || tail.end !== block.instrs.length) continue;
    const owner = tail.accesses.at(-1)!.owner;
    if (!stable.has(owner)) continue;
    const keys = new Set(tail.accesses.filter((a) => a.owner === owner).map((a) => a.key));
    for (const to of blockSuccessors(block)) {
      const head = heads.get(to as IrBlockId);
      if (!head || head.block === fn.blocks[0]!.id || head.accesses[0]?.owner !== owner) continue;
      paths.push({
        from: block.id,
        to: head.block,
        owner,
        sharedKeys: [...new Set(head.accesses.filter((a) => a.owner === owner && keys.has(a.key)).map((a) => a.key))],
      });
    }
  }
  return paths;
}

// A candidate is local to one taken branch, not a continuation proof.
// Authenticate literal reads also inside a short-circuit arm, where there
// is no top-level region. No preceding user code may run on this arm.
function initialRead(ops: readonly IrInstr[], owner: IrValueId) {
  const [key, cast, direct] = ops;
  if (key?.kind !== "string.const" || cast?.kind !== "coerce.to_externref" || cast.value !== key.result) return;
  const normalized = preparedNormalizedRead(ops, 2)?.read;
  const read =
    normalized ??
    (named(direct, "js.object.get") && direct.args.length === 3 && direct.args[0] === owner ? direct : undefined);
  if (!read || read.result == null || read.args[1] !== cast.result || read.args[2] !== owner) return;
  return { key: key.value, value: read.result, end: normalized ? 5 : 3 };
}

function strictComparison(op: IrInstr | undefined) {
  if (op?.kind === "intrinsic" && !op.provider && op.id === "js.value.strict_eq" && op.args.length === 2) return op;
}

function firstConditionalKey(ops: readonly IrInstr[], receiver: IrValueId) {
  // The condition only inspects an existing argument/value. Never hoist
  // the Get out of this arm or treat subsequent reads as unconditional.
  const truth = ops[1];
  if (truth?.kind !== "intrinsic" || truth.provider || truth.id !== "js.value.to_boolean" || truth.args.length !== 1)
    return;
  const negation = ops[2];
  const invert = negation?.kind === "unary" && negation.op === "i32.eqz" && negation.rand === truth.result;
  const branch = ops[invert ? 3 : 2];
  if (branch?.kind !== "if" || branch.cond !== (invert ? negation.result : truth.result)) return;
  return initialRead(branch.then, receiver)?.key;
}

function takenMethod(ops: readonly IrInstr[], owner: IrValueId) {
  const method = initialRead(ops, owner);
  if (!method) return;
  let at = method.end;
  // Only direct externref copies of the original receiver and method.
  const copy = (value: IrValueId) => {
    const op = ops[at];
    if (op?.kind !== "coerce.to_externref" || op.value !== value || op.result == null) return value;
    at++;
    return op.result;
  };
  const receiver = copy(owner);
  const target = copy(method.value);
  const next = ops[at];
  let call = next;
  if (next?.kind === "const" && next.value.kind === "i32") {
    // The selector obtains a held realm value, not a JS property. It can
    // ensure realm initialization: keep it in place, require an initialized
    // realm and a live cell at consumption. Never cross the builtin arm.
    const held = ops[at + 1],
      compare = strictComparison(ops[at + 2]),
      branch = ops[at + 3];
    if (
      !named(held, "js.object.intrinsic") ||
      held.args.length !== 1 ||
      held.args[0] !== next.result ||
      !compare ||
      compare.args[0] !== target ||
      compare.args[1] !== held.result ||
      branch?.kind !== "if" ||
      branch.cond !== compare.result ||
      branch.else.length !== 1 ||
      branch.else[0]?.result !== branch.elseValue
    )
      return;
    call = branch.else[0];
  }
  if (call?.kind === "call" && call.prototypeMethod && call.args[0] === receiver && call.args[1] === target)
    return call;
}

function conditionalSources(
  fn: IrFunction,
  regions: readonly PreparedFieldRegion[],
  types: ReadonlyMap<IrValueId, IrType>,
) {
  const sources = new Map<IrInstrCall, string>();
  let counts: Int32Array | undefined;
  for (const region of regions) {
    const block = fn.blocks[region.block];
    if (!block || block.id !== region.block || region.end !== block.instrs.length) continue;
    const branch = block.terminator;
    if (branch.kind !== "br_if") continue;
    const comparison = strictComparison(block.instrs.at(-1));
    const source = region.accesses.at(-1);
    if (
      !comparison ||
      comparison.result !== branch.condition ||
      !source ||
      !named(source.instruction, "js.object.get") ||
      source.instruction !== block.instrs.at(-2) ||
      source.instruction.result == null ||
      !comparison.args.includes(source.instruction.result)
    )
      continue;
    const owner = source.instruction.args[2]!;
    const type = types.get(owner);
    if (type?.kind !== "val" || type.val.kind !== "externref") continue;
    const id = branch.ifTrue.target;
    const successor = fn.blocks[id];
    // This comparison must dominate the exact call. Reject joins including
    // a second incoming backedge and the implicit edge to the entry block.
    if (
      !successor ||
      successor.id !== id ||
      successor === fn.blocks[0] ||
      (counts ??= rawPredecessorCounts(fn))[id] !== 1
    )
      continue;
    const call = takenMethod(successor.instrs, owner);
    if (call) sources.set(call, source.key);
  }
  return sources;
}

export function preparedFieldRegions(fn: IrFunction, types: ReadonlyMap<IrValueId, IrType>) {
  const regions: PreparedFieldRegion[] = [];
  const transfers = new Map<IrInstrCall, FieldTransfer>();
  const prefix: PreparedFieldAccess[] = [];
  const entry = fn.blocks[0];
  if (!entry || fn.asyncPlan || fn.funcKind === "generator" || fn.funcKind === "async")
    return {
      regions,
      transfers,
      prefix,
      conditionalSources: new Map<IrInstrCall, string>(),
      conditionalKey: undefined,
      continuations: [] as PreparedFieldContinuation[],
    };
  const first = entry.instrs[0];
  const receiver = named(first, IR_CLOSURE_RECEIVER) && first.args.length === 0 ? first.result : undefined;
  const reachable = new Set<number>([entry.id]);
  const blocks = new Map<number, typeof entry>(fn.blocks.map((b) => [b.id, b]));
  for (const id of reachable) {
    const block = blocks.get(id);
    if (!block) continue;
    for (const successor of blockSuccessors(block)) reachable.add(successor);
    // A block entry is a new region. This is safe even on joins and
    // backedges: no predecessor's successful check is assumed to dominate.
    const literals = new Map<IrValueId, string>();
    const aliases = new Map<IrValueId, IrValueId>();
    const origin = (v: IrValueId) => aliases.get(v) ?? v;
    let accesses: PreparedFieldAccess[] = [];
    const owners = new Map<IrValueId, Map<string, IrValueId | null>>();
    let start = 0;
    let atEntry = block === entry;
    const ops = block.instrs;
    function flush(end: number) {
      if (accesses.length)
        regions.push({
          block: block!.id,
          start,
          end,
          accesses,
          sharedReceiverChecks: new Set(accesses.map((item) => item.instruction)).size - owners.size,
          descriptorReuses: accesses.filter((x) => x.reuseDescriptor).length,
          valueReuses: accesses.filter((x) => x.reuseValue !== undefined).length,
        });
      owners.clear();
      accesses = [];
      start = end + 1;
      atEntry = false;
    }
    function access(
      instruction: IrInstrCall,
      owner: IrValueId,
      key: string,
      kind: "read" | "write",
      success?: PreparedFieldAccess["success"],
      knownValue?: IrValueId,
    ) {
      const currentValue = success
        ? knownValue
        : kind === "read"
          ? (instruction.result ?? undefined)
          : instruction.args[2];
      const cells = owners.get(owner) ?? new Map<string, IrValueId | null>();
      const saved = cells.get(key);
      const item: PreparedFieldAccess = {
        instruction,
        owner,
        key,
        kind,
        requireCopyHit: success !== undefined,
        success,
        currentValue,
        reuseDescriptor: cells.has(key),
        ...(kind === "read" && saved != null ? { reuseValue: saved } : {}),
      };
      accesses.push(item);
      if (owner !== receiver) atEntry = false;
      if (atEntry) prefix.push(item);
      if (kind === "write") {
        // Different SSA references may still denote the same object. A
        // checked data store preserves cell identity but kills every alias.
        for (const group of owners.values()) if (group.has(key)) group.set(key, null);
      }
      cells.set(key, currentValue ?? null);
      owners.set(owner, cells);
    }
    const keyOf = (value: IrValueId) => literals.get(origin(value));
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (i === 0 && block === entry && receiver != null) continue;
      if (op.kind === "string.const" && op.result !== null) literals.set(op.result, op.value);
      if (op.kind === "coerce.to_externref" && op.result !== null) {
        const type = types.get(op.value);
        const text = literals.get(op.value);
        if (text !== undefined) literals.set(op.result, text);
        if (type?.kind === "val" && type.val.kind === "externref") aliases.set(op.result, origin(op.value));
      }
      if (transparent(op)) continue;
      const read = preparedNormalizedRead(ops, i)?.read;
      const get =
        read ?? (named(op, "js.object.get") && op.args.length === 3 && op.args[0] === op.args[2] ? op : undefined);
      if (get) {
        const key = keyOf(get.args[1]!);
        if (key !== undefined) {
          access(get, origin(get.args[2]!), key, "read");
          if (read) i += 2;
          continue;
        }
      }
      if (named(op, "js.object.set") && op.args.length === 4 && op.args[0] === op.args[3]) {
        const key = keyOf(op.args[1]!);
        if (key !== undefined) {
          access(op, origin(op.args[0]!), key, "write");
          continue;
        }
      }
      const batch = dataBatch(ops, i);
      if (batch) {
        const { call, success, kind } = batch;
        const owner = origin(call.args[0]!);
        const keys = call.args.slice(1, kind === "replace" ? 3 : undefined).map(keyOf);
        if (keys.every((key): key is string => key !== undefined) && new Set(keys).size === keys.length) {
          for (let slot = 0; slot < keys.length; slot += 2) {
            const first = keys[slot]!,
              second = keys[slot + 1]!;
            const value = kind === "copy" || kind === "replace" ? call.result! : undefined;
            access(call, owner, first, "read", success, value);
            if (kind === "replace") access(call, owner, first, "write", success, call.args[3]!);
            // Pass an explicit unknown for copies that do not return their values.
            access(call, owner, second, "write", success, kind === "replace" ? call.args[4]! : value);
          }
          i += 2;
          continue;
        }
      }
      if (op.kind === "call" && op.prototypeMethod && op.args.length >= 2 && accesses.length) {
        const owner = origin(op.args[0]!);
        const method = origin(op.args[1]!);
        const methodLookup = accesses.find(
          (access) =>
            access.owner === owner &&
            access.instruction.result === method &&
            named(access.instruction, "js.object.get"),
        );
        // If a real method read sits inside this region, any field fact from
        // before it is conditional on the live data edge of that read.
        const before = accesses.filter((access) => access !== methodLookup);
        if (methodLookup || before.some((access) => access.owner === owner))
          transfers.set(op, { owner, before, methodLookup });
      }
      flush(i);
    }
    flush(ops.length);
  }
  return {
    regions,
    transfers,
    prefix,
    conditionalSources: conditionalSources(fn, regions, types),
    conditionalKey: receiver == null ? undefined : firstConditionalKey(entry.instrs, receiver),
    continuations: connectRegions(fn, regions, receiver),
  };
}

export function preparedFieldCarry(
  transfer: FieldTransfer | undefined,
  prefix: readonly PreparedFieldAccess[],
): PreparedFieldCarry | undefined {
  if (!transfer || !prefix.length) return;
  const fields = new Map<string, { source: PreparedFieldAccess; value?: IrValueId }>();
  for (const access of transfer.before) {
    if (access.owner === transfer.owner) {
      fields.set(access.key, { source: access, value: access.currentValue });
    } else if (access.kind === "write") {
      // A checked store through a possibly aliased SSA owner leaves the
      // descriptor and rights intact but may replace the value at this key.
      const previous = fields.get(access.key);
      if (previous) fields.set(access.key, { source: previous.source });
    }
  }
  const sharedFields: PreparedFieldCarry["sharedFields"][number][] = [];
  for (const use of prefix) {
    const field = fields.get(use.key);
    if (field) {
      sharedFields.push({ source: field.source, use, ...(use.kind === "read" && { value: field.value }) });
      fields.delete(use.key);
    }
  }
  return { ...transfer, prefix, sharedFields, sharedKeys: sharedFields.map((field) => field.use.key) };
}
