// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { NOT_A_FUNCTION } from "../../../shared/contracts/dynamic-call-helpers.js";
import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { COMPARABLE_OBJECT } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TagReservation,
  TagImportReservation,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { BuiltinCallerCallable } from "../../../ir/runtime/closure-invocation-callables.js";
import type { NativeInvocationRequirements } from "../../../ir/program/native-invocation-requirements.js";
import {
  assertNativeInvocationRequirementsIssued,
  booleanGetterUse,
  BUILTIN_CALLER_ARITY,
} from "../../../ir/program/native-invocation-requirements.js";
import type { NativeObjectAccessRequirements } from "../../../ir/program/native-object-access-requirements.js";
import type { NativeValueResourcePlan } from "../../../ir/program/native-value-resources.js";
import type { NativeVectorResourcePlan } from "../../../ir/program/native-vector-resources.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { requireNativeSourceClosureTypes, type NativeSourceClosureTypes } from "./native-source-closures.js";
import {
  requireNativeSourceClosureCallables,
  type NativeSourceClosureCallables,
} from "./native-source-closure-callables.js";
import {
  requireNativeValueReservations,
  requireCompletedNativeValues,
  type NativeValueReservations,
  type NativeValueDependencies,
} from "./native-values.js";
import { requireNativeVectorTypeReservations, type NativeVectorTypeReservations } from "./native-vectors.js";
import {
  requireNativeStringLiteral,
  requireCompletedNativeStringLiterals,
  type NativeStringLiteralReservations,
} from "./native-string-literals.js";
import type { NativeArgumentVectorReservations } from "./native-argument-vectors.js";
import type { NativeDenseArrays } from "./native-dense-arrays.js";
import type { NativeErrorReservations } from "./native-errors.js";
import {
  declareNativeInvocationSubstrateResources,
  reserveNativeInvocationSubstrateResources,
  requireNativeInvocationSubstrateReservations,
  fillNativeInvocationSubstrateResources,
  requireCompletedNativeInvocationSubstrate,
  nativeInvocationSubstrateReservationInventory,
  type NativeInvocationSubstrateReservations,
} from "./native-invocation-substrate.js";
import { buildClosureUndefinedTest } from "../../../runtime/wasmgc/values/closure-receiver-bodies.js";
import {
  buildNativeClosureMethodDefinition,
  type ClosureInvocationFailure,
  type ClosureInvocationState,
  type NativeClosureMethodEntry,
} from "../../../runtime/wasmgc/values/closure-method-body.js";
import { buildNativeClosureVectorApplyDefinition } from "../../../runtime/wasmgc/values/closure-vector-apply-body.js";
import type { DenseArrayTypes } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import {
  buildArgumentListDefinition,
  buildArgumentsDefinition,
  buildBindDefinition,
  buildBoundDefinition,
  buildBuiltinArgumentCountDefinition,
  buildBuiltinArgumentDefinition,
  buildInstallBuiltinCallerDefinition,
  createBoundFunctionType,
} from "../../../runtime/wasmgc/values/builtin-caller-bodies.js";
import {
  buildArgumentsCountBody,
  buildExtraArgumentBody,
  buildExtrasVectorBody,
  buildPublishArgcBody,
  buildPublishConstructBody,
  buildTakeNewTargetBody,
  buildPublishExtraArgumentsBody,
  buildVectorDefinition,
} from "../../../runtime/wasmgc/values/closure-invocation-bodies.js";
import type { ClosureInvocationLayout } from "../../../runtime/wasmgc/values/closure-invocation-types.js";
import {
  requireNativeBooleanBoxReservations,
  requireCompletedNativeBooleanBoxes,
  type NativeBooleanBoxReservations,
} from "./native-booleans.js";
import { objectResultIsBoolean } from "../../../ir/program/native-object-result-values.js";

/**
 * A stored library and its callers reserve the same dispatchers, even
 * when one side has no dynamic calls. Their bodies must refer to the
 * same literal. Standalone accessor-only packs keep their own wording.
 */
export function invocationFailureMessage(requirements: NativeInvocationRequirements | undefined): string {
  return requirements?.source.demands.program.wholeRuntime || requirements?.uses.some((use) => use.dynamicCallee)
    ? NOT_A_FUNCTION
    : "Value is not callable";
}

