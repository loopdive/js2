// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O4, O2b) The realm calls the dynamic-value legalization writes: a `js.object.*` contract call
 * ({@link realmCall}), a caller-route callable ({@link closureCall}), a named Get ({@link getNamed}), a fresh object
 * of data properties ({@link dataObject}), the test of a
 * String object ({@link isStringObject}), and the TypeError the legalization raises itself (a nullish member read, an
 * object without a usable conversion method), also as an arm answering `undefined` ({@link typeErrorAnswer}, and the
 * RangeError's and SyntaxError's siblings), and a realm constructor's call without `new` ({@link requiresNew}), and
 * (#8071) the catch of what a call throws ({@link attempt}).
 */
import {
  REALM_RANGE_ERROR,
  REALM_TYPE_ERROR,
  type RealmTypeErrorContract,
} from "../../shared/contracts/realm-error-contracts.js";
import type { RealmBrand } from "../../shared/contracts/realm-brands.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import {
  GLOBAL_NAMES_SELECTOR,
  GLOBAL_OBJECT_ID,
  MATH_ID,
  MATH_OWN_PROPERTIES_SELECTOR,
  MUTABLE_OBJECT_SELECTOR,
  REGEXP_ID,
  REGEXP_WITHOUT_STATICS_SELECTOR,
  realmIntrinsicSelector,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { CarrierKind, ProgramObjects } from "./dynamic-value-kinds.js";
import type { SharedFunction } from "./shared-function-family.js";
import type { ToPrimitiveHint } from "./to-primitive-variants.js";
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import {
  irClosureMethodReference,
  irClosureVectorReference,
  IR_CLOSURE_APPLY_ARGUMENTS,
  IR_CLOSURE_ARGUMENT,
  IR_CLOSURE_ARGUMENT_COUNT,
  IR_CLOSURE_ARGUMENTS,
} from "../core/closure-invocation-callables.js";
import type { IrType } from "../core/types.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import {
  isFamilyPrimitive,
  realmConstructorById,
  realmConstructorId,
  SLOPPY_FUNCTION_OWN_CALLER_KEY,
  WRAPPER_DATA,
  OBJECT_OF_PRIMITIVE,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { BOOLEAN, CARRIER, F64, STRING, carried, numberConst } from "./dynamic-value-types.js";

const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });

/** The call of the realm's `feature` on `args`, its result (if the contract has one) into `result`. */
export function realmCall(
  feature: OrdinaryObjectRuntimeFeature,
  args: readonly IrValueId[],
  result: IrValueId | null = null,
): IrInstr {
  const target = irIntrinsicFuncRef(feature);
  return {
    kind: "call",
    target,
    args,
    result,
    resultType: irOrdinaryObjectCallableDeclaration(target)!.results[0] ?? null,
  };
}

/**
 * (#8211) The realm's Object.prototype into `result`, as a new object's link: naming the intrinsic would have the realm
 * hold the root's methods, which a program that does not read them has no answers for.
 */
export function objectRoot(b: Pick<RealmErrorBuilders, "fresh">, result: IrValueId): IrInstr[] {
  const plain = b.fresh();
  return [realmCall("js.object.create-default", [], plain), realmCall("js.object.get-prototype-of", [plain], result)];
}

/** `heir` where `value`, an object, inherits the object `prototype` puts into a result, else `other`. */
export const whereInherits =
  (
    b: Pick<ChainBuilders, "fresh" | "branch">,
    value: IrValueId,
    prototype: Arm,
    heir: Arm,
    other: Arm,
    resultType?: IrType,
  ): Arm =>
  (r) => {
    const [object, inherits] = [b.fresh(), b.fresh()];
    return [
      ...prototype(object),
      realmCall("js.object.inherits", [value, object], inherits),
      b.branch(inherits, heir, other, r, resultType),
    ];
  };

/** The caller-route callable `symbol` on `args`, into `result` (none for a callable without a result). */
export const closureCall = (
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId | null,
  resultType: IrType | null = result === null ? null : CARRIER,
): IrInstr => ({
  kind: "call",
  target: irIntrinsicFuncRef(symbol),
  args,
  result,
  resultType,
});

/** Call(`fn`, `thisArg`, the dispatcher's argument `list`) into `result`. */
export const callWithList =
  (fn: IrValueId, thisArg: IrValueId) =>
  (list: IrValueId): Arm =>
  (r) => [closureCall(IR_CLOSURE_APPLY_ARGUMENTS, [fn, thisArg, list], r)];

