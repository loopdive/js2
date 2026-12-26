// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { PROTO_KEY } from "../../runtime/contracts/program-accessors.js";
import type { IrInstr, IrInstrCall, IrValueId, IrType } from "../core/nodes.js";
import { closureSignatureEquals } from "../core/types.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import {
  IR_CLOSURE_UNDEFINED,
  closureInvocationKind,
  closureMethodArity,
  publishExtrasArity,
  closureVectorArity,
} from "../core/closure-invocation-callables.js";
import { preparedValueTypes } from "./prepared-value-types.js";
import { WHOLE_RUNTIME_ARITIES, type NativeSourceClosureRequirements } from "./native-source-closure-requirements.js";
import {
  occurrenceAt,
  isProjected,
  occurrenceRows,
  indexNativeStringValueOwners,
  type NativeStringValueOwner,
} from "./native-string-value-demands.js";
import { collectNativePromiseSourceCensus, type NativePromiseSourceCensus } from "./native-promise-inventory.js";
import { objectResultIsBoolean } from "./native-object-result-values.js";
import { freezePreparedIrValue } from "./data.js";
import { issuedPacks } from "./issued-packs.js";
import {
  deriveNativeObjectAccessRequirements,
  type NativeObjectAccessRequirements,
} from "./native-object-access-requirements.js";
import {
  deriveNativeObjectResultRequirements,
  assertNativeObjectResultRequirementsCurrent,
  type NativeObjectResultRequirements,
} from "./native-object-result-requirements.js";
import {
  reconcileNativeGetterInvocationRequirements,
  type NativeGetterInvocationUse,
} from "./native-getter-invocation-requirements.js";
import { NATIVE_INTRINSIC_SELECTORS } from "../../runtime/contracts/native-realm-catalog.js";
import { PROGRAM_ACCESSOR_HALVES } from "../../runtime/contracts/program-accessors.js";
import { REGEXP_LEGACY_SETTABLE } from "../../runtime/contracts/realm-regexp-legacy.js";
import { definesAccessors } from "../runtime/ordinary-object-callables.js";
import {
  BUILTIN_CALLER_CALLABLES,
  builtinCallerCallableSignature,
  irClosureInvocationCallableDeclaration,
  type BuiltinCallerCallable,
} from "../runtime/closure-invocation-callables.js";

export interface NativeInvocationUse {
  readonly occurrence: number;
  readonly ownerUnitId: IrUnitId;
  readonly kind: NonNullable<ReturnType<typeof closureInvocationKind>>;
  readonly arity?: number;
  /**
   * The callee's own allocation; absent for (#7354 F2) a call through a dynamic value (`dynamicCallee`), which the
   * dispatcher answers over every source closure of the program.
   */
  readonly liftedUnitId?: IrUnitId;
  readonly dynamicCallee?: true;
  readonly callbacks?: readonly {
    readonly argument: number;
    readonly allocationOccurrence: number;
    readonly liftedUnitId: IrUnitId;
  }[];
}
export interface NativeInvocationRequirements {
  readonly key: string;
  readonly source: NativeSourceClosureRequirements;
  readonly runtimeCreated: NativePromiseSourceCensus;
  readonly uses: readonly NativeInvocationUse[];
  /** Exact C1 issuer identity; its property/prototype gaps remain owned by C1. */
  readonly objectAccess?: NativeObjectAccessRequirements;
  readonly objectResults?: NativeObjectResultRequirements;
  readonly getterUses: readonly NativeGetterInvocationUse[];
  readonly methodArities: readonly number[];
  readonly applyVector: boolean;
  /** (#7354 C2) Some unit reads the installed receiver (`js.closure.receiver`). */
  readonly receiver: boolean;
  /** (#7562) Some unit reads its own `arguments.length` (`js.closure.arguments-length`). */
  readonly argumentsLength: boolean;
  /** (#7562) Some direct call publishes its count to such a unit (`js.closure.publish-argc`). */
  readonly publishArgc: boolean;
  readonly argumentExtra: boolean;
  readonly extrasVector: boolean;
  readonly publishExtrasArities: readonly number[];
  /** (#7927) The arities of the argument vectors some site packs (`js.closure.vector:N`). */
  readonly vectorArities: readonly number[];
  /** (#7844) Some [[Construct]] records its callee (`js.closure.publish-construct`). */
  readonly publishConstruct: boolean;
  /** (#7844) Some entry takes that record (`js.closure.take-new-target`). */
  readonly takeNewTarget: boolean;
  /**
   * (#7354 O2) The realm may call a source closure for an accessor or ArraySetLength conversion through method 0
   * (getter or ordinary conversion) and method 1 (setter or @@toPrimitive), whose arms are the dispatchable source closures. A closure that is not
   * dispatchable reaches the dispatcher's last arm, the run-time abort for a closure (`ClosureInvocationFailure`).
   * Not a `use`: no call site of the program binds it.
   */
  readonly realmAccessors?: { readonly units: readonly IrUnitId[] };
  /**
   * (#7557) Module-init installs the realm's built-in caller (`js.closure.install-builtin-caller`): the dispatcher's
   * built-in arm calls it through method 3. (#7560) The route's callables some unit calls (`BUILTIN_CALLER_CALLABLES`),
   * each with its Wasm signature.
   */
  readonly builtinCaller: boolean;
  readonly callerCallables: readonly ({ readonly kind: BuiltinCallerCallable } & ReturnType<
    typeof builtinCallerCallableSignature
  >)[];
  readonly gaps: readonly { readonly unitId: IrUnitId; readonly detail: string }[];
  /** This owner cannot certify other compiler-created callable producers. */
  readonly completionScope: "selected-source-invocation";
}
/** The first getter use whose lifted body returns a Boolean: it needs the native Boolean box. */
export function booleanGetterUse(invocation: NativeInvocationRequirements): NativeGetterInvocationUse | undefined {
  const index = indexNativeStringValueOwners(invocation.source.demands);
  return invocation.getterUses.find((use) =>
    objectResultIsBoolean(index.owners.get(use.liftedUnitId)?.projectedFunction.closureSubtype?.signature.returnType),
  );
}