export interface NativeInvocationDependencies {
  readonly source: NativeSourceClosureTypes;
  readonly values: NativeValueReservations;
  readonly valuePlan: NativeValueResourcePlan;
  readonly valueDependencies: NativeValueDependencies;
  readonly strings: NativeStringLiteralReservations;
  readonly vectors: NativeVectorTypeReservations;
  readonly vectorPlan: NativeVectorResourcePlan;
  readonly booleanBoxes?: NativeBooleanBoxReservations;
  readonly substrate?: NativeInvocationSubstrateReservations;
  /** The realm holds built-in function objects, which a call may reach. */
  readonly builtinMethods?: boolean;
}
export interface NativeInvocationReservations {
  readonly requirements: NativeInvocationRequirements;
  readonly arguments: NativeArgumentVectorReservations;
  readonly errors: NativeErrorReservations;
  readonly globals: {
    readonly currentThis: GlobalReservation;
    readonly argc: GlobalReservation;
    readonly extras: GlobalReservation;
  };
  readonly undefinedValue: FunctionReservation;
  /** (#7354 C2) `js.closure.receiver`: the `__current_this` the dispatcher installed. */
  readonly receiver?: FunctionReservation;
  /** (#7562) `js.closure.arguments-length` and `js.closure.publish-argc`: the count protocol outside the dispatcher. */
  readonly argumentsLength?: FunctionReservation;
  readonly publishArgc?: FunctionReservation;
  readonly argumentExtra?: FunctionReservation;
  readonly extrasVector?: FunctionReservation;
  readonly publishExtras: readonly { readonly arity: number; readonly function: FunctionReservation }[];
  /** (#7927) `js.closure.vector:N`, one per arity some site packs. */
  readonly vectors: readonly { readonly arity: number; readonly function: FunctionReservation }[];
  /** (#7844) The new.target protocol: `__construct_callee`, and the record's publication and take. */
  readonly newTarget?: {
    readonly constructCallee: GlobalReservation;
    readonly constructTarget: GlobalReservation;
    readonly publish?: FunctionReservation;
    readonly take?: FunctionReservation;
  };
  readonly isUndefined: FunctionReservation;
  readonly methods: readonly { readonly arity: number; readonly function: FunctionReservation }[];
  readonly applyVector?: FunctionReservation;
  /** (#8511) The named abort of a dispatched built-in the realm has no algorithm for (`ClosureInvocationFailure`). */
  readonly builtinAbort?: FunctionReservation;
  /** (#7557) The realm's built-in caller: its global and its install. */
  readonly builtinCaller?: BuiltinCallerReservations;
  /** (#7557, #7560) The caller route's callables the program calls, and the bound function's type where it has one. */
  readonly callerCallables: readonly { readonly kind: BuiltinCallerCallable; readonly function: FunctionReservation }[];
  readonly boundFunction?: TypeReservation;
}
export interface BuiltinCallerReservations {
  readonly global: GlobalReservation;
  readonly install: FunctionReservation;
}
/** (#7560) The caller callables whose bodies make or read a bound function, which needs its type. */
const BOUND_FUNCTION_CALLABLES: readonly BuiltinCallerCallable[] = ["bind", "bound"];
const usesBoundFunctions = (requirements: NativeInvocationRequirements): boolean =>
  requirements.callerCallables.some((row) => BOUND_FUNCTION_CALLABLES.includes(row.kind));
/** Whether some dispatcher over the source closures is written: a method, or one over an argument vector. */
const holdsDispatcher = (requirements: NativeInvocationRequirements): boolean =>
  requirements.methodArities.length > 0 ||
  !!requirements.applyVector ||
  requirements.callerCallables.some((row) => row.kind === "apply-arguments");
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly dependencies: NativeInvocationDependencies;
  readonly dependenciesSnapshot: NativeInvocationDependencies;
  readonly layout: ClosureInvocationLayout;
  readonly substrate: NativeInvocationSubstrateReservations;
  readonly borrowedSubstrate: ReturnType<typeof substrateSelection>;
  readonly functions: readonly FunctionReservation[];
  callables?: NativeSourceClosureCallables;
  filled: boolean;
}
const owners = new WeakMap<NativeInvocationReservations, Owner>();
function fail(detail: string): never {
  throw new Error(`native invocation resources: ${detail}`);
}
function substrateSelection(dependencies: NativeInvocationDependencies) {
  const field = Object.getOwnPropertyDescriptor(dependencies, "substrate");
  if (!field) {
    if ("substrate" in dependencies) fail("inherited substrate selection");
    return { present: false, value: undefined } as const;
  }
  if (!Object.hasOwn(field, "value") || !field.enumerable) fail("non-data or hidden substrate selection");
  if (field.value === undefined || field.value === null) fail("present substrate selection requires an issued owner");
  return { present: true, value: field.value as NativeInvocationSubstrateReservations | undefined } as const;
}
function substrateDependencies(dependencies: NativeInvocationDependencies) {
  return { vectors: dependencies.vectors, vectorPlan: dependencies.vectorPlan, strings: dependencies.strings };
}
function authenticate(
  tx: PhysicalModuleReservations,
  requirements: NativeInvocationRequirements,
  dependencies: NativeInvocationDependencies,
): void {
  const selected = substrateSelection(dependencies);
  if (selected.value !== undefined)
    requireNativeInvocationSubstrateReservations(tx, selected.value, substrateDependencies(dependencies));
  assertNativeInvocationRequirementsIssued(requirements);
  if (requirements.gaps.length) fail(requirements.gaps.map((gap) => `${gap.unitId}: ${gap.detail}`).join("; "));
  requireNativeSourceClosureTypes(tx, dependencies.source, requirements.source);
  requireNativeValueReservations(tx, dependencies.values, dependencies.valuePlan, dependencies.valueDependencies);
  requireNativeVectorTypeReservations(tx, dependencies.vectors, dependencies.vectorPlan);
  if (booleanGetterUse(requirements) && !dependencies.booleanBoxes)
    fail("selected Boolean getter needs its actual native Boolean BOX owner");
  if (dependencies.booleanBoxes)
    requireNativeBooleanBoxReservations(
      tx,
      dependencies.booleanBoxes,
      dependencies.values,
      dependencies.valuePlan,
      dependencies.valueDependencies,
    );
  requireNativeStringLiteral(tx, dependencies.strings, "TypeError");
  requireNativeStringLiteral(tx, dependencies.strings, invocationFailureMessage(requirements));
  if (
    dependencies.valueDependencies.strings.kind !== "native-string" ||
    dependencies.valueDependencies.strings.stringPack !== dependencies.strings
  )
    fail("value/string producer identities differ");
  if (requirements.applyVector && !dependencies.vectors.layouts.some((row) => row.element === "externref"))
    fail("selected apply vector has no issued external-element carrier");
}