/**
 * A built-in method's callback `call`, in a program with function values. One without has no closure dispatcher, so
 * the callback can only be a built-in: `method`'s abort.
 */
function dispatchedCallback(
  b: Pick<ObjectStaticBuilders, "program" | "abort">,
  instr: IrInstr,
  method: string,
  result: IrValueId,
  call: Arm,
): IrInstr[] {
  return b.program.objects.functions
    ? call(result)
    : b.abort(instr, `${method} callback requires the realm's function dispatcher`, result);
}

/** (#7931) Call(`callee`, `self`, `args`) of a built-in method's callback into `result` ({@link dispatchedCallback}). */
export function callbackCall(
  b: Pick<ObjectStaticBuilders, "program" | "abort">,
  instr: IrInstr,
  method: string,
  callee: IrValueId,
  self: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const target = irClosureMethodReference(args.length);
  return dispatchedCallback(b, instr, method, result, (r) => [
    { kind: "call", target, args: [self, callee, ...args], result: r, resultType: CARRIER },
  ]);
}

/**
 * (#8347) {@link callbackCall} over the dispatcher's argument list `listOf` builds: a callback taking a run-time
 * number of arguments. The list is the dispatcher's, so it is built only where the dispatcher runs.
 */
export function callbackCallWithList(
  b: Pick<ObjectStaticBuilders, "program" | "abort" | "fresh">,
  instr: IrInstr,
  method: string,
  callee: IrValueId,
  self: IrValueId,
  listOf: Arm,
  result: IrValueId,
): IrInstr[] {
  return dispatchedCallback(b, instr, method, result, (r) => {
    const list = b.fresh();
    return [...listOf(list), ...callWithList(callee, self)(list)(r)];
  });
}

/** The operand `value` of a built-in's call, or `undefined` where the call passes none. */
export function operand(b: Pick<ChainBuilders, "fresh" | "intrinsic">, instr: IrInstr, value: IrValueId | undefined) {
  if (value !== undefined) return { value, instrs: [] };
  const absent = b.fresh();
  return { value: absent, instrs: [b.intrinsic(instr, "js.value.undefined", [], absent)] };
}

/** A new argument vector of the first `length` of `values` (all of them by default; at least one), into `result`. */
export function vectorOf(
  b: { readonly fresh: () => IrValueId },
  values: readonly IrValueId[],
  result: IrValueId,
  length = values.length,
): IrInstr[] {
  const count = b.fresh();
  return [
    numberConst(length, count),
    {
      kind: "call",
      target: irClosureVectorReference(values.length),
      args: [count, ...values],
      result,
      resultType: CARRIER,
    },
  ];
}

/** The number of arguments in a caller vector as an f64. */
export const argumentCount = (vector: IrValueId, result: IrValueId): IrInstr =>
  closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], result, F64);

/** The number of arguments of a built-in's call into `result`: its own `args`', or its caller vector's. */
export const argumentCountOf = (
  { args, argumentVector }: Pick<BuiltinCall, "args" | "argumentVector">,
  result: IrValueId,
): IrInstr => (argumentVector === undefined ? numberConst(args.length, result) : argumentCount(argumentVector, result));

/**
 * (#8100) Whether the call passes an argument at `position`, by the count (an explicit `undefined` is passed), into the
 * Boolean `passed`, and that argument as `value`, `undefined` where the call's own `args` lack it.
 */
export function passedArgument(
  b: Pick<ObjectStaticBuilders, "fresh" | "intrinsic">,
  call: Pick<BuiltinCall, "args" | "argumentVector"> & { readonly instr: IrInstr },
  position: number,
  passed: IrValueId,
) {
  const [count, bound] = [b.fresh(), b.fresh()];
  const value = call.args[position] ?? b.fresh();
  const instrs: IrInstr[] = [
    argumentCountOf(call, count),
    ...(call.args[position] === undefined ? [b.intrinsic(call.instr, "js.value.undefined", [], value)] : []),
    numberConst(position, bound),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: bound, result: passed, resultType: BOOLEAN },
  ];
  return { instrs, value };
}

/** Element `index` of the argument vector `vector` (`undefined` past its end). */
export function argumentOf(b: { readonly fresh: () => IrValueId }, vector: IrValueId, index: number) {
  const [position, value] = [b.fresh(), b.fresh()];
  return { value, instrs: [numberConst(index, position), closureCall(IR_CLOSURE_ARGUMENT, [vector, position], value)] };
}