/** (#7557) The caller's arity: the built-in, its `this` and its argument vector. */
export const BUILTIN_CALLER_ARITY = 3;
const invocationPacks = issuedPacks<NativeInvocationRequirements>(() =>
  fail("unissued or copied invocation requirements"),
);
function fail(detail: string): never {
  throw new Error(`native invocation requirements: ${detail}`);
}
function external(type: IrType | undefined): boolean {
  return (
    type?.kind === "extern" ||
    type?.kind === "callable" ||
    (type?.kind === "val" && !type.typeRef && type.val.kind === "externref")
  );
}

/**
 * The packed callable `value` was erased from (its logical type and its pack's definition), which
 * `callableAllocation` reconciles with its allocation; (#7354 F2) a callee without one is a dynamic value.
 */
function packedCallable(
  value: IrValueId,
  defs: ReadonlyMap<IrValueId, IrInstr>,
  types: ReadonlyMap<IrValueId, IrType>,
): { readonly type: Extract<IrType, { kind: "callable" }>; readonly pack: IrInstr | undefined } | undefined {
  const erased = defs.get(value);
  if (erased?.kind !== "coerce.to_externref") return undefined;
  const type = types.get(erased.value);
  return type?.kind === "callable" ? { type, pack: defs.get(erased.value) } : undefined;
}

/** The `closure.new` a pack holds, unless the packed closure comes from elsewhere: `closure.self`, a cell, a join. */
function packedAllocation(
  pack: IrInstr | undefined,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): Extract<IrInstr, { kind: "closure.new" }> | undefined {
  const allocation = pack?.kind === "coerce.to_externref" ? defs.get(pack.value) : undefined;
  return allocation?.kind === "closure.new" ? allocation : undefined;
}

/**
 * (#7354 F2, O2) The source closures the dispatcher can call, and a gap for each one it cannot, in one pass. A dynamic
 * callee may be any source closure but one whose calls are all known (#9173), so each of them must be dispatchable: the
 * fixed-parameter contract the dispatcher
 * reads its arity from, and carrier (externref) parameters and result. The realm's accessor calls take the
 * dispatchable ones.
 */