/** Flattened coordinates come only from actual ledger tokens, never outer rec-group positions. */
function invocationLayout(source: NativeSourceClosureTypes): ClosureInvocationLayout {
  const { closures } = source;
  if (!closures) return Object.freeze({ types: [] });
  const tokens = [
    closures.root,
    ...closures.signatures.map((row) => row.binding.type),
    ...source.shapes.map((row) => row.type),
    ...closures.registrations.flatMap((row) => (row.kind === "type" || row.kind === "root" ? [row.type] : [])),
  ];
  const types: { kind: string; superTypeIdx?: number }[] = [];
  for (const token of tokens) {
    const shape = token.object;
    if (shape.kind !== "struct") continue;
    const row = { kind: shape.kind, ...(shape.superTypeIdx === undefined ? {} : { superTypeIdx: shape.superTypeIdx }) };
    if (types[token.typeIndex] && preparedIrDataMismatch(types[token.typeIndex], row))
      fail("competing flattened type owners");
    types[token.typeIndex] = row;
  }
  for (const token of tokens) {
    const seen = new Set<number>();
    let index: number | undefined = token.typeIndex;
    while (index !== undefined) {
      if (seen.has(index) || seen.size >= 63) fail("cyclic or overdepth closure ancestry");
      seen.add(index);
      const row: { kind: string; superTypeIdx?: number } | undefined = types[index];
      if (!row) fail("closure ancestry lacks an issued type owner");
      if (index === closures.root.typeIndex) break;
      index = row.superTypeIdx;
      if (index === undefined) fail("closure carrier is detached from its canonical root");
    }
  }
  return Object.freeze({ rootTypeIdx: closures.root.typeIndex, types: Object.freeze(types) });
}

