// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Generic AST-free producer for a top-level straight-line async function or
 * sync generator.
 *
 * The source selector proves the async shape in `async-linear-planning.ts`.
 * This pass deliberately consumes only lowered IR: every source suspension
 * (an await, or a generator's start and yields, per `SuspensionProfile`)
 * becomes one plan suspend, mutable local slots become SSA aliases, and
 * ordinary instructions are lifted into deterministic derived helpers so a
 * state body contains only constants and calls.
 */

import { ASYNC_RUNTIME_FEATURES } from "./async-runtime-providers.js";
import { asAsyncStateId, canonicalPromiseAbi, createIrAsyncPlan } from "./analysis/async-plan.js";
import { asyncPlanLiveIn, suspendLiveValues } from "./analysis/async-plan-graph.js";
import type { AllocSiteRegistry } from "./analysis/alloc-registry.js";
import { effectsArePure, effectsOf } from "./analysis/effects.js";
import { generatorAbi, generatorRuntimeIntents } from "./analysis/generator-plan-abi.js";
import { irAsyncPlanAwaitsNumber, type PlanCrossings } from "./analysis/promise-plan-abi.js";
import {
  PLAN_FUNC_KIND,
  suspendOperand,
  type IrAsyncHandler,
  type IrAsyncHandlerId,
  type IrAsyncPlan,
  type IrAsyncRejectTerminator,
  type IrAsyncResolveTerminator,
  type IrAsyncSuspendTerminator,
} from "./core/async-plan.js";
import { irUnitFuncRef } from "./callable-bindings.js";
import { forkAllocInInstr } from "./passes/alloc-discipline.js";
import { inCarrierTypes } from "./program/dynamic-carrier-types.js";
import { isNativeFrameValue } from "./program/prepared-async-frame-layout.js";
import { createDerivedIrUnitId } from "../shared/contracts/identity-values.js";
import type { IrDerivedUnitProvenance } from "./identity.js";
import {
  asBlockId,
  asVal,
  collectUses,
  forEachInstrDeep,
  irTypeEquals,
  irVal,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrSlotDef,
  type IrTerminator,
  type IrType,
  type IrValueId,
} from "./nodes.js";

const EXTERNREF = irVal({ kind: "externref" });
const F64 = irVal({ kind: "f64" });

export interface PreparedLinearIrFunction {
  readonly main: IrFunction;
  readonly stateFunctions: readonly IrFunction[];
  readonly provenance: readonly IrDerivedUnitProvenance[];
}

interface DerivedHelper {
  readonly fn: IrFunction;
  readonly provenance: IrDerivedUnitProvenance;
  readonly call: Extract<IrInstr, { readonly kind: "call" }>;
}

interface BuiltState {
  readonly id: number;
  readonly body: IrInstr[];
  readonly resume?: {
    readonly value: IrValueId;
    readonly type: IrType;
  };
  /** Its `live` set is filled once the whole graph is known. */
  readonly suspend?: IrAsyncSuspendTerminator;
}

/** The cause-specific fields of a suspend terminator. */
type SuspendCause =
  | { readonly awaited: IrValueId }
  | { readonly cause: "yield"; readonly yielded: IrValueId }
  | { readonly cause: "start"; readonly functionObject: IrValueId };
/** The plan header of each kind; the default profile's contract is the union of both headers. */
type PlanContracts = { [P in IrAsyncPlan as P["kind"]]: Pick<P, "kind" | "abi" | "runtimeIntents"> };

/** What distinguishes an async function's plan from a generator's: everything else is shared. */
export interface SuspensionProfile<K extends IrAsyncPlan["kind"] = IrAsyncPlan["kind"]> {
  readonly kind: K;
  /** The suspend an instruction stands for, its operand already resolved; null for an ordinary instruction. */
  readonly suspension: (instr: IrInstr, resolve: (value: IrValueId) => IrValueId) => SuspendCause | null;
  /** Whether a resumed (fulfilled or sent) value, or the completion value, may have this type. */
  readonly resumeCarrier: (type: IrType) => boolean;
  /**
   * Whether the producer takes the shapes only the native generator frame needs: (#8038) an `if` that does not
   * suspend is one ordinary instruction ({@link rewriteSuspendFreeIf}), and (#8125) so is a `throw`, whose block ends
   * in the reject of its value. As the frame holds scalars only (`isNativeFrameValue`), a string constant is no plan
   * value but is rematerialized in each helper that reads it ({@link inlinedPrefix}), and so is a value of another
   * type whose one reader is the next instruction, in that instruction's helper. An async function's plan takes
   * none: the host lane prepares its plans, whose output this producer must not change.
   */
  readonly nativeFrameShapes: boolean;
  /** `crossings`: the built plan's values and states, which decide its number-bridge intent. */
  contract(completionType: IrType | null, crossings: PlanCrossings): PlanContracts[K];
}

export const ASYNC_SUSPENSION: SuspensionProfile<"async-function"> = {
  kind: "async-function",
  suspension: (instr, resolve) => (instr.kind === "await" ? { awaited: resolve(instr.operand) } : null),
  resumeCarrier: isResumeCarrier,
  nativeFrameShapes: false,
  contract(completionType, crossings) {
    return {
      kind: this.kind,
      abi: canonicalPromiseAbi(completionType),
      runtimeIntents: [
        ...ASYNC_RUNTIME_FEATURES,
        ...(completionType === null ? ["value.undefined" as const] : []),
        ...(irAsyncPlanAwaitsNumber(crossings) ? ["promise.number.bridge" as const] : []),
      ],
    };
  },
};

/**
 * A generator also resumes with the native standalone lane's `externref` dynamic carrier: the lane legalizes every
 * `dynamic` value to it before this producer runs (`program/dynamic-value-legalization.ts`).
 */
export const GENERATOR_SUSPENSION: SuspensionProfile<"generator"> = {
  kind: "generator",
  suspension: (instr, resolve) =>
    instr.kind === "gen.start"
      ? { cause: "start", functionObject: resolve(instr.operand) }
      : instr.kind === "gen.yield"
        ? { cause: "yield", yielded: resolve(instr.operand) }
        : null,
  resumeCarrier: (type) => isResumeCarrier(type) || irTypeEquals(type, EXTERNREF),
  nativeFrameShapes: true,
  contract(completionType, crossings) {
    return { kind: this.kind, abi: generatorAbi(completionType), runtimeIntents: generatorRuntimeIntents(crossings) };
  },
};

/**
 * Why the generator producer or the native frame plan would refuse the generator body `fn`, or undefined. (#8123) Its
 * lowering asks, so that a generator expression or declaration, not the program, refuses; (#8125) so does the build
 * once it has legalized `fn`, as the legalization may spell an operation on a dynamic value with values the frame
 * cannot hold.
 */
export function unframedGeneratorBody(fn: IrFunction): string | undefined {
  const plan = prepareLinearSuspendingIrFunction(inCarrierTypes(fn), GENERATOR_SUSPENSION)?.main.asyncPlan;
  if (!plan) return "the generator producer cannot represent its body";
  const value = plan.values.find(({ type }) => !isNativeFrameValue(type));
  return value && `its frame cannot hold value ${value.value} of type ${value.type.kind}`;
}

function isUnsupportedControl(instr: IrInstr): boolean {
  switch (instr.kind) {
    case "if":
    case "forof.vec":
    case "forof.iter":
    case "forof.string":
    case "while.loop":
    case "for.loop":
    case "try":
    case "if.stmt":
    case "labeled.block":
    case "switch":
    case "br.label":
    case "throw":
    case "async.return":
    case "async.throw":
    case "early.return":
    case "gen.push":
    case "gen.epilogue":
    case "gen.yieldStar":
    case "gen.setReturn":
      return true;
    default:
      return false;
  }
}

function mapIds(ids: readonly IrValueId[], resolve: (value: IrValueId) => IrValueId): readonly IrValueId[] {
  return ids.map(resolve);
}

/**
 * Rewrite only SSA operands.  Every buffer-bearing instruction is rejected by
 * `isUnsupportedControl`; the explicit switch keeps slot indices, field
 * indices, labels, and other non-SSA numeric data untouched.
 */
function rewriteInstruction(instr: IrInstr, resolve: (value: IrValueId) => IrValueId): IrInstr | null {
  if (isUnsupportedControl(instr)) return null;
  switch (instr.kind) {
    case "const":
    case "global.get":
    case "raw.wasm":
    case "string.const":
    case "slot.read":
    case "extern.regex":
      return instr;
    case "call":
      return { ...instr, args: mapIds(instr.args, resolve) };
    case "intrinsic":
      return { ...instr, args: mapIds(instr.args, resolve) };
    case "global.set":
      return { ...instr, value: resolve(instr.value) };
    case "binary":
      return { ...instr, lhs: resolve(instr.lhs), rhs: resolve(instr.rhs) };
    case "unary":
      return { ...instr, rand: resolve(instr.rand) };
    case "select":
      return {
        ...instr,
        condition: resolve(instr.condition),
        whenTrue: resolve(instr.whenTrue),
        whenFalse: resolve(instr.whenFalse),
      };
    case "dyn.undefined":
      return instr;
    case "dyn.arguments_length":
    case "dyn.current_this":
    case "dyn.global_object":
      return instr; // no operands (#7106 S1e/S3c)
    case "dyn.instanceof_fn":
      return { ...instr, value: resolve(instr.value) };
    case "dyn.instanceof":
      return { ...instr, value: resolve(instr.value), target: resolve(instr.target) };
    case "dyn.publish_argc":
      return instr; // no operands (#7106 S1e/S1i)
    case "dyn.own_property":
      return { ...instr, receiver: resolve(instr.receiver), key: resolve(instr.key) };
    case "box":
    case "unbox":
    case "tag.test":
    case "dyn.truthy":
    case "dyn.typeof":
    case "dyn.to_string":
    case "dyn.json_stringify":
    case "dyn.object_tag":
    case "dyn.string_carrier":
    case "dyn.to_number":
      return { ...instr, value: resolve(instr.value) };
    case "dyn.construct":
      return { ...instr, callee: resolve(instr.callee), args: mapIds(instr.args, resolve) };
    case "dyn.eq":
    case "string.concat":
    case "string.eq":
      return { ...instr, lhs: resolve(instr.lhs), rhs: resolve(instr.rhs) };
    case "string.repeat":
      return { ...instr, value: resolve(instr.value), count: resolve(instr.count) };
    case "dyn.member_get":
      return { ...instr, recv: resolve(instr.recv), key: resolve(instr.key) };
    case "dyn.member_set":
      return {
        ...instr,
        recv: resolve(instr.recv),
        key: resolve(instr.key),
        value: resolve(instr.value),
      };
    case "string.len":
      return { ...instr, value: resolve(instr.value) };
    case "string.char_at":
    case "string.char_code_at":
      return { ...instr, value: resolve(instr.value), index: resolve(instr.index) };
    case "fnctor.new":
      return {
        ...instr,
        captureArgs: mapIds(instr.captureArgs, resolve),
        args: mapIds(instr.args, resolve),
        constructorIdentity: instr.constructorIdentity === null ? null : resolve(instr.constructorIdentity),
      };
    case "fnctor.get":
      return { ...instr, value: resolve(instr.value) };
    case "object.new":
      return { ...instr, values: mapIds(instr.values, resolve) };
    case "object.get":
      return { ...instr, value: resolve(instr.value) };
    case "object.set":
      return { ...instr, value: resolve(instr.value), newValue: resolve(instr.newValue) };
    case "closure.new":
      return { ...instr, captures: mapIds(instr.captures, resolve) };
    case "closure.cap":
      return { ...instr, self: resolve(instr.self) };
    case "closure.call":
      return { ...instr, callee: resolve(instr.callee), args: mapIds(instr.args, resolve) };
    case "refcell.new":
      return { ...instr, value: resolve(instr.value) };
    case "refcell.get":
      return { ...instr, cell: resolve(instr.cell) };
    case "refcell.set":
      return { ...instr, cell: resolve(instr.cell), value: resolve(instr.value) };
    case "class.new":
      return { ...instr, args: mapIds(instr.args, resolve) };
    case "class.get":
      return { ...instr, value: resolve(instr.value) };
    case "class.set":
      return { ...instr, value: resolve(instr.value), newValue: resolve(instr.newValue) };
    case "class.call":
      return { ...instr, receiver: resolve(instr.receiver), args: mapIds(instr.args, resolve) };
    case "class.super_init":
      return { ...instr, self: resolve(instr.self), args: mapIds(instr.args, resolve) };
    case "class.super_call":
      return { ...instr, receiver: resolve(instr.receiver), args: mapIds(instr.args, resolve) };
    case "class.instanceof":
      return { ...instr, value: resolve(instr.value) };
    case "class.static_call":
      return { ...instr, args: mapIds(instr.args, resolve) };
    case "slot.write":
      return { ...instr, value: resolve(instr.value) };
    case "vec.len":
      return { ...instr, vec: resolve(instr.vec) };
    case "vec.get":
      return { ...instr, vec: resolve(instr.vec), index: resolve(instr.index) };
    case "vec.set":
      return {
        ...instr,
        vec: resolve(instr.vec),
        index: resolve(instr.index),
        newValue: resolve(instr.newValue),
      };
    case "vec.set_length":
      return { ...instr, vec: resolve(instr.vec), length: resolve(instr.length) };
    case "vec.new_fixed":
      return { ...instr, elements: mapIds(instr.elements, resolve) };
    case "coerce.to_externref":
      return { ...instr, value: resolve(instr.value) };
    case "iter.new":
      return { ...instr, iterable: resolve(instr.iterable) };
    case "iter.next":
      return { ...instr, iter: resolve(instr.iter) };
    case "iter.done":
    case "iter.value":
      return { ...instr, resultObj: resolve(instr.resultObj) };
    case "iter.return":
      return { ...instr, iter: resolve(instr.iter) };
    case "extern.new":
      return { ...instr, args: mapIds(instr.args, resolve) };
    case "extern.call":
      return { ...instr, receiver: resolve(instr.receiver), args: mapIds(instr.args, resolve) };
    case "extern.prop":
      return { ...instr, receiver: resolve(instr.receiver) };
    case "extern.propSet":
      return { ...instr, receiver: resolve(instr.receiver), value: resolve(instr.value) };
    case "await":
      return null;
    default:
      return null;
  }
}

/**
 * (#8038) A value or statement `if` none of whose branches suspends, reads or writes a slot of the function, or leaves
 * it (the dynamic-value legalization's kind chains, a conditional, a pattern's checks), rewritten as one ordinary
 * instruction: its helper runs the branch. A `throw` in a branch leaves through the helper's call, as a throwing call
 * does.
 */
function rewriteSuspendFreeIf(instr: IrInstr, resolve: (value: IrValueId) => IrValueId): IrInstr | null {
  if (instr.kind !== "if" && instr.kind !== "if.stmt") return null;
  const branch = (buffer: readonly IrInstr[]): IrInstr[] | null => {
    const rewritten: IrInstr[] = [];
    for (const nested of buffer) {
      const next =
        nested.kind === "slot.read" || nested.kind === "slot.write"
          ? null
          : (rewriteInstruction(nested, resolve) ?? rewriteNativeControl(nested, resolve));
      if (!next) return null;
      rewritten.push(next);
    }
    return rewritten;
  };
  const [then, otherwise] = [branch(instr.then), branch(instr.else)];
  if (!then || !otherwise) return null;
  const cond = resolve(instr.cond);
  return instr.kind === "if"
    ? {
        ...instr,
        cond,
        then,
        thenValue: resolve(instr.thenValue),
        else: otherwise,
        elseValue: resolve(instr.elseValue),
      }
    : { ...instr, cond, then, else: otherwise };
}

/**
 * The control instructions the native generator frame takes as one ordinary instruction ({@link SuspensionProfile}):
 * a suspension-free `if`, and (#8125) a `throw`, which leaves through its helper's call as a throwing call does.
 */
function rewriteNativeControl(instr: IrInstr, resolve: (value: IrValueId) => IrValueId): IrInstr | null {
  return instr.kind === "throw" ? { ...instr, value: resolve(instr.value) } : rewriteSuspendFreeIf(instr, resolve);
}

/** The values `instr` reads and does not define: its operands, and the outer values its branches read. */
function freeUses(instr: IrInstr): IrValueId[] {
  const defined = new Set<IrValueId>();
  forEachInstrDeep(instr, (nested) => {
    if (nested.result !== null) defined.add(nested.result);
  });
  return [...new Set(collectUses(instr, { deep: true }))].filter((value) => !defined.has(value));
}

/**
 * (#8038) Whether a constant can stay in a state's body: a plan holds canonical data only, so a non-finite number
 * (`NaN`, `Infinity`) is outlined into a helper like any other instruction.
 */
const isPlanData = (value: IrConst): boolean =>
  !("value" in value) || typeof value.value !== "number" || Number.isFinite(value.value);

function valueTypesOf(fn: IrFunction): Map<IrValueId, IrType> {
  const types = new Map(fn.params.map((param) => [param.value, param.type] as const));
  for (const block of fn.blocks) {
    for (let index = 0; index < block.blockArgs.length; index++) {
      types.set(block.blockArgs[index]!, block.blockArgTypes[index]!);
    }
    for (const instr of block.instrs) {
      if (instr.result !== null && instr.resultType !== null) types.set(instr.result, instr.resultType);
    }
  }
  return types;
}

function isSuspendCarrier(type: IrType): boolean {
  const scalar = asVal(type);
  return (
    scalar?.kind === "externref" ||
    scalar?.kind === "f64" ||
    type.kind === "extern" ||
    (type.kind === "dynamic" && type.tag === undefined)
  );
}

/** A resumed (fulfilled or sent) value, or a completion value. */
function isResumeCarrier(type: IrType): boolean {
  return irTypeEquals(type, F64) || (type.kind === "dynamic" && type.tag === undefined);
}

/**
 * The instructions of `inlined` that `instr`'s helper runs before it, in block order, so that the helper defines their
 * values instead of receiving them ({@link SuspensionProfile}).
 */
function inlinedPrefix(instr: IrInstr, inlined: ReadonlyMap<IrValueId, IrInstr>): IrInstr[] {
  const reached = new Set<IrInstr>();
  const visit = (value: IrValueId): void => {
    const source = inlined.get(value);
    if (!source || reached.has(source)) return;
    reached.add(source);
    freeUses(source).forEach(visit);
  };
  freeUses(instr).forEach(visit);
  return [...inlined.values()].filter((source) => reached.has(source));
}

function makeHelper(
  owner: IrFunction,
  ordinal: number,
  prefix: readonly IrInstr[],
  instr: IrInstr,
  valueTypes: ReadonlyMap<IrValueId, IrType>,
): DerivedHelper | null {
  const defined = new Set(prefix.map(({ result }) => result));
  const uses = [...new Set([...prefix, instr].flatMap(freeUses))].filter((value) => !defined.has(value));
  const params = uses.map((value, index) => {
    const type = valueTypes.get(value);
    if (!type) return null;
    return { name: `p${index}`, type, value };
  });
  if (params.some((param) => param === null)) return null;
  const role = "ir-async-state" as const;
  const unitId = createDerivedIrUnitId({ parentId: owner.unitId, role, ordinal });
  const name = `${owner.name}__ir_async_state_${ordinal}`;
  const resultType = instr.result === null ? null : instr.resultType;
  if (instr.result !== null && resultType === null) return null;
  const fn: IrFunction = {
    unitId,
    name,
    params: params as { name: string; type: IrType; value: IrValueId }[],
    resultTypes: resultType === null ? [] : [resultType],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [...prefix, instr],
        terminator: {
          kind: "return",
          values: instr.result === null ? [] : [instr.result],
        },
      },
    ],
    exported: false,
    valueCount: owner.valueCount,
    funcKind: "regular",
  };
  const call: Extract<IrInstr, { readonly kind: "call" }> = {
    kind: "call",
    target: irUnitFuncRef({ unitId, name }),
    args: uses,
    result: instr.result,
    resultType,
    ...(instr.site ? { site: instr.site } : {}),
  };
  return {
    fn,
    call,
    provenance: { id: unitId, parentId: owner.unitId, role, ordinal },
  };
}