function dispatchPartition(source: NativeSourceClosureRequirements): {
  readonly dispatchable: readonly IrUnitId[];
  readonly gaps: NativeInvocationRequirements["gaps"][number][];
} {
  const result = { dispatchable: [] as IrUnitId[], gaps: [] as NativeInvocationRequirements["gaps"][number][] };
  const index = indexNativeStringValueOwners(source.demands);
  for (const { unitId } of source.units) {
    const owner = index.owners.get(unitId);
    if (owner?.projectedFunction.closureSubtype?.isOnlyCalledDirectly) continue;
    if (dispatchable(owner)) result.dispatchable.push(unitId);
    else result.gaps.push({ unitId, detail: `callable ${unitId} is not dispatchable through a dynamic value` });
  }
  return result;
}
function dispatchable(owner: NativeStringValueOwner | undefined): boolean {
  const closure = owner?.projectedFunction.closureSubtype;
  const { signature, parameters } = closure ?? {};
  return (
    !!signature &&
    parameters?.kind === "fixed" &&
    parameters.count === signature.params.length &&
    signature.params.every(external) &&
    (signature.returnType === null || external(signature.returnType))
  );
}

/** Reconcile the actual pack graph with this projection's current allocation site. */
function callableAllocation(
  source: NativeSourceClosureRequirements,
  unitId: IrUnitId,
  value: IrValueId,
  defs: ReadonlyMap<IrValueId, IrInstr>,
  types: ReadonlyMap<IrValueId, IrType>,
  role: string,
) {
  const callable = packedCallable(value, defs, types);
  if (!callable) fail(`${role} lost its actual logical callable signature`);
  const { type, pack } = callable;
  const allocation = packedAllocation(pack, defs);
  if (allocation?.liftedFunc.binding.kind !== "unit") fail(`${role} is not its selected source allocation`);
  if (!closureSignatureEquals(type.signature, allocation.signature))
    fail(`${role} pack differs from its actual allocation signature`);
  const associations = source.allocations.filter((item) => {
    const occurrence = occurrenceAt(source.demands, item.occurrence);
    const region = occurrence && source.demands.buffers[occurrence.bufferIndex];
    return (
      occurrence?.instruction === allocation &&
      region?.view === "projection" &&
      region.ownerUnitId === unitId &&
      item.ownerUnitId === unitId
    );
  });
  if (associations.length !== 1) fail(`${role} has no one-to-one current allocation association`);
  return { type, liftedUnitId: allocation.liftedFunc.binding.unitId, association: associations[0]! };
}

function callbackArguments(
  source: NativeSourceClosureRequirements,
  unitId: IrUnitId,
  signature: Extract<IrType, { kind: "callable" }>["signature"],
  args: readonly IrValueId[],
  defs: ReadonlyMap<IrValueId, IrInstr>,
  types: ReadonlyMap<IrValueId, IrType>,
): NonNullable<NativeInvocationUse["callbacks"]> {
  return signature.params.flatMap((expected, index) => {
    if (expected.kind !== "callable") return [];
    const value = args[index];
    if (value === undefined) fail("callback argument lacks its actual source allocation");
    const actual = callableAllocation(source, unitId, value, defs, types, "callback argument");
    if (!closureSignatureEquals(expected.signature, actual.type.signature))
      fail("callback argument differs from the receiving parameter's exact signature");
    return [
      { argument: index, allocationOccurrence: actual.association.occurrence, liftedUnitId: actual.liftedUnitId },
    ];
  });
}

/** A numeric default consumes the sentinel; other f64 bodies cannot preserve an undefined value. */
function undefinedScalarArguments(
  signature: Extract<IrType, { kind: "callable" }>["signature"],
  args: readonly IrValueId[],
  defs: ReadonlyMap<IrValueId, IrInstr>,
): readonly number[] {
  return signature.params.flatMap((type, index) => {
    if (
      type.kind !== "val" ||
      type.typeRef ||
      type.val.kind !== "f64" ||
      index >= (signature.defaultParamStart ?? signature.params.length)
    )
      return [];
    const argument = args[index];
    const definition = argument === undefined ? undefined : defs.get(argument);
    return argument === undefined ||
      (definition?.kind === "call" &&
        definition.target.binding.kind === "intrinsic" &&
        definition.target.binding.symbol === IR_CLOSURE_UNDEFINED)
      ? [index]
      : [];
  });
}