export function reserveNativeInvocationResources(
  tx: PhysicalModuleReservations,
  requirements: NativeInvocationRequirements,
  dependencies: NativeInvocationDependencies,
): NativeInvocationReservations {
  if (tx.state !== "reserving") fail("reservation requires the owning ledger's reserving phase");
  authenticate(tx, requirements, dependencies);
  const layout = invocationLayout(dependencies.source);
  const key = (role: string) => `${requirements.key}:${role}`;
  const abortsBuiltins =
    (dependencies.builtinMethods || requirements.realmAccessors !== undefined) && holdsDispatcher(requirements);
  const borrowedSubstrate = substrateSelection(dependencies);
  const substrateRequirements = Object.freeze({ key: requirements.key });
  const substratePlan = declareNativeInvocationSubstrateResources(
    substrateRequirements,
    dependencies.vectors.base ? { vectorBaseKey: dependencies.vectors.base.key } : {},
  );
  // The complete connected owner is preflighted before even its first base type.
  tx.assertReservationKeysAvailable([
    ...(borrowedSubstrate.value === undefined ? substratePlan.reservationKeys : []),
    ...["this", "argc", "extras", "undefined", "is-undefined"].map(key),
    ...(requirements.receiver ? [key("receiver")] : []),
    ...(requirements.argumentsLength ? [key("arguments-length")] : []),
    ...(requirements.publishArgc ? [key("publish-argc")] : []),
    ...(requirements.argumentExtra ? [key("argument-extra")] : []),
    ...(requirements.extrasVector ? [key("extras-vector")] : []),
    ...requirements.publishExtrasArities.map((arity) => key(`publish-extras:${arity}`)),
    ...requirements.vectorArities.map((arity) => key(`vector:${arity}`)),
    ...(requirements.publishConstruct || requirements.takeNewTarget
      ? [key("construct-callee"), key("construct-target")]
      : []),
    ...(requirements.publishConstruct ? [key("publish-construct")] : []),
    ...(requirements.takeNewTarget ? [key("take-new-target")] : []),
    ...requirements.methodArities.map((arity) => key(`method:${arity}`)),
    ...(requirements.applyVector ? [key("apply-vector")] : []),
    ...(abortsBuiltins ? [key("builtin-abort")] : []),
    ...(requirements.builtinCaller ? ["builtin-caller", "install-builtin-caller"].map(key) : []),
    ...requirements.callerCallables.map((row) => key(row.kind)),
    ...(usesBoundFunctions(requirements) ? [key("bound-function")] : []),
  ]);
  const substrate =
    borrowedSubstrate.value ??
    reserveNativeInvocationSubstrateResources(
      tx,
      substrateRequirements,
      substrateDependencies(dependencies),
      substratePlan,
    );
  const { arguments: args, errors } = substrate;
  const globals = Object.freeze({
    currentThis: tx.reserveGlobal(key("this"), "__current_this", { kind: "externref" }, true),
    argc: tx.reserveGlobal(key("argc"), "__argc", { kind: "i32" }, true),
    extras: tx.reserveGlobal(
      key("extras"),
      "__extra_args",
      { kind: "ref_null", typeIdx: args.carrier.typeIndex },
      true,
    ),
  });
  const undefinedValue = tx.reserveFunction(key("undefined"), "__closure_undefined", {
    params: [],
    results: [{ kind: "externref" }],
  });
  const receiver = requirements.receiver
    ? tx.reserveFunction(key("receiver"), "__closure_receiver", { params: [], results: [{ kind: "externref" }] })
    : undefined;
  const argumentsLength = requirements.argumentsLength
    ? tx.reserveFunction(key("arguments-length"), "__closure_arguments_length", {
        params: [],
        results: [{ kind: "f64" }],
      })
    : undefined;
  const publishArgc = requirements.publishArgc
    ? tx.reserveFunction(key("publish-argc"), "__closure_publish_argc", { params: [{ kind: "i32" }], results: [] })
    : undefined;
  const argumentExtra = requirements.argumentExtra
    ? tx.reserveFunction(key("argument-extra"), "__closure_argument_extra", {
        params: [{ kind: "i32" }],
        results: [{ kind: "externref" }],
      })
    : undefined;
  const extrasVector = requirements.extrasVector
    ? tx.reserveFunction(key("extras-vector"), "__closure_extras_vector", {
        params: [],
        results: [{ kind: "externref" }],
      })
    : undefined;
  const newTarget = reserveNewTarget(tx, requirements, key);
  const publishExtras = Object.freeze(
    requirements.publishExtrasArities.map((arity) =>
      Object.freeze({
        arity,
        function: tx.reserveFunction(key(`publish-extras:${arity}`), `__closure_publish_extras_${arity}`, {
          params: [{ kind: "i32" }, ...Array.from({ length: arity }, () => ({ kind: "externref" as const }))],
          results: [],
        }),
      }),
    ),
  );
  const vectors = Object.freeze(
    requirements.vectorArities.map((arity) =>
      Object.freeze({
        arity,
        function: tx.reserveFunction(key(`vector:${arity}`), `__closure_vector_${arity}`, {
          params: [{ kind: "f64" }, ...Array.from({ length: arity }, () => ({ kind: "externref" as const }))],
          results: [{ kind: "externref" }],
        }),
      }),
    ),
  );
  const isUndefined = tx.reserveFunction(key("is-undefined"), "__closure_is_undefined", {
    params: [{ kind: "externref" }],
    results: [{ kind: "i32" }],
  });
  const methods = Object.freeze(
    requirements.methodArities.map((arity) =>
      Object.freeze({
        arity,
        function: tx.reserveFunction(key(`method:${arity}`), `__call_fn_method_${arity}`, {
          params: Array.from({ length: arity + 2 }, () => ({ kind: "externref" as const })),
          results: [{ kind: "externref" }],
        }),
      }),
    ),
  );
  const input = dependencies.vectors.layouts.find((row) => row.element === "externref");
  const applyVector = requirements.applyVector
    ? tx.reserveFunction(key("apply-vector"), "__apply_closure_vector", {
        params: [{ kind: "externref" }, { kind: "externref" }, { kind: "ref", typeIdx: input!.carrier.typeIndex }],
        results: [{ kind: "externref" }],
      })
    : undefined;
  const builtinAbort = abortsBuiltins
    ? tx.reserveFunction(key("builtin-abort"), "__call_of_a_builtin_this_program_cannot_call_through_a_value", {
        params: [],
        results: [],
      })
    : undefined;
  const callerCallables = Object.freeze(
    requirements.callerCallables.map(({ kind, params, results }) =>
      Object.freeze({
        kind,
        function: tx.reserveFunction(key(kind), `__builtin_${kind.replace("-", "_")}`, {
          params: [...params],
          results: [...results],
        }),
      }),
    ),
  );
  const builtinCaller = reserveBuiltinCaller(tx, requirements, key);
  const boundFunction = usesBoundFunctions(requirements)
    ? tx.reserveType(
        key("bound-function"),
        createBoundFunctionType(
          layout.rootTypeIdx ?? fail("bound function needs the source wrapper root"),
          args.layout,
        ),
      )
    : undefined;
  const pack = Object.freeze({
    requirements,
    arguments: args,
    errors,
    globals,
    undefinedValue,
    ...(receiver ? { receiver } : {}),
    ...(argumentsLength ? { argumentsLength } : {}),
    ...(publishArgc ? { publishArgc } : {}),
    ...(argumentExtra ? { argumentExtra } : {}),
    ...(extrasVector ? { extrasVector } : {}),
    publishExtras,
    vectors,
    ...(newTarget ? { newTarget } : {}),
    isUndefined,
    methods,
    ...(applyVector ? { applyVector } : {}),
    ...(builtinAbort ? { builtinAbort } : {}),
    ...(builtinCaller ? { builtinCaller } : {}),
    callerCallables,
    ...(boundFunction ? { boundFunction } : {}),
  });
  owners.set(pack, {
    tx,
    dependencies,
    dependenciesSnapshot: Object.freeze({ ...dependencies }),
    layout,
    substrate,
    borrowedSubstrate,
    filled: false,
    functions: Object.freeze([
      ...(borrowedSubstrate.value === undefined
        ? nativeInvocationSubstrateReservationInventory(tx, substrate).functions
        : []),
      undefinedValue,
      ...(receiver ? [receiver] : []),
      ...(argumentsLength ? [argumentsLength] : []),
      ...(publishArgc ? [publishArgc] : []),
      ...(argumentExtra ? [argumentExtra] : []),
      ...(extrasVector ? [extrasVector] : []),
      ...publishExtras.map((row) => row.function),
      ...vectors.map((row) => row.function),
      ...(newTarget?.publish ? [newTarget.publish] : []),
      ...(newTarget?.take ? [newTarget.take] : []),
      isUndefined,
      ...methods.map((row) => row.function),
      ...(applyVector ? [applyVector] : []),
      ...(builtinAbort ? [builtinAbort] : []),
      ...(builtinCaller ? [builtinCaller.install] : []),
      ...callerCallables.map((row) => row.function),
    ]),
  });
  return pack;
}