/**
 * The terminator that ends the last state: the block's `return`, or (#8125) where the block ends `unreachable` after a
 * top-level `throw`, whose helper call never returns, the reject of the value it throws. Null where neither has the
 * shape the plan needs.
 */
function completion(
  fn: IrFunction,
  terminator: IrTerminator,
  thrown: IrValueId | undefined,
  resolve: (value: IrValueId) => IrValueId,
  valueTypes: ReadonlyMap<IrValueId, IrType>,
): IrAsyncResolveTerminator | IrAsyncRejectTerminator | null {
  if (terminator.kind === "unreachable") return thrown === undefined ? null : { kind: "reject", reason: thrown };
  if (terminator.kind !== "return" || terminator.values.length !== fn.resultTypes.length) return null;
  const returned = terminator.values[0];
  if (returned === undefined) return { kind: "resolve" };
  const value = resolve(returned);
  const returnType = valueTypes.get(value);
  return returnType && irTypeEquals(returnType, fn.resultTypes[0]!) ? { kind: "resolve", value } : null;
}

/**
 * The indices of `block`'s instructions whose value the native frame cannot hold ({@link SuspensionProfile}) and whose
 * one reader runs it in its own helper ({@link inlinedPrefix}). The plan reads a `slot.write`'s, a suspension's and a
 * `throw`'s operand itself, so none of those is such a reader.
 *
 * Fusing moves an instruction past those between it and its reader, so each of them must be deferrable: it runs in
 * the reader's helper too (it is fused, or a string constant), or it has no observable effect (`effectsOf`) and a
 * value the frame holds, so that it keeps its own helper or plan entry and the moved instruction cannot be observed
 * crossing it. A suspension is never pure, so no fused instruction crosses one.
 */