/** The realm's record behind `contract` into `record`; the first time it is made of `elements`. */
export function realmRecord(
  b: { readonly fresh: () => IrValueId },
  contract: Parameters<typeof realmCall>[0],
  elements: readonly IrValueId[],
  record: IrValueId,
): IrInstr[] {
  const initial = b.fresh();
  return [...vectorOf(b, elements, initial), realmCall(contract, [initial], record)];
}

/** Element `index` of the record `record`, an argument vector of the realm's own, becomes `value`. */
export function setElement(
  b: { readonly fresh: () => IrValueId },
  record: IrValueId,
  index: number,
  value: IrValueId,
): IrInstr[] {
  const position = b.fresh();
  return [numberConst(index, position), realmCall("js.object.promise-record-set", [record, position, value])];
}

/**
 * Call(`callee`, `thisArg`, list) into `result`, where list is `head`'s elements from `from` followed by `tail`'s
 * (null: none).
 */
export function callSpliced(
  b: { readonly fresh: () => IrValueId },
  callee: IrValueId,
  thisArg: IrValueId,
  head: IrValueId,
  from: number,
  tail: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [start, list] = [b.fresh(), b.fresh()];
  return [
    numberConst(from, start),
    closureCall(IR_CLOSURE_ARGUMENTS, [head, start, tail], list),
    ...callWithList(callee, thisArg)(list)(result),
  ];
}

/** A named Get: the instructions that build its key, the `key`, and the Get itself. */
export interface NamedGet {
  readonly instrs: IrInstr[];
  readonly key: IrValueId;
  readonly get: IrInstr;
}

/** The property key `name`, and the instructions that write it. */
export function namedKey(b: Pick<ChainBuilders, "fresh" | "text">, name: string): Omit<NamedGet, "get"> {
  const [text, key] = [b.fresh(), b.fresh()];
  return { key, instrs: [b.text(name, text), carried(text, key)] };
}

/**
 * OrdinaryObjectCreate(%Object.prototype%) into `result`, then CreateDataProperty of each of `properties` in order:
 * an iterator result, an allSettled element, (#8332) a decoding's `{ read, written }`. (#8686, #8690) With
 * `create-null`, an object whose properties nothing inherited joins: a property descriptor.
 */
export function dataObject(
  b: Pick<ChainBuilders, "fresh" | "text">,
  properties: readonly (readonly [name: string, value: IrValueId])[],
  result: IrValueId,
  create: "js.object.create-default" | "js.object.create-null" = "js.object.create-default",
): IrInstr[] {
  return [realmCall(create, [], result), ...createDataProperties(b, result, properties)];
}

/** CreateDataProperty(`object`, name, value) for each of `properties` in order. */
export function createDataProperties(
  b: Pick<ChainBuilders, "fresh" | "text">,
  object: IrValueId,
  properties: readonly (readonly [name: string, value: IrValueId])[],
): IrInstr[] {
  const word = b.fresh();
  return [
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...properties.flatMap(([name, value]) => {
      const { key, instrs } = namedKey(b, name);
      return [...instrs, realmCall("js.object.define-data", [object, key, value, word])];
    }),
  ];
}

/** Get(`object`, `name`) into `result`, and the key it reads. */
export function getNamed(
  b: Pick<ChainBuilders, "fresh" | "text">,
  object: IrValueId,
  name: string,
  result: IrValueId,
): NamedGet {
  const { key, instrs } = namedKey(b, name);
  return { key, instrs, get: realmCall("js.object.get", [object, key, object], result) };
}

const INTRINSIC_HELPER_PREFIX = "__ir_realm_intrinsic:";
/**
 * (#7354 G1) The front end's helper symbol for a read of the realm's built-in function object `id` (an identifier
 * naming the pristine global, `identifier-read.ts`); the legalization writes it as `js.object.intrinsic`.
 */
export const realmIntrinsicHelper = (id: string): string => INTRINSIC_HELPER_PREFIX + id;
/** The intrinsic id a helper symbol reads, if it is one. */
export const realmIntrinsicOfHelper = (symbol: string): string | undefined =>
  symbol.startsWith(INTRINSIC_HELPER_PREFIX) ? symbol.slice(INTRINSIC_HELPER_PREFIX.length) : undefined;

/** (#8551) The global object's selector: the second where the program reads it by a key it does not spell. */
export const globalObjectSelector = ({ globalNames }: ProgramObjects): number =>
  globalNames ? GLOBAL_NAMES_SELECTOR : realmIntrinsicSelector(GLOBAL_OBJECT_ID);