/** (#7844) The new.target protocol's record and callables, where some unit publishes or takes it. */
function reserveNewTarget(
  tx: PhysicalModuleReservations,
  requirements: NativeInvocationRequirements,
  key: (role: string) => string,
): NativeInvocationReservations["newTarget"] {
  if (!requirements.publishConstruct && !requirements.takeNewTarget) return undefined;
  const externref = { kind: "externref" } as const;
  return Object.freeze({
    constructTarget: tx.reserveGlobal(key("construct-target"), "__construct_target", { kind: "eqref" }, true),
    constructCallee: tx.reserveGlobal(key("construct-callee"), "__construct_callee", { kind: "eqref" }, true),
    ...(requirements.publishConstruct
      ? {
          publish: tx.reserveFunction(key("publish-construct"), "__closure_publish_construct", {
            params: [externref, externref],
            results: [],
          }),
        }
      : {}),
    ...(requirements.takeNewTarget
      ? {
          take: tx.reserveFunction(key("take-new-target"), "__closure_take_new_target", {
            params: [externref],
            results: [externref],
          }),
        }
      : {}),
  });
}

/** (#7557) The built-in caller's global and install, where module-init installs one. */
function reserveBuiltinCaller(
  tx: PhysicalModuleReservations,
  requirements: NativeInvocationRequirements,
  key: (role: string) => string,
): BuiltinCallerReservations | undefined {
  if (!requirements.builtinCaller) return undefined;
  const externref = { kind: "externref" } as const;
  return Object.freeze({
    global: tx.reserveGlobal(key("builtin-caller"), "__builtin_caller", externref, true),
    install: tx.reserveFunction(key("install-builtin-caller"), "__install_builtin_caller", {
      params: [externref],
      results: [],
    }),
  });
}

function requireOwner(tx: PhysicalModuleReservations, pack: NativeInvocationReservations): Owner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied invocation owner");
  const selected = substrateSelection(owner.dependencies);
  if (selected.present !== owner.borrowedSubstrate.present || selected.value !== owner.borrowedSubstrate.value)
    fail("changed substrate selection");
  for (const key of Object.keys(owner.dependenciesSnapshot) as (keyof NativeInvocationDependencies)[])
    if (owner.dependencies[key] !== owner.dependenciesSnapshot[key]) fail("substituted dependency identity");
  // The rest re-proves what the reservation has checked (#7380).
  if (!preparedValidationEnabled()) return owner;
  authenticate(tx, pack.requirements, owner.dependencies);
  if (preparedIrDataMismatch(invocationLayout(owner.dependencies.source), owner.layout))
    fail("changed closure ancestry");
  requireNativeInvocationSubstrateReservations(tx, owner.substrate, substrateDependencies(owner.dependencies));
  return owner;
}

/** Read-only cycle join. Reservation authentication never certifies callable body completion. */
export function requireNativeInvocationReservations(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
  expectedRequirements: NativeInvocationRequirements = pack.requirements,
  expectedDependencies?: NativeInvocationDependencies,
): NativeInvocationReservations {
  if (pack.requirements !== expectedRequirements) fail("substituted expected invocation requirements");
  const owner = requireOwner(tx, pack);
  if (expectedDependencies !== undefined && owner.dependencies !== expectedDependencies)
    fail("substituted expected invocation dependencies");
  return pack;
}

/** The actual method-zero slot selected by this exact C1 getter demand owner. */
export function nativeInvocationGetterDispatch(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
  expectedAccess: NativeObjectAccessRequirements,
): FunctionReservation {
  requireNativeInvocationReservations(tx, pack);
  if (pack.requirements.objectAccess !== expectedAccess) fail("foreign expected object-access requirements");
  if (!pack.requirements.getterUses.length) fail("no issued semantic getter demand");
  const selected = pack.methods.filter((row) => row.arity === 0);
  if (selected.length !== 1) fail("semantic getter demand lacks its sole method-zero reservation");
  return selected[0]!.function;
}

/** (#7354 O2) The dispatchers the realm calls a source getter (arity 0) and setter (arity 1) through, if it may. */
export function nativeInvocationAccessorCalls(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
): { readonly get: FunctionReservation; readonly set: FunctionReservation } | undefined {
  requireNativeInvocationReservations(tx, pack);
  if (!pack.requirements.realmAccessors) return undefined;
  const method = (arity: number) => pack.methods.find((row) => row.arity === arity)?.function;
  const [get, set] = [method(0), method(1)];
  if (!get || !set) fail("realm accessor calls lack their method reservations");
  return Object.freeze({ get, set });
}