/** Whether the read `call` of a realm function names an accessor's that runs in the program. */
const namesProgramAccessor = (call: IrInstrCall, definitions: ReadonlyMap<IrValueId, IrInstr>): boolean => {
  const selector = definitions.get(call.args.at(-1)!);
  return (
    selector?.kind === "const" &&
    selector.value.kind === "i32" &&
    Object.hasOwn(PROGRAM_ACCESSOR_HALVES, NATIVE_INTRINSIC_SELECTORS[selector.value.value]!)
  );
};

function calculate(
  source: NativeSourceClosureRequirements,
  objectAccess?: NativeObjectAccessRequirements,
  objectResults?: NativeObjectResultRequirements,
) {
  const uses: NativeInvocationUse[] = [],
    gaps: NativeInvocationRequirements["gaps"][number][] = [];
  if (objectResults) {
    assertNativeObjectResultRequirementsCurrent(objectResults);
    if (objectResults.source !== source || objectResults.access !== objectAccess)
      fail("detached keyed Get result proof");
    gaps.push(...objectResults.gaps.map((row) => ({ unitId: row.unitId, detail: row.detail })));
  }
  const { demands } = source,
    index = indexNativeStringValueOwners(demands);
  const definitions = new Map<IrUnitId, ReadonlyMap<IrValueId, IrInstr>>();
  const definitionsOf = (unitId: IrUnitId): ReadonlyMap<IrValueId, IrInstr> => {
    const known = definitions.get(unitId);
    if (known) return known;
    const defs = new Map<IrValueId, IrInstr>();
    for (const occurrence of index.occurrences.get(unitId)!) {
      const { bufferIndex, instruction } = occurrenceAt(demands, occurrence)!;
      if (demands.buffers[bufferIndex]!.view === "projection" && instruction.result !== null)
        defs.set(instruction.result, instruction);
    }
    definitions.set(unitId, defs);
    return defs;
  };
  // ArraySetLength can call a source valueOf, toString or @@toPrimitive
  // even when the program never defines an accessor, and (#8903) `__proto__` is one the program's built-in caller runs.
  const accesses = objectAccess?.uses;
  const whole = demands.program.wholeRuntime === true;
  let realmAccessors =
    whole ||
    !!(
      source.units.length &&
      (accesses?.some((use) => use.constantKey === PROTO_KEY) ||
        (accesses?.some((use) => use.feature === "js.object.create-array") &&
          accesses.some(
            (use) => use.feature === "js.object.set" && (use.constantKey === undefined || use.constantKey === "length"),
          )))
    );
  for (const { occurrence, bufferIndex, instruction } of occurrenceRows(demands)) {
    const buffer = demands.buffers[bufferIndex]!;
    if (buffer.view !== "projection" || instruction.kind !== "call") continue;
    const call: IrInstrCall = instruction,
      binding = call.target.binding;
    if (binding.kind !== "intrinsic") continue;
    realmAccessors ||=
      definesAccessors(binding.symbol) ||
      (binding.symbol === "js.object.intrinsic" && namesProgramAccessor(call, definitionsOf(buffer.ownerUnitId)));
    const kind = closureInvocationKind(binding.symbol);
    if (!kind) continue;
    const arity = closureMethodArity(binding.symbol);
    const unitId = buffer.ownerUnitId;
    const fn = index.owners.get(unitId)?.projectedFunction;
    if (!fn) fail("invocation occurrence has no actual selected owner");
    const types = preparedValueTypes(fn);
    const { params, results } = irClosureInvocationCallableDeclaration(call.target)!;
    if (call.args.length !== params.length) fail(`canonical ${kind} callable operand count differs`);
    if (results.some(external) && (call.result === null || !external(call.resultType ?? undefined)))
      fail("semantic invocation result is not externref");
    // Only a method call and an apply carry a closure; every other kind's operands are its declaration's. (#7560)
    // `apply-arguments` calls its callee as a call through a dynamic value does, over every source closure.
    if (kind !== "method" && kind !== "apply-vector") {
      uses.push({
        occurrence,
        ownerUnitId: unitId,
        kind,
        ...(kind === "apply-arguments" ? { dynamicCallee: true } : {}),
        ...(kind === "publish-extras" ? { arity: publishExtrasArity(binding.symbol)! } : {}),
        ...(kind === "vector" ? { arity: closureVectorArity(binding.symbol)! } : {}),
      });
      continue;
    }
    const callee = call.args[kind === "method" ? 1 : 0]!;
    if (!external(types.get(callee))) fail("callee has no external invocation carrier");
    if (!external(types.get(call.args[kind === "method" ? 0 : 1]!))) fail("receiver is not an external value");
    if (kind === "method") {
      if (!call.args.slice(2).every((value) => external(types.get(value))))
        fail("method operand has no exact external carrier");
    } else {
      const argv = types.get(call.args[2]!);
      if (argv?.kind !== "vec" || !external(argv.elementType) || argv.layout)
        fail("apply lacks its actual native argument-vector input");
    }
    const defs = definitionsOf(unitId);
    // (#7354 F2) A callee that is no packed allocation is a dynamic value: the dispatcher answers it over every source
    // closure (each meets the contract `dynamicCalleeGaps` checks), or throws its TypeError.
    if (kind === "method" && !packedAllocation(packedCallable(callee, defs, types)?.pack, defs)) {
      uses.push({ occurrence, ownerUnitId: unitId, kind, arity: arity!, dynamicCallee: true });
      continue;
    }
    const { type: calleeType, liftedUnitId } = callableAllocation(
      source,
      unitId,
      callee,
      defs,
      types,
      "invocation callee",
    );
    const argv = kind === "apply-vector" ? defs.get(call.args[2]!) : undefined;
    if (
      calleeType.signature.params.some((type) => type.kind === "callable") &&
      kind === "apply-vector" &&
      argv?.kind !== "vec.new_fixed"
    )
      fail("callback apply arguments lack their actual fixed-vector producers");
    const args = kind === "method" ? call.args.slice(2) : argv?.kind === "vec.new_fixed" ? argv.elements : [];
    const callbacks = callbackArguments(source, unitId, calleeType.signature, args, defs, types);
    for (const argument of undefinedScalarArguments(calleeType.signature, args, defs))
      gaps.push({
        unitId,
        detail: `callable ${liftedUnitId} argument ${argument} needs an undefined-preserving value carrier; non-default f64 omission/undefined is unsupported`,
      });
    const metadata = index.owners.get(liftedUnitId)?.projectedFunction.closureSubtype;
    if (
      !metadata?.parameters ||
      metadata.parameters.kind !== "fixed" ||
      metadata.parameters.count !== metadata.signature.params.length ||
      metadata.parameters.publicLength !== (metadata.signature.defaultParamStart ?? metadata.parameters.count)
    )
      gaps.push({
        unitId,
        detail: `callable ${liftedUnitId} needs its fixed-parameter/public-length producer contract`,
      });
    const supported = (type: IrType): boolean =>
      external(type) || (type.kind === "val" && !type.typeRef && type.val.kind === "f64");
    if (
      !calleeType.signature.params.every(supported) ||
      (calleeType.signature.returnType && !supported(calleeType.signature.returnType))
    )
      gaps.push({ unitId, detail: `callable ${liftedUnitId} needs its actual argument/result conversion owner` });
    uses.push({
      occurrence,
      ownerUnitId: unitId,
      kind,
      ...(arity === undefined ? {} : { arity }),
      liftedUnitId,
      callbacks,
    });
  }
  const has = (kind: NativeInvocationUse["kind"]): boolean => whole || uses.some((use) => use.kind === kind);
  const arities = (kind: NativeInvocationUse["kind"]): readonly number[] =>
    ascending([
      ...(whole ? WHOLE_RUNTIME_ARITIES : []),
      ...uses.flatMap((use) => (use.kind === kind ? [use.arity!] : [])),
    ]);
  const builtinCaller = has("install-builtin-caller");
  // (#9215) The realm's caller answers the setters of `RegExp.input`, which a [[Set]] of the realm calls.
  realmAccessors ||=
    builtinCaller &&
    accesses?.some((use) => use.constantKey && REGEXP_LEGACY_SETTABLE.includes(use.constantKey)) === true;
  // (#8737) A list's loop asks the realm's caller for each element, which only module-init installs.
  const listUse = builtinCaller ? undefined : uses.find((use) => use.kind === "argument-list");
  if (listUse) gaps.push({ unitId: listUse.ownerUnitId, detail: "an argument list needs the realm's built-in caller" });
  const dispatch = dispatchPartition(source);
  if (uses.some((use) => use.dynamicCallee)) gaps.push(...dispatch.gaps);
  const getters = objectAccess
    ? reconcileNativeGetterInvocationRequirements(source, objectAccess)
    : { getterUses: [], gaps: [] };
  gaps.push(...getters.gaps);
  return {
    uses,
    getterUses: getters.getterUses,
    methodArities: ascending([
      ...(whole ? WHOLE_RUNTIME_ARITIES : []),
      ...uses.flatMap((use) => (use.kind === "method" && use.arity !== undefined ? [use.arity] : [])),
      ...(getters.getterUses.length ? [0] : []),
      ...(realmAccessors ? [0, 1] : []),
      ...(builtinCaller ? [BUILTIN_CALLER_ARITY] : []),
    ]),
    applyVector: has("apply-vector"),
    receiver: has("receiver"),
    argumentsLength: has("arguments-length"),
    publishArgc: has("publish-argc"),
    argumentExtra: has("argument-extra"),
    extrasVector: has("extras-vector"),
    publishConstruct: has("publish-construct"),
    takeNewTarget: has("take-new-target"),
    publishExtrasArities: arities("publish-extras"),
    vectorArities: arities("vector"),
    builtinCaller,
    callerCallables: BUILTIN_CALLER_CALLABLES.filter((kind) => has(kind)).map((kind) => ({
      kind,
      ...builtinCallerCallableSignature(kind),
    })),
    ...(realmAccessors ? { realmAccessors: { units: dispatch.dispatchable } } : {}),
    gaps,
  };
}