/** Select the same singleton with the property access guarantees proved for this source program. */
export function sourceRealmSelector(symbol: string, objects: ProgramObjects): number | undefined {
  const id = realmIntrinsicOfHelper(symbol);
  if (id === MATH_ID && objects.mathOwnProperties) return MATH_OWN_PROPERTIES_SELECTOR;
  if (id === "%Object%" && objects.mutableObjectStatics) return MUTABLE_OBJECT_SELECTOR;
  if (id === REGEXP_ID && objects.regexpLegacyNames.size === 0) return REGEXP_WITHOUT_STATICS_SELECTOR;
  return id === undefined ? undefined : realmIntrinsicSelector(id);
}

/**
 * (#7354 G1, #7350 B3a) The realm constructor `value` is, when its definition (through its coercions) is the front
 * end's read of one: the constructor whose id the helper reads.
 */
export function realmConstructorOf(
  value: IrValueId,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): RealmConstructor | undefined {
  let definition = definitions.get(value);
  while (definition?.kind === "coerce.to_externref") definition = definitions.get(definition.value);
  const id =
    definition?.kind === "call" && definition.target.binding.kind === "runtime"
      ? realmIntrinsicOfHelper(definition.target.binding.symbol)
      : undefined;
  return id === undefined ? undefined : realmConstructorById(id);
}

const FIXED_PROTOTYPES = new Set<RealmConstructor["family"]>([
  "array",
  "date",
  "object",
  "function",
  "collection",
  "weakHolder",
  "promise",
  "disposableStack",
  "asyncDisposableStack",
]);

/** (#7561, #7352, #7574, #7557) A held constructor's non-configurable, non-writable prototype property. */
export function fixedPrototype(ctor: RealmConstructor | undefined, objects: ProgramObjects): string | undefined {
  if (!ctor) return undefined;
  const { family } = ctor;
  const held =
    family === "wrapper" ? objects.wrappers.has(ctor.name) : isFamilyPrimitive(family) || FIXED_PROTOTYPES.has(family);
  return held ? `%${ctor.name}.prototype%` : undefined;
}

/**
 * (#7579) The front end's helper symbol for an array literal: its operands are the literal's length (an f64), then each
 * present element's index (an f64) and value, in source order. The legalization writes it as the realm's array.
 */
export const ARRAY_LITERAL_HELPER = "__ir_array_literal";
/** Whether `instr` calls the front end's helper `symbol`. */
export const isRuntimeCall = (instr: IrInstr | undefined, symbol: string): instr is IrInstrCall =>
  instr?.kind === "call" && instr.target.binding.kind === "runtime" && instr.target.binding.symbol === symbol;
/** Whether `instr` is the front end's array literal call. */
export const isArrayLiteralCall = (instr: IrInstr | undefined): boolean => isRuntimeCall(instr, ARRAY_LITERAL_HELPER);

/** (#8335) The front end's helper symbol for a BigInt literal (`bigint-literal.ts`). */
export const BIGINT_LITERAL_HELPER = "__ir_bigint_literal";

/** (#8378) The front end's helper symbol for `Number(v)` where `v` may be a BigInt (`realm-static-call.ts`). */
export const NUMBER_OF_NUMERIC_HELPER = "__ir_number_of_numeric";

/** (#8378) The front end's helper symbol for a carrier passed or returned as an f64 (`bigint-operators.ts`). */
export const NUMBER_REPRESENTATION_HELPER = "__ir_number_representation";

/**
 * (#8159) The front end's helper symbols for a class element's computed key (`class-values.ts`): ToPropertyKey of the
 * key's value, a carrier, and SetFunctionName's name of that property key, a native string.
 */
export const PROPERTY_KEY_HELPER = "__ir_property_key";
/**
 * (#8577) The front end's helper symbol for the computed key of a member that is read and then written (`o[k] += v`),
 * after its base: the property key both accesses use.
 */
export const REFERENCE_KEY_HELPER = "__ir_reference_key";
export const KEY_FUNCTION_NAME_HELPER = "__ir_key_function_name";
/** (#8462) The front end's helper symbol of an object literal's `__proto__: value` (`dynamic-literal-prototype.ts`). */
export const LITERAL_PROTOTYPE_HELPER = "__ir_literal_prototype";
/**
 * The front end's helper symbol for a computed key an object pattern evaluates (`dynamic-binding-pattern.ts`): the
 * observable half of ToPropertyKey, an object's conversion, with a primitive left as it is (`dynamicEvaluatedKey`).
 */