export function nativeInvocationFunctions(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
): readonly FunctionReservation[] {
  return requireOwner(tx, pack).functions;
}

/** Concrete types owned by invocation when no realm owns its substrate. */
export function nativeInvocationTypes(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
): readonly TypeReservation[] {
  const { substrate } = requireOwner(tx, pack);
  return nativeInvocationSubstrateReservationInventory(tx, substrate).types;
}

/**
 * (#8710) Where the program holds the whole runtime, its dispatchers are those of every program: they have an arm for
 * each signature a function in a dynamic value can have, whether or not some function of this program has it.
 */
function anyCallableSignatures({ types }: NativeSourceClosureCallables) {
  return types.requirements.signatures.flatMap(({ id, signature, anyProgram }) => {
    const binding = anyProgram && types.closures?.signatures.find((row) => row.id === id)?.binding;
    return binding ? [{ binding, returnType: signature.returnType }] : [];
  });
}

function entries(
  owner: Owner,
  callables: NativeSourceClosureCallables,
  pack: NativeInvocationReservations,
): NativeClosureMethodEntry[] {
  const { values } = owner.dependencies;
  const selected = [
    ...anyCallableSignatures(callables),
    // (#9173) No dispatcher gets a closure whose calls are all known.
    ...callables.entries
      .filter(({ source }) => !source.closureSubtype?.isOnlyCalledDirectly)
      .map(({ signature, source }) => ({
        binding: signature,
        returnType: source.closureSubtype?.signature.returnType,
      })),
  ];
  const arms = selected.map(({ binding, returnType }): NativeClosureMethodEntry => {
    const info = binding.info;
    const booleanResult =
      objectResultIsBoolean(returnType) &&
      info.returnType?.kind === "i32" &&
      info.returnType.boolean === true &&
      owner.dependencies.booleanBoxes !== undefined;
    if (
      info.paramTypes.some((type) => type.kind !== "externref" && type.kind !== "f64") ||
      (info.returnType && info.returnType.kind !== "externref" && info.returnType.kind !== "f64" && !booleanResult)
    )
      fail("selected callable lacks its actual native argument/result conversion");
    return {
      selfTypeIdx: binding.liftedSelfTypeIndex,
      funcTypeIdx: binding.liftedFuncTypeIndex,
      closureArity: info.paramTypes.length,
      params: info.paramTypes,
      arguments: { unboxNumber: values.functions.unboxNumber.handle, isUndefined: pack.isUndefined.handle },
      result: info.returnType
        ? {
            kind: "value",
            returnType: info.returnType,
            boxNumber: values.functions.boxNumber.handle,
            ...(booleanResult ? { boxBoolean: owner.dependencies.booleanBoxes!.boxBoolean.handle } : {}),
          }
        : {
            kind: "void",
            undefinedValue: [
              { op: "global.get", index: owner.tx.physicalIndex(values.globals.undefined) },
              { op: "value.from_object" },
            ],
          },
    };
  });
  // (#7354 F2, #8646) An arm calls through the closure's own funcref, so the lifted function type decides all of it: the
  // parameters, and the result (an i32 is a Boolean). Closures of one type share one arm, whatever they capture, so a
  // dispatcher over every source closure (a call through a dynamic value) grows with the program's signatures only.
  return [...new Map(arms.map((arm) => [arm.funcTypeIdx, arm])).values()];
}

/**
 * Bodies are shared canonical recipes; only the existing unit owner supplies lifted slots. (#8602) `proxies`: the
 * realm's proxy carrier, if it holds proxies, and `denseArrays` its arrays.
 */
