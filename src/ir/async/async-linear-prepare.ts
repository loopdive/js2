// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Generic AST-free producer for a top-level straight-line async function or
 * sync generator, (#8128) whose body may branch and loop.
 *
 * The source selector proves the async shape in `async-linear-planning.ts`.
 * This pass deliberately consumes only lowered IR: every source suspension
 * (an await, or a generator's start and yields, per `SuspensionProfile`)
 * becomes one plan suspend, mutable local slots become the values their
 * state graph tracks (`suspending-state-graph.ts`), and ordinary instructions
 * are lifted into deterministic derived helpers so a state body contains only
 * constants and calls.
 */

import { ASYNC_RUNTIME_FEATURES } from "../async-runtime-providers.js";
import { asAsyncHandlerId, asAsyncStateId, canonicalPromiseAbi, createIrAsyncPlan } from "../analysis/async-plan.js";
import { asyncPlanLiveIn, suspendLiveValues } from "../analysis/async-plan-graph.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { effectsArePure, effectsOf, isSideEffecting } from "../analysis/effects.js";
import { generatorAbi, generatorRuntimeIntents } from "../analysis/generator-plan-abi.js";
import { irAsyncPlanAwaitsNumber, type PlanCrossings } from "../analysis/promise-plan-abi.js";
import { PLAN_FUNC_KIND, type IrAsyncHandler, type IrAsyncPlan } from "../core/async-plan.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { forkAllocInInstr } from "../passes/alloc-discipline.js";
import { inCarrierTypes } from "../program/dynamic-carrier-types.js";
import { isNativeFrameValue } from "../program/prepared-async-frame-layout.js";
import {
  buildStateGraph,
  STATE_GRAPH_CONTROL,
  type Resolve,
  type StateBodyEmitter,
  type SuspendCause,
} from "./suspending-state-graph.js";
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { IrDerivedUnitProvenance } from "../identity.js";
import {
  asBlockId,
  collectTerminatorUses,
  collectUses,
  forEachInstrDeep,
  irTypeEquals,
  irVal,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrSlotDef,
  type IrType,
  type IrValueId,
} from "../nodes.js";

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

/** The plan header of each kind; the default profile's contract is the union of both headers. */
type PlanContracts = { [P in IrAsyncPlan as P["kind"]]: Pick<P, "kind" | "abi" | "runtimeIntents"> };

/** What distinguishes an async function's plan from a generator's: everything else is shared. */
export interface SuspensionProfile<K extends IrAsyncPlan["kind"] = IrAsyncPlan["kind"]> {
  readonly kind: K;
  /** The suspend an instruction stands for, its operand already resolved; null for an ordinary instruction. */
  readonly suspension: (instr: IrInstr, resolve: Resolve) => SuspendCause | null;
  /** Whether a resumed (fulfilled or sent) value, or the completion value, may have this type. */
  readonly resumeCarrier: (type: IrType) => boolean;
  /**
   * Whether the producer takes the shapes only the native generator frame needs: (#8038) an `if` that does not suspend
   * is one ordinary instruction ({@link rewriteSuspendFreeIf}), and (#8125) so is a `throw` inside it, which leaves
   * through its helper's call; (#8137) any other `throw` ends its state in the reject of its value. As the frame holds
   * scalars only (`isNativeFrameValue`), a string constant is no plan value but is rematerialized in each helper that
   * reads it ({@link inlinedPrefix}), and so is a value of another type whose one reader is the next instruction, in
   * that instruction's helper. (#8128) So is every other constant, which also stays a plan value for the plan's own
   * reads: a helper that reads a constant holds its definition (a RegExp literal's selector must,
   * `regexp-literal-support.ts`). The body may be a graph of blocks, and the control instructions the frame cannot take
   * whole are taken apart into states ({@link buildStateGraph}). An async function's plan takes none: the host lane
   * prepares its plans, whose output this producer must not change.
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
        ? { cause: "yield", yielded: resolve(instr.operand), ...(instr.delegation ? { delegated: true as const } : {}) }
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

function mapIds(ids: readonly IrValueId[], resolve: Resolve): readonly IrValueId[] {
  return ids.map(resolve);
}

/**
 * Rewrite only SSA operands.  Every buffer-bearing instruction is rejected by
 * `isUnsupportedControl`; the explicit switch keeps slot indices, field
 * indices, labels, and other non-SSA numeric data untouched.
 */
function rewriteInstruction(instr: IrInstr, resolve: Resolve): IrInstr | null {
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
    case "coerce.from_externref":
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
function rewriteSuspendFreeIf(instr: IrInstr, resolve: Resolve): IrInstr | null {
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
function rewriteNativeControl(instr: IrInstr, resolve: Resolve): IrInstr | null {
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
    for (const instr of block.instrs)
      forEachInstrDeep(instr, (nested) => {
        if (nested.result !== null && nested.resultType !== null) types.set(nested.result, nested.resultType);
      });
  }
  return types;
}

/** A resumed (fulfilled or sent) value, or a completion value. */
function isResumeCarrier(type: IrType): boolean {
  return irTypeEquals(type, F64) || (type.kind === "dynamic" && type.tag === undefined);
}

/**
 * The instructions of `inlined` that `instr`'s helper runs before it, in block order, so that the helper defines their
 * values instead of receiving them ({@link SuspensionProfile}).
 */
function inlinedPrefix(instrs: readonly IrInstr[], inlined: ReadonlyMap<IrValueId, IrInstr>): IrInstr[] {
  const reached = new Set<IrInstr>();
  const visit = (value: IrValueId): void => {
    const source = inlined.get(value);
    if (!source || reached.has(source)) return;
    reached.add(source);
    freeUses(source).forEach(visit);
  };
  for (const instr of instrs) freeUses(instr).forEach(visit);
  return [...inlined.values()].filter((source) => reached.has(source));
}

/**
 * (#8137) Whether `instr` is the externref view of a rematerialized value (a string constant's `extern.convert_any`),
 * which each helper that reads it then holds as well: an access to a global binding requires its key's string constant
 * in the helper's own body (`native-object-access-requirements.ts`), as a RegExp literal requires its selector.
 */
const rematerializes = (instr: IrInstr, inlined: ReadonlyMap<IrValueId, IrInstr>): boolean =>
  // A fused producer can call user code such as a property key's toString.
  // Only conversions rooted in a constant can safely run again in another helper.
  instr.kind === "coerce.to_externref" &&
  (inlined.get(instr.value)?.kind === "string.const" || inlined.get(instr.value)?.kind === "const");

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
 * (#8722) Whether an instruction no other of its buffer reads need not run in place: nothing it does is observable and
 * it reads no state, so that a reader in another buffer may still run it. `dyn.to_string` and `dyn.json_stringify` are
 * not: `effectsOf` calls them pure although they call a user's `toString` or `toJSON`.
 */
const droppable = (instr: IrInstr): boolean =>
  instr.kind !== "dyn.to_string" &&
  instr.kind !== "dyn.json_stringify" &&
  !isSideEffecting(instr) &&
  effectsArePure(effectsOf(instr));

/**
 * Add to `fused` the instructions of `instrs` (one buffer the state graph walks, whose tail reads `tailUses`) whose
 * value the native frame cannot hold ({@link SuspensionProfile}) and whose one reader runs it in its own helper
 * ({@link inlinedPrefix}). The plan reads a `slot.write`'s, a suspension's and a `throw`'s operand itself, and (#8128)
 * the state graph takes a decomposed instruction apart, so none of those is such a reader.
 *
 * Fusing moves an instruction past those between it and its reader, so each of them must be deferrable: it runs in
 * the reader's helper too (it is fused, a string constant, or (#8348) a reference derived from its frame view), or
 * it has no observable effect (`effectsOf`) and a value the frame holds, so that it keeps its own helper or plan
 * entry and the moved instruction cannot be observed crossing it. A suspension is never pure, so no fused
 * instruction crosses one.
 */
function fuseInstructions(
  instrs: readonly IrInstr[],
  tailUses: readonly IrValueId[],
  ordinary: (instr: IrInstr) => boolean,
  fused: Set<IrInstr>,
): void {
  const readers = new Map<IrValueId, number[]>();
  const read = (value: IrValueId, index: number): void => {
    const indices = readers.get(value);
    if (indices) indices.push(index);
    else readers.set(value, [index]);
  };
  instrs.forEach((instr, index) => new Set(collectUses(instr, { deep: true })).forEach((value) => read(value, index)));
  tailUses.forEach((value) => read(value, instrs.length));
  // A slot read emits nothing: the state graph binds its result to the slot's value.
  const deferrable = (instr: IrInstr): boolean =>
    fused.has(instr) ||
    instr.kind === "slot.read" ||
    (ordinary(instr) &&
      instr.resultType !== null &&
      isNativeFrameValue(instr.resultType) &&
      effectsArePure(effectsOf(instr))) ||
    instr.kind === "string.const" ||
    instr.kind === "coerce.from_externref";
  // (#8722) An unread `droppable` value (`typeof await x;`) reaches no helper, as if never computed. It is no reader of
  // its operands either: fused into it, one with an effect would not run.
  const dropped = new Set<IrInstr>();
  for (let index = instrs.length - 1; index >= 0; index--) {
    const instr = instrs[index]!;
    if (instr.result === null || !instr.resultType || isNativeFrameValue(instr.resultType)) continue;
    const reading = (readers.get(instr.result) ?? []).filter((at) => !instrs[at] || !dropped.has(instrs[at]!));
    if (reading.length === 0 && droppable(instr)) {
      dropped.add(instr);
      fused.add(instr);
    }
    if (reading.length !== 1) continue;
    const reader = instrs[reading[0]!];
    if (!reader || reader.kind === "slot.write" || reader.kind === "throw" || !ordinary(reader)) continue;
    if (instrs.slice(index + 1, reading[0]).every(deferrable)) fused.add(instr);
  }
}

/**
 * A closure may be packed once for initialization and again for publication. Neither the closure nor the packed
 * callable fits a native frame. A captured body variable also has a private cell between allocation and capture.
 * Keep the whole straight-line construction in one helper. Only a native scalar or no result may leave it.
 * Count every use, including other blocks and terminators. A private intermediate must have no reader outside this
 * region. Never move a call, duplicate an allocation or cross a slot access, control boundary or suspension.
 */
function closureRegions(fn: IrFunction) {
  const regions = new Map<IrInstr, readonly IrInstr[] | null>();
  let uses: Map<IrValueId, number> | undefined;
  function countUses() {
    const counts = new Map<IrValueId, number>();
    const count = (id: IrValueId) => counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const block of fn.blocks) {
      for (const op of block.instrs) collectUses(op, { deep: true }).forEach(count);
      collectTerminatorUses(block).forEach(count);
    }
    return counts;
  }
  function find(ops: readonly IrInstr[], fused: ReadonlySet<IrInstr>) {
    for (let i = 0; i < ops.length; i++) {
      const start = ops[i]!;
      // Computed method names are strings used only by the following closure's
      // initialization. Keep the producer in the same helper, in source order.
      const named = (start.kind === "call" || start.kind === "intrinsic") && start.resultType?.kind === "string";
      const closure = named ? ops[i + 1] : start;
      const cell = start.kind === "refcell.new";
      if (
        !closure ||
        (!cell && closure.kind !== "closure.new") ||
        closure.result === null ||
        fused.has(closure) ||
        fused.has(start)
      )
        continue;
      uses ??= countUses();
      if ((uses.get(closure.result) ?? 0) < (cell ? 1 : 2)) continue;
      if (named && (start.result === null || uses.get(start.result) !== 1)) continue;
      const pending = new Map<IrValueId, number>();
      for (let j = i; j < ops.length; j++) {
        const op = ops[j]!;
        if (
          op.kind !== "coerce.to_externref" &&
          op.kind !== "call" &&
          op.kind !== "const" &&
          op.kind !== "string.const" &&
          op !== closure &&
          !(named && op.kind === "string.concat") &&
          j !== i &&
          !(
            cell &&
            (op.kind === "refcell.set" ||
              op.kind === "refcell.get" ||
              op.kind === "closure.new" ||
              op.kind === "box" ||
              op.kind === "intrinsic")
          )
        )
          break;
        for (const id of collectUses(op)) {
          const left = pending.get(id);
          if (left === 1) pending.delete(id);
          else if (left !== undefined) pending.set(id, left - 1);
        }
        // Plan constants are emitted directly and cannot carry the helper prefix.
        const exit =
          op.result === null ||
          (op.kind !== "const" && op.kind !== "string.const" && op.resultType && isNativeFrameValue(op.resultType));
        if (j > i && pending.size === 0 && exit && !fused.has(op)) {
          const prefix = ops.slice(i, j);
          for (const part of prefix) regions.set(part, null);
          regions.set(op, prefix);
          i = j;
          break;
        }
        if (op.result !== null && uses.has(op.result)) pending.set(op.result, uses.get(op.result)!);
      }
    }
  }
  return { find, regions };
}

/**
 * The producer's half of the state graph ({@link StateBodyEmitter}): `profile`'s suspensions, and each ordinary
 * instruction lifted into a derived helper of `fn` (`helpers`), a plan constant, or (native frame shapes) a value
 * rematerialized or fused into its reader's helper.
 */
function helperEmitter(
  fn: IrFunction,
  profile: SuspensionProfile,
  valueTypes: ReadonlyMap<IrValueId, IrType>,
  allocations: AllocSiteRegistry | undefined,
): StateBodyEmitter & { readonly helpers: readonly DerivedHelper[] } {
  const helpers: DerivedHelper[] = [];
  let helperOrdinal = 0;
  const inlined = new Map<IrValueId, IrInstr>();
  const placed = new Set<IrInstr>();
  const place = (source: IrInstr): IrInstr => {
    if (placed.has(source)) return forkAllocInInstr(source, allocations);
    placed.add(source);
    return source;
  };
  const fused = new Set<IrInstr>();
  const closures = closureRegions(fn);
  const decomposes = (instr: IrInstr): boolean =>
    profile.nativeFrameShapes &&
    STATE_GRAPH_CONTROL.has(instr.kind) &&
    (instr.kind === "throw" || rewriteSuspendFreeIf(instr, (value) => value) === null);
  const ordinary = (instr: IrInstr): boolean => !profile.suspension(instr, (value) => value) && !decomposes(instr);
  return {
    helpers,
    suspension: profile.suspension,
    resumes: profile.resumeCarrier,
    decomposes,
    buffer(instrs, tailUses) {
      if (profile.nativeFrameShapes) {
        fuseInstructions(instrs, tailUses, ordinary, fused);
        closures.find(instrs, fused);
      }
    },
    instruction(sourceInstr, resolve, body) {
      const region = closures.regions.get(sourceInstr);
      if (region === null) return true;
      if (profile.nativeFrameShapes && (sourceInstr.kind === "const" || sourceInstr.kind === "string.const")) {
        inlined.set(sourceInstr.result!, sourceInstr);
        if (sourceInstr.kind === "string.const") return true;
      }
      const rewritten =
        rewriteInstruction(sourceInstr, resolve) ??
        (profile.nativeFrameShapes ? rewriteNativeControl(sourceInstr, resolve) : null);
      if (!rewritten || rewritten.kind === "slot.read" || rewritten.kind === "slot.write") return false;
      if (rewritten.result !== null && rewritten.resultType === null) return false;
      if (rewritten.kind === "const" && isPlanData(rewritten.value)) {
        body.push(rewritten);
        return true;
      }
      // (#8348) A cell or closure derived from its frame-held view is derived again by each helper that reads it.
      if ((fused.has(sourceInstr) || rewritten.kind === "coerce.from_externref") && rewritten.result !== null) {
        inlined.set(rewritten.result, rewritten);
        return true;
      }
      if (profile.nativeFrameShapes && rematerializes(rewritten, inlined)) inlined.set(rewritten.result!, rewritten);
      const local: IrInstr[] = [];
      for (const part of region ?? []) {
        const op = rewriteInstruction(part, resolve);
        if (!op) return false;
        local.push(op);
      }
      const prefix = inlinedPrefix([...local, rewritten], inlined).map(place);
      prefix.push(...local);
      const helper = makeHelper(fn, helperOrdinal++, prefix, rewritten, valueTypes);
      if (!helper) return false;
      helpers.push(helper);
      body.push(helper.call);
      return true;
    },
  };
}

function sortedValues(values: Iterable<IrValueId>): IrValueId[] {
  return [...new Set(values)].sort((left, right) => Number(left) - Number(right));
}

/**
 * Split the lowered body at every suspension `profile` names and construct its exact canonical plan: a flat block,
 * or (#8128) under the native frame's shapes, the state graph of its blocks and structured control
 * ({@link buildStateGraph}). A null result is a typed producer refusal; the caller turns it into the existing
 * post-claim body-shape error. (#8125) Each later copy of a rematerialized string constant is a distinct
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
    (fn.blocks.length !== 1 && !profile.nativeFrameShapes) ||
    fn.blocks[0]!.blockArgs.length !== 0 ||
    fn.resultTypes.length > 1
  ) {
    return null;
  }
  if (fn.resultTypes.length === 1 && !profile.resumeCarrier(fn.resultTypes[0]!)) return null;

  const valueTypes = valueTypesOf(fn);
  const slotDefs = new Map<number, IrSlotDef>();
  for (const slot of fn.slots ?? []) {
    if (slotDefs.has(slot.index) || slot.index < 0 || !Number.isSafeInteger(slot.index)) return null;
    slotDefs.set(slot.index, slot);
  }

  const emitter = helperEmitter(fn, profile, valueTypes, allocations);
  const graph = buildStateGraph(fn, emitter, valueTypes, slotDefs);
  if (!graph || !graph.states.some((state) => state.terminator?.kind === "suspend")) return null;
  const { states, phis } = graph;

  const params = fn.params.map((param) => ({ value: param.value, type: param.type }));
  const graphStates = states.map((state) => ({
    id: asAsyncStateId(state.id),
    ...(state.resume ? { resume: state.resume } : {}),
    body: state.body,
    ...(state.updates.length ? { updates: state.updates } : {}),
    ...(state.handler === undefined ? {} : { handler: asAsyncHandlerId(state.handler) }),
    terminator: state.terminator!,
  }));
  const handlers: IrAsyncHandler[] = graph.handlers.map((handler) => ({
    id: asAsyncHandlerId(handler.id),
    kind: "catch",
    entry: asAsyncStateId(handler.entry.id),
    ...(handler.returnEntry ? { returnEntry: asAsyncStateId(handler.returnEntry.id) } : {}),
    parent: handler.parent === null ? null : asAsyncHandlerId(handler.parent),
  }));
  const handlerIds = new Map(handlers.map((handler) => [handler.id, handler] as const));
  const liveIn = asyncPlanLiveIn({ entry: asAsyncStateId(0), params, states: graphStates }, handlerIds);
  const requiredSpills = new Set(phis);
  const planStates = graphStates.map((state) => {
    if (state.terminator.kind !== "suspend") return state;
    const live = sortedValues(suspendLiveValues(state, liveIn, handlerIds));
    for (const value of live) requiredSpills.add(value);
    return { ...state, terminator: { ...state.terminator, live } };
  });
  const spills = sortedValues(requiredSpills).map((value) => {
    const type = valueTypes.get(value);
    if (!type) throw new Error(`IR async function ${fn.name} lost live value ${value}`);
    return { value, type, storage: graph.slotValues.has(value) ? ("slot" as const) : ("ssa" as const) };
  });

  const defined = new Set([
    ...params.map(({ value }) => value),
    ...phis,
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
    handlers,
  });

  return {
    main: {
      ...fn,
      valueCount: graph.valueCount,
      blocks: [
        {
          id: fn.blocks[0]!.id,
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "unreachable" },
        },
      ],
      slots: undefined,
      asyncPlan,
    },
    stateFunctions: emitter.helpers.map((helper) => ({ ...helper.fn, valueCount: graph.valueCount })),
    provenance: emitter.helpers.map((helper) => helper.provenance),
  };
}