export const EVALUATED_KEY_HELPER = "__ir_evaluated_key";
/**
 * (#8167) The front end's helper symbols of a derived class (`dynamic-class-heritage.ts`): its heritage's checks and
 * its `prototype`'s link (`class-values.ts`), the parent's [[Construct]] of `super(…)` and the check of a derived
 * constructor's completion value (`derived-constructors.ts`).
 */
export const CLASS_HERITAGE_HELPER = "__ir_class_heritage";
export const SUPER_CONSTRUCT_HELPER = "__ir_super_construct";
export const SUPER_CONSTRUCT_LIST_HELPER = "__ir_super_construct_list";
export const DERIVED_RESULT_HELPER = "__ir_derived_result";
/** (#8385) The front end's helper symbol for `Type(value) is Object`, a Boolean (`#x in value`, `private-elements.ts`). */
export const IS_OBJECT_HELPER = "__ir_is_object";

/**
 * (#8337) The front end's helper symbol of `new F(…)` with a spread argument (`function-object-lowering.ts`): F's
 * [[Construct]] over the Array of the collected arguments (`dynamic-reflect.ts`).
 */
export const CONSTRUCT_SPREAD_HELPER = "__ir_construct_spread";
/**
 * (#8383) The front end's helper symbol of a rest parameter's value (`arguments-object.ts`): a new Array of an
 * argument vector's arguments from an index on (`dynamic-array-like.ts`).
 */
export const ARGUMENT_ARRAY_HELPER = "__ir_argument_array";

/**
 * The front end's helper symbol of CopyDataProperties (`copy-data-properties.ts`, an object spread or an object rest
 * element): `(target, source, ...excluded)` (`dynamicCopyDataProperties`).
 */
export const COPY_DATA_PROPERTIES_HELPER = "__ir_copy_data_properties";

/** A call or construct whose callee is a realm constructor ({@link realmConstructorOf}). */
export type RealmConstruction = Extract<IrInstr, { kind: "call" | "dyn.construct" }>;
/**
 * (#8593) What a [[Construct]] with a newTarget writes around the step that allocates the built-in's object, `make`:
 * GetPrototypeFromConstructor before it and the link to that prototype after it.
 */
export type Allocation = (make: Arm) => Arm;
/** The allocation of a constructor's own `new`: `make` gives the object the realm's prototype. */
export const ownAllocation: Allocation = (make) => make;
/** What a realm constructor's call or construct is written with: the chain builders and the program's ToString. */
export type RealmConstructionBuilders = ChainBuilders & {
  readonly stringOf: (instr: IrInstr, value: IrValueId, result: IrValueId, held?: readonly CarrierKind[]) => IrInstr[];
  /** ToPrimitive of each once-evaluated value in turn (`conversionBuilders`). */
  readonly primitivesOf: (
    instr: IrInstr,
    values: readonly IrValueId[],
    hint?: ToPrimitiveHint,
  ) => { readonly instrs: IrInstr[]; readonly values: readonly IrValueId[] };
};

/**
 * A realm constructor's argument read as absent where it is missing or `undefined` (an Error's message,
 * RegExpInitialize's pattern and flags): `absent` where it may be, `present` of the value where it is anything else.
 */
export function unlessUndefined(
  b: ChainBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  arms: { readonly absent: Arm; readonly present: (value: IrValueId) => Arm },
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  if (value === undefined) return arms.absent(result);
  if (!b.kinds.kindsOf(value).includes("undefined")) return arms.present(value)(result);
  const isUndefined = b.fresh();
  return [
    ...b.anyKind(instr, ["undefined"], value, isUndefined),
    b.branch(isUndefined, arms.absent, arms.present(value), result, resultType),
  ];
}

/**
 * (#7557) The front end's helper symbol for the realm's built-in caller's body (`realm-builtin-caller.ts`): its
 * operands are the built-in, the call's `this` and the argument vector; the legalization writes the built-ins'
 * identity ladder (`dynamic-builtin-call.ts`).
 */
export const REALM_BUILTIN_CALL_HELPER = "__ir_realm_builtin_call";
export const BUILTIN_CALL_PARAMETERS = ["callee", "receiver", "args"] as const;

/**
 * (#8455) The helper symbol of the shared function that answers a call of a held built-in with the caller's operands
 * (`src/ir/objects/shared-functions.ts`), so the caller's body holds the identity tests and no algorithm. `key` names
 * the algorithm alone, never what else the program holds: a program image is linked by it (#8374).
 */