export function fillNativeInvocationResources(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
  callables: NativeSourceClosureCallables,
  exception: TagReservation | TagImportReservation,
  { proxies, denseArrays }: { readonly proxies?: TypeReservation; readonly denseArrays?: NativeDenseArrays } = {},
): InvocationContextSlots {
  const owner = requireOwner(tx, pack);
  if (owner.filled) fail("duplicate fill");
  requireNativeSourceClosureCallables(tx, callables, owner.dependencies.source);
  if (callables.requirements !== pack.requirements) fail("selected callable requirements differ");
  const exceptionTag = tx.physicalIndex(exception);
  const rows = entries(owner, callables, pack);
  const { values, strings } = owner.dependencies;
  requireCompletedNativeValues(tx, values, owner.dependencies.valuePlan, owner.dependencies.valueDependencies);
  if (owner.dependencies.booleanBoxes)
    requireCompletedNativeBooleanBoxes(
      tx,
      owner.dependencies.booleanBoxes,
      values,
      owner.dependencies.valuePlan,
      owner.dependencies.valueDependencies,
    );
  requireCompletedNativeStringLiterals(tx, strings);
  const state: ClosureInvocationState = {
    currentThis: tx.physicalIndex(pack.globals.currentThis),
    argc: tx.physicalIndex(pack.globals.argc),
    extrasArgv: tx.physicalIndex(pack.globals.extras),
    extrasVecTypeIdx: pack.arguments.carrier.typeIndex,
    extrasArrTypeIdx: pack.arguments.array.typeIndex,
    undefinedGlobal: tx.physicalIndex(values.globals.undefined),
    anyValueTypeIdx: values.types.anyValue.typeIndex,
    receiverPolicy: "exact",
    ...(pack.newTarget
      ? {
          construct: {
            callee: tx.physicalIndex(pack.newTarget.constructCallee),
            target: tx.physicalIndex(pack.newTarget.constructTarget),
          },
        }
      : {}),
  };
  const literal = requireNativeStringLiteral(tx, strings, invocationFailureMessage(pack.requirements));
  const failure: ClosureInvocationFailure = {
    newTypeError: pack.errors.newTypeError.handle,
    exceptionTag,
    message:
      literal.kind === "global"
        ? { kind: "global" as const, index: tx.physicalIndex(literal.global) }
        : { kind: "callable" as const, handle: literal.function.handle },
    ...(pack.builtinAbort && {
      builtins: {
        rootTypeIdx: owner.layout.rootTypeIdx ?? fail("dispatch needs the source wrapper root"),
        abort: pack.builtinAbort.handle,
      },
    }),
    ...(pack.builtinCaller ? { builtinCaller: builtinCallerArm(tx, pack, pack.builtinCaller) } : {}),
    ...(proxies ? { proxyTypeIdx: tx.physicalIndex(proxies) } : {}),
  };
  if (owner.borrowedSubstrate.value === undefined) fillNativeInvocationSubstrateResources(tx, owner.substrate);
  else requireCompletedNativeInvocationSubstrate(tx, owner.substrate, substrateDependencies(owner.dependencies));
  if (pack.builtinCaller) fillBuiltinCaller(tx, pack.builtinCaller);
  if (pack.builtinAbort) tx.fillFunction(pack.builtinAbort, { locals: [], body: [{ op: "unreachable" }] });
  const boxNumber = values.functions.boxNumber.handle;
  const caller = { pack, layout: owner.layout, rows, state, failure, boxNumber, arrays: denseArrays?.types };
  for (const row of pack.callerCallables) tx.fillFunction(row.function, callerCallableDefinition(row.kind, caller));
  tx.fillGlobal(pack.globals.currentThis, [{ op: "value.null" }]);
  tx.fillGlobal(pack.globals.argc, [{ op: "i32.const", value: -1 }]);
  tx.fillGlobal(pack.globals.extras, [{ op: "object.null", type: pack.arguments.carrier.typeIndex }]);
  tx.fillFunction(pack.undefinedValue, {
    locals: [],
    body: [{ op: "global.get", index: state.undefinedGlobal }, { op: "value.from_object" }],
  });
  if (pack.receiver)
    tx.fillFunction(pack.receiver, { locals: [], body: [{ op: "global.get", index: state.currentThis }] });
  // (#7562) Every entry into a reading function publishes its count first, so an unpublished one is the abort.
  if (pack.argumentsLength)
    tx.fillFunction(pack.argumentsLength, {
      locals: [
        { name: "__argc", type: { kind: "i32" } },
        { name: "__extras", type: { kind: "ref_null", typeIdx: state.extrasVecTypeIdx } },
      ],
      body: buildArgumentsCountBody(state, { argc: 0, extras: 1 }, [{ op: "unreachable" }]),
    });
  if (pack.argumentExtra)
    tx.fillFunction(pack.argumentExtra, {
      locals: [],
      body: buildExtraArgumentBody(state, pack.undefinedValue.handle),
    });
  if (pack.extrasVector) tx.fillFunction(pack.extrasVector, { locals: [], body: buildExtrasVectorBody(state) });
  for (const row of pack.publishExtras)
    tx.fillFunction(row.function, { locals: [], body: buildPublishExtraArgumentsBody(state, row.arity) });
  for (const row of pack.vectors) tx.fillFunction(row.function, buildVectorDefinition(state, row.arity));
  if (pack.publishArgc) tx.fillFunction(pack.publishArgc, { locals: [], body: buildPublishArgcBody(state) });
  if (pack.newTarget) fillNewTarget(tx, pack.newTarget, state);
  tx.fillFunction(pack.isUndefined, {
    locals: [],
    body: buildClosureUndefinedTest(0, values.types.anyValue.typeIndex),
  });
  for (const row of pack.methods)
    tx.fillFunction(row.function, buildNativeClosureMethodDefinition(row.arity, owner.layout, rows, state, failure));
  if (pack.applyVector) {
    const input = owner.dependencies.vectors.layouts.find((row) => row.element === "externref")!;
    tx.fillFunction(
      pack.applyVector,
      buildNativeClosureVectorApplyDefinition(owner.layout, rows, state, failure, {
        kind: "typed",
        vectorTypeIdx: input.carrier.typeIndex,
        arrayTypeIdx: input.array.typeIndex,
      }),
    );
  }
  owner.callables = callables;
  owner.filled = true;
  return {
    globals: [state.currentThis, state.argc, state.extrasArgv],
    typeError: { construct: failure.newTypeError, tag: exceptionTag },
    constructRecord: state.construct ? [state.construct.target, state.construct.callee] : [],
    sourceMethods: {
      undefinedGlobal: state.undefinedGlobal,
      dispatchers: pack.methods.map((row) => ({ handle: row.function.handle, arity: row.arity })),
      targets: callables.entries
        .filter(
          (row) =>
            row.signature.info.returnType?.kind === "externref" &&
            row.signature.info.paramTypes.every((t) => t.kind === "externref"),
        )
        .map((row) => ({
          handle: row.slot.handle,
          allocation: row.shape.type.typeIndex,
          self: row.signature.liftedSelfTypeIndex,
          arity: row.signature.info.paramTypes.length,
          unitId: row.unitId,
        })),
    },
    argumentHelpers: [
      ...(pack.argumentsLength ? [pack.argumentsLength.handle] : []),
      ...pack.callerCallables.map((c) => c.function.handle),
    ],
    publishers: [
      ...(pack.publishArgc ? [pack.publishArgc.handle] : []),
      ...pack.publishExtras.map((row) => row.function.handle),
    ],
    adapters: [
      ...pack.methods.map((method) => method.function.handle),
      ...(pack.applyVector ? [pack.applyVector.handle] : []),
      ...pack.callerCallables.filter((c) => c.kind === "apply-arguments").map((c) => c.function.handle),
    ],
  };
}