function fusedInstructions(
  block: IrFunction["blocks"][number],
  isSuspension: (instr: IrInstr) => boolean,
): Set<number> {
  const fused = new Set<number>();
  const { instrs } = block;
  const readers = new Map<IrValueId, number[]>();
  const read = (value: IrValueId, index: number): void => {
    const indices = readers.get(value);
    if (indices) indices.push(index);
    else readers.set(value, [index]);
  };
  instrs.forEach((instr, index) => new Set(collectUses(instr, { deep: true })).forEach((value) => read(value, index)));
  if (block.terminator.kind === "return") block.terminator.values.forEach((value) => read(value, instrs.length));
  const deferrable = (instr: IrInstr, index: number): boolean =>
    fused.has(index) ||
    (instr.resultType !== null && isNativeFrameValue(instr.resultType) && effectsArePure(effectsOf(instr))) ||
    instr.kind === "string.const";
  for (let index = instrs.length - 1; index >= 0; index--) {
    const { result, resultType } = instrs[index]!;
    const reading = result === null ? undefined : readers.get(result);
    if (!resultType || isNativeFrameValue(resultType) || reading?.length !== 1) continue;
    const reader = instrs[reading[0]!];
    if (!reader || reader.kind === "slot.write" || reader.kind === "throw" || isSuspension(reader)) continue;
    if (instrs.slice(index + 1, reading[0]).every((between, offset) => deferrable(between, index + 1 + offset)))
      fused.add(index);
  }
  return fused;
}