const BUILTIN_FUNCTION_HELPER = "__ir_realm_builtin:";
export const builtinFunctionHelper = (key: string): string => BUILTIN_FUNCTION_HELPER + key;
export const builtinOfHelper = (symbol: string): string | undefined =>
  symbol.startsWith(BUILTIN_FUNCTION_HELPER) ? symbol.slice(BUILTIN_FUNCTION_HELPER.length) : undefined;

/** The name of the function that holds the algorithm of the built-in `key`. */
export const builtinFunctionName = (key: string): string => `__realm_builtin:${key}`;

/** The name of the function that calls a held built-in by its identity. */
export const REALM_BUILTIN_CALLER_NAME = "__realm_builtin_caller";

export const sharedBuiltinFunction = (symbol: string): SharedFunction | undefined => {
  const key = builtinOfHelper(symbol);
  return key === undefined ? undefined : { name: builtinFunctionName(key), parameters: BUILTIN_CALL_PARAMETERS };
};

/**
 * (#8071) The front end's helper symbol the initializer of a program holding promises ends with: the legalization
 * writes it as the drain of the realm's job queue (`dynamic-promise-jobs.ts`).
 */
export const REALM_DRAIN_JOBS_HELPER = "__ir_realm_drain_jobs";
/** (#9157) The same after an error that ends the start (`drainLastJobs`). */
export const REALM_DRAIN_LAST_JOBS_HELPER = "__ir_realm_drain_last_jobs";
/** (#9257) The host enters the program again: what is due runs. */
export const REALM_RESUME_HELPER = "__ir_realm_resume";

/** The builders a synthesized realm error (a TypeError or a RangeError) is written with. */
export interface RealmErrorBuilders {
  readonly carrier: IrType;
  readonly fresh: () => IrValueId;
  readonly text: (value: string, result: IrValueId, message?: true) => IrInstr;
}

export { REALM_RANGE_ERROR, REALM_TYPE_ERROR, type RealmTypeErrorContract };

/**
 * (#7350 B3e) The errors the legalization raises itself, by the realm contract that builds each, or (#7732) the Error
 * constructor whose `js.object.create-error` does (a SyntaxError, held where the Error family is).
 */
type RealmErrorContract = RealmTypeErrorContract | typeof REALM_RANGE_ERROR | RealmConstructor<"error">;
/**
 * A realm error's message: a constant, or (#7732) the instructions that write a message computed at run time into the
 * string value they are given.
 */
export type RealmErrorMessage = string | ((text: IrValueId) => IrInstr[]);

/** The error `contract` builds, with the string `text` as its message, into `error`. */
function realmErrorValue(
  b: RealmErrorBuilders,
  contract: RealmErrorContract,
  text: IrValueId,
  error: IrValueId,
): IrInstr[] {
  const carried = b.fresh();
  const create = (): IrInstr[] => {
    if (typeof contract === "string") return [realmCall(contract, [carried], error)];
    const selector = b.fresh();
    return [
      { kind: "const", value: { kind: "i32", value: contract.selector }, result: selector, resultType: I32 },
      realmCall("js.object.create-error", [carried, selector], error),
    ];
  };
  return [{ kind: "coerce.to_externref", value: text, result: carried, resultType: b.carrier }, ...create()];
}

/**
 * {@link realmErrorValue} as statements that do not complete. It is the realm's error, thrown under the program's one
 * exception tag: a source `catch` catches it, and (#7354 M2) a catch that reads it reads the error kind of the dynamic
 * value (`dynamic-value-kinds.ts`).
 */
function realmErrorOf(b: RealmErrorBuilders, contract: RealmErrorContract, text: IrValueId): IrInstr[] {
  const error = b.fresh();
  return [
    ...realmErrorValue(b, contract, text, error),
    { kind: "throw", value: error, result: null, resultType: null },
  ];
}

/** {@link realmErrorOf} with `message`. */
function realmError(b: RealmErrorBuilders, contract: RealmErrorContract, message: RealmErrorMessage): IrInstr[] {
  const text = b.fresh();
  return [
    ...(typeof message === "string" ? [b.text(message, text, true)] : message(text)),
    ...realmErrorOf(b, contract, text),
  ];
}

/** (#8853) That TypeError into `error`, not thrown. */
export const typeErrorValue = (b: RealmErrorBuilders, text: IrValueId, error: IrValueId): IrInstr[] =>
  realmErrorValue(b, REALM_TYPE_ERROR, text, error);