export function planNativeInvocationRequirements(
  source: NativeSourceClosureRequirements,
  options: { readonly utf8Storage: boolean; readonly objectAccess?: NativeObjectAccessRequirements },
): NativeInvocationRequirements | undefined {
  const objectAccess =
    options.objectAccess ??
    (needsObjectResultProof(source)
      ? deriveNativeObjectAccessRequirements(source.demands.program, source.demands.projection)
      : undefined);
  const objectResults = objectAccess ? deriveNativeObjectResultRequirements(source, objectAccess) : undefined;
  const data = calculate(source, objectAccess, objectResults);
  if (!data.uses.length && !data.getterUses.length && !data.realmAccessors && !objectResults?.gaps.length)
    return undefined;
  const { program, projection } = source.demands;
  const runtimeCreated = collectNativePromiseSourceCensus(program, projection, {
    backend: projection.backend,
    target: projection.target,
    utf8Storage: options.utf8Storage,
  });
  if (runtimeCreated.required)
    data.gaps.push({
      unitId: runtimeCreated.anchorUnitId,
      detail: "runtime-created Promise settlement callables need their issued producer/fill association",
    });
  const pack = Object.freeze({
    key: `${source.key}:invocation`,
    source,
    runtimeCreated,
    ...(objectAccess ? { objectAccess } : {}),
    ...(objectResults ? { objectResults } : {}),
    ...(freezePreparedIrValue(data) as typeof data),
    completionScope: "selected-source-invocation" as const,
  });
  return invocationPacks.issue(pack);
}

function needsObjectResultProof(source: NativeSourceClosureRequirements): boolean {
  const index = indexNativeStringValueOwners(source.demands);
  for (const owner of source.demands.owners) {
    const types = preparedValueTypes(owner.projectedFunction);
    for (const occurrence of index.occurrences.get(owner.unitId)!) {
      if (!isProjected(source.demands, occurrence)) continue;
      const { instruction } = occurrenceAt(source.demands, occurrence)!;
      if (
        instruction.kind === "call" &&
        instruction.target.binding.kind === "intrinsic" &&
        instruction.target.binding.symbol === "js.object.get"
      )
        return true;
      if (instruction.kind === "intrinsic" && instruction.id === "js.boolean.unbox") return true;
      if (instruction.kind === "coerce.to_externref" && instruction.resultType?.kind === "callable") {
        const input = types.get(instruction.value);
        if (input?.kind !== "closure" && input?.kind !== "callable") return true;
      }
    }
  }
  return false;
}

/** A use checks only that the planner issued the pack (`issued-packs.ts`). */
export const assertNativeInvocationRequirementsIssued = invocationPacks.assertIssued;

const ascending = (arities: readonly number[]): readonly number[] => [...new Set(arities)].sort((a, b) => a - b);