function fillNewTarget(
  tx: PhysicalModuleReservations,
  newTarget: NonNullable<NativeInvocationReservations["newTarget"]>,
  invocation: ClosureInvocationState,
): void {
  // `state` sets `construct` exactly where the pack reserves `newTarget`.
  tx.fillGlobal(newTarget.constructTarget, [{ op: "object.null", type: COMPARABLE_OBJECT }]);
  const state = {
    constructTarget: invocation.construct!.target,
    constructCallee: invocation.construct!.callee,
    undefinedGlobal: invocation.undefinedGlobal,
  };
  tx.fillGlobal(newTarget.constructCallee, [{ op: "object.null", type: COMPARABLE_OBJECT }]);
  if (newTarget.publish) tx.fillFunction(newTarget.publish, { locals: [], body: buildPublishConstructBody(state) });
  if (newTarget.take) tx.fillFunction(newTarget.take, { locals: [], body: buildTakeNewTargetBody(state) });
}

/** (#7557) The dispatcher's built-in arm: the caller's global, its arity's method, the argument vector's layout. */
function builtinCallerArm(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
  caller: BuiltinCallerReservations,
) {
  return {
    global: tx.physicalIndex(caller.global),
    // The requirements add the caller's arity to the methods wherever they install it.
    method: pack.methods.find((row) => row.arity === BUILTIN_CALLER_ARITY)!.function.handle,
    vector: pack.arguments.layout,
  };
}
function fillBuiltinCaller(tx: PhysicalModuleReservations, caller: BuiltinCallerReservations): void {
  tx.fillGlobal(caller.global, [{ op: "value.null" }]);
  tx.fillFunction(caller.install, buildInstallBuiltinCallerDefinition(tx.physicalIndex(caller.global)));
}

/**
 * (#7557, #7560) The body of the caller callable `kind`: the vector's reads and splice, the bound function's make and
 * read, and the two that call back, written from the dispatcher's own entries, state and failure.
 */
function callerCallableDefinition(
  kind: BuiltinCallerCallable,
  c: {
    readonly pack: NativeInvocationReservations;
    readonly layout: ClosureInvocationLayout;
    readonly rows: readonly NativeClosureMethodEntry[];
    readonly state: ClosureInvocationState;
    readonly failure: ClosureInvocationFailure;
    readonly boxNumber: FunctionReservation["handle"];
    readonly arrays: DenseArrayTypes | undefined;
  },
) {
  const vector = c.pack.arguments.layout;
  const bound = () => c.pack.boundFunction!.typeIndex;
  switch (kind) {
    case "argument":
      return buildBuiltinArgumentDefinition(vector, c.state.undefinedGlobal);
    case "argument-count":
      return buildBuiltinArgumentCountDefinition(vector);
    case "apply-arguments":
      return buildNativeClosureVectorApplyDefinition(c.layout, c.rows, c.state, c.failure, {
        kind: "arguments",
        vector,
      });
    case "arguments":
      return buildArgumentsDefinition(vector);
    case "bind":
      return buildBindDefinition(vector, bound());
    case "bound":
      return buildBoundDefinition(bound());
    // The caller is installed wherever a unit builds a list: only its own body does.
    case "argument-list":
      return buildArgumentListDefinition(c.failure.builtinCaller!, c.boxNumber, c.state.undefinedGlobal, c.arrays);
  }
}

export function requireCompletedNativeInvocation(
  tx: PhysicalModuleReservations,
  pack: NativeInvocationReservations,
): void {
  const owner = requireOwner(tx, pack);
  if (!owner.filled || !owner.callables) fail("incomplete selected source-invocation population");
  requireNativeSourceClosureCallables(tx, owner.callables, owner.dependencies.source, true);
  requireCompletedNativeValues(
    tx,
    owner.dependencies.values,
    owner.dependencies.valuePlan,
    owner.dependencies.valueDependencies,
  );
  requireCompletedNativeInvocationSubstrate(tx, owner.substrate, substrateDependencies(owner.dependencies));
  for (const token of owner.functions) tx.assertCompletedReservation(token);
  for (const token of Object.values(pack.globals)) tx.assertCompletedReservation(token);
}