/** {@link realmError}, then `answer`: the value of an arm that ends in the throw, which no code reads. */
function realmErrorThen(
  b: RealmErrorBuilders,
  contract: RealmErrorContract,
  message: RealmErrorMessage,
  answer: IrInstr,
): IrInstr[] {
  return [...realmError(b, contract, message), answer];
}

/** A TypeError with `message` ({@link realmError}). */
export const typeError = (b: RealmErrorBuilders, message: string): IrInstr[] =>
  realmError(b, REALM_TYPE_ERROR, message);

/** A RangeError with `message` ({@link realmError}). */
export const rangeError = (b: RealmErrorBuilders, message: RealmErrorMessage): IrInstr[] =>
  realmError(b, REALM_RANGE_ERROR, message);

/** An Error with `message` ({@link realmError}). */
export const plainError = (b: RealmErrorBuilders, message: string): IrInstr[] =>
  realmError(b, realmConstructorId("Error") as RealmConstructor<"error">, message);

/** {@link typeError}, then `answer`. */
export const typeErrorThen = (b: RealmErrorBuilders, message: string, answer: IrInstr): IrInstr[] =>
  realmErrorThen(b, REALM_TYPE_ERROR, message, answer);

/** ToObject's TypeError message for `undefined` or `null`. */
export const TO_OBJECT = "Cannot convert undefined or null to object";

export type ErrorAnswerBuilders = Pick<ChainBuilders, "fresh" | "text" | "intrinsic">;

/** {@link realmErrorThen} answering `undefined` into `result`: the carrier arm of `instr` that throws `message`. */
const realmErrorAnswer = (
  b: ErrorAnswerBuilders,
  contract: RealmErrorContract,
  instr: IrInstr,
  message: RealmErrorMessage,
  result: IrValueId,
): IrInstr[] =>
  realmErrorThen({ ...b, carrier: CARRIER }, contract, message, b.intrinsic(instr, "js.value.undefined", [], result));

/** {@link realmErrorAnswer} of a TypeError, a RangeError, (#7732) a SyntaxError and (#8565) a ReferenceError. */
export const typeErrorAnswer = (
  b: ErrorAnswerBuilders,
  instr: IrInstr,
  message: RealmErrorMessage,
  result: IrValueId,
): IrInstr[] => realmErrorAnswer(b, REALM_TYPE_ERROR, instr, message, result);
export const rangeErrorAnswer = (
  b: ErrorAnswerBuilders,
  instr: IrInstr,
  message: RealmErrorMessage,
  result: IrValueId,
): IrInstr[] => realmErrorAnswer(b, REALM_RANGE_ERROR, instr, message, result);
export const syntaxErrorAnswer = (
  b: ErrorAnswerBuilders,
  instr: IrInstr,
  message: RealmErrorMessage,
  result: IrValueId,
): IrInstr[] =>
  realmErrorAnswer(b, realmConstructorId("SyntaxError") as RealmConstructor<"error">, instr, message, result);
export const referenceErrorAnswer = (
  b: ErrorAnswerBuilders,
  instr: IrInstr,
  message: RealmErrorMessage,
  result: IrValueId,
): IrInstr[] =>
  realmErrorAnswer(b, realmConstructorId("ReferenceError") as RealmConstructor<"error">, instr, message, result);

/**
 * (#8071) `body`, and `caught` of the value it throws in its place: the realm's errors and the source's throws share the
 * program's one exception tag ({@link realmErrorOf}), and an abort is no throw, so none is caught.
 */
export function attempt(
  b: Pick<ObjectStaticBuilders, "fresh" | "slot">,
  name: string,
  body: IrInstr[],
  caught: (error: IrValueId) => IrInstr[],
): IrInstr {
  const payloadSlot = b.slot(name, { kind: "externref" });
  const error = b.fresh();
  return {
    kind: "try",
    body,
    catchClause: {
      payloadSlot,
      body: [{ kind: "slot.read", slotIndex: payloadSlot, result: error, resultType: CARRIER }, ...caught(error)],
    },
    result: null,
    resultType: null,
  };
}

/** The TypeError of the realm constructor `name` when `instr` calls it without `new`; `undefined` for a `new`. */
export const requiresNew = (
  b: ErrorAnswerBuilders,
  instr: RealmConstruction,
  name: string,
  result: IrValueId,
): IrInstr[] | undefined =>
  instr.kind === "dyn.construct" ? undefined : typeErrorAnswer(b, instr, `Constructor ${name} requires 'new'`, result);

/**
 * A sloppy plain function may expose a live arguments object. The ordinary realm cannot supply it. Of the functions that
 * own `caller`, (#9735) Function.prototype owns no `prototype`. `resultType`: the access's answer, (#8005) a Boolean for
 * Reflect.set and a delete.
 */