function sortedValues(values: Iterable<IrValueId>): IrValueId[] {
  return [...new Set(values)].sort((left, right) => Number(left) - Number(right));
}

/**
 * Split one lowered flat block at every suspension `profile` names and
 * construct its exact canonical plan.  A null result is a typed producer
 * refusal; the caller turns it into the existing post-claim body-shape error.
 * (#8125) Each later copy of a rematerialized string constant is a distinct
 * allocation, whose fresh site `allocations` mints (`forkAllocInInstr`).
 */
export function prepareLinearSuspendingIrFunction(
  fn: IrFunction,
  profile: SuspensionProfile,
  allocations?: AllocSiteRegistry,
): PreparedLinearIrFunction | null {
  if (
    fn.funcKind !== PLAN_FUNC_KIND[profile.kind] ||
    fn.asyncPlan ||
    fn.blocks.length !== 1 ||
    fn.blocks[0]!.blockArgs.length !== 0 ||
    fn.resultTypes.length > 1
  ) {
    return null;
  }
  const block = fn.blocks[0]!;
  if (fn.resultTypes.length === 1 && !profile.resumeCarrier(fn.resultTypes[0]!)) return null;

  const valueTypes = valueTypesOf(fn);
  const slotDefs = new Map<number, IrSlotDef>();
  for (const slot of fn.slots ?? []) {
    if (slotDefs.has(slot.index) || slot.index < 0 || !Number.isSafeInteger(slot.index)) return null;
    slotDefs.set(slot.index, slot);
  }
  const slotAliases = new Map<number, IrValueId>();
  const aliases = new Map<IrValueId, IrValueId>();
  const slotBackedValues = new Set<IrValueId>();
  const resolve = (value: IrValueId): IrValueId => {
    let current = value;
    const visited = new Set<IrValueId>();
    while (aliases.has(current)) {
      if (visited.has(current)) return value;
      visited.add(current);
      current = aliases.get(current)!;
    }
    return current;
  };

  const states: BuiltState[] = [{ id: 0, body: [] }];
  const helpers: DerivedHelper[] = [];
  let currentState = states[0]!;
  let helperOrdinal = 0;
  let suspendCount = 0;
  const resumeResults = new Set<IrValueId>();
  const inlined = new Map<IrValueId, IrInstr>();
  const placed = new Set<IrInstr>();
  const place = (source: IrInstr): IrInstr => {
    if (placed.has(source)) return forkAllocInInstr(source, allocations);
    placed.add(source);
    return source;
  };
  const fused = profile.nativeFrameShapes
    ? fusedInstructions(block, (instr) => profile.suspension(instr, (value) => value) !== null)
    : new Set<number>();
  let thrown: IrValueId | undefined;

  for (const [index, sourceInstr] of block.instrs.entries()) {
    if (sourceInstr.kind === "slot.write") {
      const slot = slotDefs.get(sourceInstr.slotIndex);
      const source = resolve(sourceInstr.value);
      const sourceType = valueTypes.get(source);
      if (!slot || !sourceType || !irTypeEquals(sourceType, irVal(slot.type))) return null;
      slotAliases.set(sourceInstr.slotIndex, source);
      slotBackedValues.add(source);
      continue;
    }
    if (sourceInstr.kind === "slot.read") {
      const slot = slotDefs.get(sourceInstr.slotIndex);
      const source = slotAliases.get(sourceInstr.slotIndex);
      if (!slot || source === undefined || sourceInstr.result === null || sourceInstr.resultType === null) return null;
      if (!irTypeEquals(sourceInstr.resultType, irVal(slot.type))) return null;
      aliases.set(sourceInstr.result, source);
      slotBackedValues.add(source);
      continue;
    }
    if (profile.nativeFrameShapes && sourceInstr.kind === "string.const" && sourceInstr.result !== null) {
      inlined.set(sourceInstr.result, sourceInstr);
      continue;
    }
    const cause = profile.suspension(sourceInstr, resolve);
    if (cause) {
      if (sourceInstr.result === null || sourceInstr.resultType === null || resumeResults.has(sourceInstr.result))
        return null;
      if (!profile.resumeCarrier(sourceInstr.resultType)) return null;
      const nextId = currentState.id + 1;
      const suspend: IrAsyncSuspendTerminator = {
        kind: "suspend",
        ...cause,
        resume: { state: asAsyncStateId(nextId), value: sourceInstr.result },
        rejected: { kind: "reject" },
        live: [],
      };
      const operandType = valueTypes.get(suspendOperand(suspend));
      if (!operandType || !isSuspendCarrier(operandType)) return null;
      currentState = { ...currentState, suspend };
      states[currentState.id] = currentState;
      states.push({
        id: nextId,
        body: [],
        resume: { value: sourceInstr.result, type: sourceInstr.resultType },
      });
      currentState = states[nextId]!;
      resumeResults.add(sourceInstr.result);
      suspendCount++;
      continue;
    }

    const rewritten =
      rewriteInstruction(sourceInstr, resolve) ??
      (profile.nativeFrameShapes ? rewriteNativeControl(sourceInstr, resolve) : null);
    if (rewritten?.kind === "throw") thrown = rewritten.value;
    if (!rewritten || rewritten.kind === "slot.read" || rewritten.kind === "slot.write") return null;
    if (rewritten.result !== null && rewritten.resultType === null) return null;
    if (rewritten.kind === "const" && isPlanData(rewritten.value)) {
      currentState.body.push(rewritten);
      continue;
    }
    if (fused.has(index) && rewritten.result !== null) {
      inlined.set(rewritten.result, rewritten);
      continue;
    }
    const helper = makeHelper(fn, helperOrdinal++, inlinedPrefix(rewritten, inlined).map(place), rewritten, valueTypes);
    if (!helper) return null;
    helpers.push(helper);
    currentState.body.push(helper.call);
  }

  if (suspendCount === 0 || states.length !== suspendCount + 1) return null;
  const ending = completion(fn, block.terminator, thrown, resolve, valueTypes);
  if (!ending) return null;

  const params = fn.params.map((param) => ({ value: param.value, type: param.type }));
  const graphStates = states.map((state) => ({
    id: asAsyncStateId(state.id),
    ...(state.resume ? { resume: { ...state.resume, source: "fulfilled" as const } } : {}),
    body: state.body,
    terminator: state.suspend ?? ending,
  }));
  const noHandlers = new Map<IrAsyncHandlerId, IrAsyncHandler>();
  const liveIn = asyncPlanLiveIn({ entry: asAsyncStateId(0), params, states: graphStates }, noHandlers);
  const requiredSpills = new Set<IrValueId>();
  const planStates = graphStates.map((state) => {
    if (state.terminator.kind !== "suspend") return state;
    const live = sortedValues(suspendLiveValues(state, liveIn, noHandlers));
    for (const value of live) requiredSpills.add(value);
    return { ...state, terminator: { ...state.terminator, live } };
  });
  const spills = sortedValues(requiredSpills).map((value) => {
    const type = valueTypes.get(value);
    if (!type) throw new Error(`IR async function ${fn.name} lost live value ${value}`);
    return { value, type, storage: slotBackedValues.has(value) ? ("slot" as const) : ("ssa" as const) };
  });

  const defined = new Set([
    ...params.map(({ value }) => value),
    ...graphStates.flatMap((state) => [
      ...(state.resume ? [state.resume.value] : []),
      ...state.body.flatMap(({ result }) => (result === null ? [] : [result])),
    ]),
  ]);
  const values = [...valueTypes.entries()]
    .filter(([value]) => defined.has(value))
    .map(([value, type]) => ({ value, type }));
  const completionType = fn.resultTypes.length === 0 ? null : fn.resultTypes[0]!;
  const asyncPlan = createIrAsyncPlan({
    schemaVersion: 1,
    ownerUnitId: fn.unitId,
    ...profile.contract(completionType, { values, states: planStates }),
    entry: asAsyncStateId(0),
    params,
    values,
    spills,
    states: planStates,
    handlers: [],
  });

  return {
    main: {
      ...fn,
      blocks: [
        {
          id: block.id,
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "unreachable" },
        },
      ],
      slots: undefined,
      asyncPlan,
    },
    stateFunctions: helpers.map((helper) => helper.fn),
    provenance: helpers.map((helper) => helper.provenance),
  };
}