export function accessFunctionArguments(
  b: RealmErrorBuilders & Pick<ChainBuilders, "branch" | "selectorCall">,
  recv: IrValueId,
  name: string,
  result: IrValueId,
  ordinary: (result: IrValueId) => IrInstr[],
  abort: (reason: string, result: IrValueId) => IrInstr[],
  resultType: IrType = b.carrier,
): IrInstr[] {
  if (name !== "arguments") return ordinary(result);
  const owns = (own: string, held: IrValueId): IrInstr[] => {
    const [text, key] = [b.fresh(), b.fresh()];
    return [b.text(own, text), carried(text, key), ...b.selectorCall("js.object.has-own", [recv, key], 0, held)];
  };
  const [caller, prototype, sloppy] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...owns(SLOPPY_FUNCTION_OWN_CALLER_KEY, caller),
    ...owns("prototype", prototype),
    { kind: "binary", op: "i32.and", lhs: caller, rhs: prototype, result: sloppy, resultType: BOOLEAN },
    b.branch(sloppy, (r) => abort("a function's own arguments object", r), ordinary, result, resultType),
  ];
}

/** (#8634) Whether (a boolean) the ordinary object `value` has the realm brand `brand`, into `result`. */
export const hasBrand = (
  b: Pick<ChainBuilders, "selectorCall">,
  value: IrValueId,
  brand: RealmBrand,
  result: IrValueId,
): IrInstr[] => b.selectorCall("js.object.has-brand", [value], brand, result);

type StringObjectBuilders = Pick<ChainBuilders, "fresh" | "selectorCall" | "intrinsic">;

/**
 * `data` := the realm's `js.object.wrapper-data` of `object`: its primitive where ToObject made it of one, else
 * `undefined`; `absent` carries the `null` the realm answers for no wrapper.
 */
const readWrapperData = (
  b: Pick<ChainBuilders, "selectorCall">,
  object: IrValueId,
  absent: IrValueId,
  data: IrValueId,
): IrInstr[] => [
  { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
  ...b.selectorCall("js.object.wrapper-data", [object, absent], WRAPPER_DATA.slot, data),
];

/**
 * (#7561) The object `object` by the kind of its wrapped primitive (thisXValue), `undefined` for an object that is no
 * wrapper: `arm` of each kind the program admits, with the `data` read, into `result` of `type`. The caller decides
 * what a program without wrappers answers.
 */
export function wrapperKindChain(
  b: Pick<ChainBuilders, "fresh" | "selectorCall" | "admitted" | "kindChain">,
  instr: IrInstr,
  object: IrValueId,
  arm: (kind: CarrierKind, data: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
  type: IrType = STRING,
): IrInstr[] {
  const [absent, data] = [b.fresh(), b.fresh()];
  const slots = b.admitted.filter((kind) => kind === "undefined" || kind in OBJECT_OF_PRIMITIVE);
  return [
    ...readWrapperData(b, object, absent, data),
    ...b.kindChain(instr, data, result, (kind, r) => arm(kind, data, r), slots, type),
  ];
}

/** The test of a String object: its instructions, the Boolean `string`, and the wrapped `data` it reads. */
export interface StringObjectTest {
  readonly instrs: IrInstr[];
  readonly string: IrValueId;
  readonly data: IrValueId;
}

/** Whether the object `object` is a String object (its wrapped data is a string). */
export function isStringObject(b: StringObjectBuilders, instr: IrInstr, object: IrValueId): StringObjectTest {
  const [absent, data, string] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    data,
    string,
    instrs: [...readWrapperData(b, object, absent, data), b.intrinsic(instr, "js.value.is_string", [data], string)],
  };
}

/** Only a nonempty String wrapper has virtual index properties. */
export function stringObjectHasIndices(
  b: StringObjectBuilders,
  instr: IrInstr,
  object: IrValueId,
  indexed: IrValueId,
): IrInstr[] {
  const { data, string, instrs } = isStringObject(b, instr, object);
  const characters = b.fresh();
  return [
    ...instrs,
    b.intrinsic(instr, "js.value.to_boolean", [data], characters),
    { kind: "binary", op: "i32.and", lhs: string, rhs: characters, result: indexed, resultType: BOOLEAN },
  ];
}

export const ARRAY_APPEND_HELPER = "__ir_array_append";
export const ARRAY_SPREAD_HELPER = "__ir_array_spread";
