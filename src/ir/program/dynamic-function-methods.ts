// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557, #7560) §20.2.3 Function.prototype methods and a bound function's [[Call]] (§10.4.1.1), as
 * rungs of the realm's built-in caller (`dynamic-builtin-call.ts`), each only where the source spells the method's
 * name. Each forwarding method ends in Call(F, thisArg, list), which throws the dispatcher's TypeError for a value that is not
 * callable and hands a built-in or bound callee back to the caller. Each list (`call`'s arguments after `thisArg`,
 * `apply`'s, a bound function's) has a run-time length and goes through the dispatcher over an argument vector
 * (`js.closure.apply-arguments`). `apply`'s list is CreateListFromArrayLike (§7.3.19): the runtime's
 * loop (`js.closure.argument-list`) asks the caller for each element ({@link listElementTest}), because Get and the
 * key's string are the program's; it reads a dense array itself.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_ARGUMENT_LIST,
  IR_CLOSURE_BIND,
} from "../core/closure-invocation-callables.js";
import type { BuiltinCall, Call, InPlaceCall } from "./builtin-method-algorithms.js";
import {
  FUNCTION_PROTOTYPE_ID,
  functionPrototypeMethodId,
  type FunctionPrototypeMethod,
} from "./builtin-prototype-keys.js";
import {
  bindsFunctions,
  boundFunctionTest,
  builtinMethodChain,
  functionMethodTest,
  identityTest,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";
import { getIndex } from "./dynamic-index-operations.js";
import { functionSourceText } from "./dynamic-function-operations.js";
import { objectStatic, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { byProxy } from "./proxy-dispatch.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import type { Arm } from "./dynamic-value-chains.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import {
  vectorOf,
  argumentCount,
  argumentOf,
  callbackCall,
  callSpliced,
  callWithList,
  closureCall,
  rangeErrorAnswer,
  realmCall,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { readArrayLikeLength } from "./dynamic-array-like.js";
import { nonNegative } from "./dynamic-number-steps.js";
import {
  IS_OBJECT,
  MEMBER_ACCESS_ARM,
  crossesRealms,
  linksFunctionsToProxies,
  holdsOtherFunctionPrototypes,
  objectKinds,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  I32,
  STRING,
  booleanOf,
  carried,
  difference,
  nullConst,
  numberConst,
} from "./dynamic-value-types.js";
import { FUNCTION_CONSTRUCTOR_KIND } from "../../shared/contracts/function-constructor-kind.js";
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";

/** The legalization's builders with its ToNumber (LengthOfArrayLike). */
export type FunctionMethodBuilders = ObjectStaticBuilders & {
  readonly toNumber: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
};
/** The caller's call: a {@link BuiltinCall} that always has its argument vector. */
export type CallerCall = BuiltinCall & { readonly argumentVector: IrValueId };
/** A rung only the caller tests (`BuiltinRung`, over a {@link CallerCall}). */
export type CallerRung = Pick<BuiltinRung, "name" | "ids"> & {
  readonly test: (b: FunctionMethodBuilders, call: CallerCall) => BuiltinMethodTest;
};

/** The most elements `apply` reads off an array-like: about V8's own limit, whose RangeError a longer one throws. */
const LIST_LIMIT = 120_000;

type ReceiverSite = Pick<InPlaceCall, "instr" | "receiver">;

/** `then` where the call's `this` is callable, else a TypeError, into `result` (IsCallable(func), `apply`'s and `bind`'s step 2). */
function whereCallable(b: ObjectStaticBuilders, call: ReceiverSite, then: Arm, result: IrValueId): IrInstr[] {
  const callable = b.callable(call.instr, call.receiver);
  const notCallable: Arm = (r) =>
    typeErrorAnswer(b, call.instr, "Function.prototype method called on a value that is not a function", r);
  return [...callable.instrs, b.branch(callable.cond, then, notCallable, result, CARRIER)];
}

/** §20.2.3.5. Use the actual receiver even when the realm method was saved or borrowed: a proxy has no text of its own. */
export function functionToString(b: ObjectStaticBuilders, site: ReceiverSite, result: IrValueId): IrInstr[] {
  const unknown: Arm = (r) => b.abort(site.instr, "Function.prototype.toString without source", r);
  return whereCallable(b, site, functionSourceText(b, site.instr, site.receiver, unknown), result);
}

/** §20.2.3.3 Function.prototype.call(thisArg, ...args): Call(`this`, thisArg, the vector's elements after it). */
function call(
  b: ObjectStaticBuilders,
  { receiver, args, argumentVector: vector }: CallerCall,
  result: IrValueId,
): IrInstr[] {
  const none = b.fresh();
  return [nullConst(none), ...callSpliced(b, receiver, args[0]!, vector, 1, none, result)];
}

/**
 * A bound function's [[Call]] (§10.4.1.1): Call of its target with its bound `this` and its bound arguments followed
 * by the call's (`vector`'s). `record` is `[target, boundThis, ...boundArgs]`.
 */
function boundCall(
  b: ObjectStaticBuilders,
  record: IrValueId,
  { argumentVector: vector }: CallerCall,
  result: IrValueId,
): IrInstr[] {
  const [target, thisArg] = [argumentOf(b, record, 0), argumentOf(b, record, 1)];
  return [
    ...target.instrs,
    ...thisArg.instrs,
    ...callSpliced(b, target.value, thisArg.value, record, 2, vector, result),
  ];
}

/**
 * §7.3.19 CreateListFromArrayLike step 6.b–c, for the runtime's loop: the caller called with a null callee (no call of
 * the program passes one), the array-like as `this` and the index as its one argument answers
 * Get(this, index).
 */
function listElementTest(
  b: ObjectStaticBuilders,
  { instr, callee, receiver, argumentVector: vector }: CallerCall,
): BuiltinMethodTest {
  const cond = b.fresh();
  return {
    instrs: [{ kind: "unary", op: "ref.is_null", rand: callee, result: cond, resultType: BOOLEAN }],
    cond,
    answer: (r) => {
      const [argument, index] = [argumentOf(b, vector, 0), b.fresh()];
      return [
        ...argument.instrs,
        b.intrinsic(instr, "js.number.unbox", [argument.value], index),
        ...getIndex(b, receiver, index, r),
      ];
    },
  };
}

/** Check the same limit for an array-like and a forwarded tail. A negative difference denotes an empty tail. */
function withinLimit(b: ObjectStaticBuilders, instr: IrInstr, count: IrValueId, then: Arm): Arm {
  const [limit, short] = [b.fresh(), b.fresh()];
  const overflow: Arm = (r) => rangeErrorAnswer(b, instr, "Maximum call stack size exceeded", r);
  return (result) => [
    numberConst(LIST_LIMIT, limit),
    booleanOf("f64.le", count, limit, short),
    b.branch(short, then, overflow, result, CARRIER),
  ];
}

/** Only %Function.prototype.apply% can take the vector instead of an observable object. */
export function forwardApply(b: ObjectStaticBuilders, call: BuiltinCall, vector: IrValueId, from?: IrValueId): Arm {
  const { instr, receiver, args } = call;
  const invoke = callWithList(receiver, args[0]!);
  const [none, count] = [b.fresh(), b.fresh()];
  if (from === undefined) {
    // An entry without parameters can have a null extras vector.
    const empty: Arm = (r) => callbackCall(b, instr, "apply", receiver, args[0]!, [], r);
    const checked = withinLimit(b, instr, count, invoke(vector));
    const present: Arm = (r) => [argumentCount(vector, count), ...checked(r)];
    const all: Arm = (r) => [
      { kind: "unary", op: "ref.is_null", rand: vector, result: none, resultType: BOOLEAN },
      b.branch(none, empty, present, r, CARRIER),
    ];
    return (r) => whereCallable(b, call, all, r);
  }
  const [length, list] = [b.fresh(), b.fresh()];
  const tail: Arm = (r) => [
    nullConst(none),
    closureCall(IR_CLOSURE_ARGUMENTS, [vector, from, none], list),
    ...invoke(list)(r),
  ];
  const checked = withinLimit(b, instr, length, tail);
  const apply: Arm = (r) => [argumentCount(vector, count), difference(count, from, length), ...checked(r)];
  return (r) => whereCallable(b, call, apply, r);
}

/**
 * §7.3.19 CreateListFromArrayLike(argArray) as the dispatcher's argument list, then `then` over it: an object's or a
 * function's elements up to ToLength(Get(argArray, "length")), read in index order; a TypeError for a primitive, but
 * for an `undefined` or `null` argArray where `nullishIsEmpty` (Function.prototype.apply's step 3: no arguments). A
 * list above {@link LIST_LIMIT} is a RangeError. (#8720) Where no caller is installed to read the elements, every list
 * is the run-time abort.
 */
export function withArgumentList(
  b: FunctionMethodBuilders,
  instr: IrInstr,
  argArray: IrValueId,
  nullishIsEmpty: boolean,
  then: (list: IrValueId) => Arm,
): Arm {
  if (!b.program.sharedBuiltinCaller)
    return (r) => b.abort(instr, "an argument list in a program without top-level code", r);
  const listOf = (count: IrValueId, r: IrValueId): IrInstr[] => {
    const list = b.fresh();
    return [closureCall(IR_CLOSURE_ARGUMENT_LIST, [argArray, count], list), ...then(list)(r)];
  };
  const none: Arm = (r) => {
    const zero = b.fresh();
    return [numberConst(0, zero), ...listOf(zero, r)];
  };
  const arrayLike: Arm = (r) => {
    const count = b.fresh();
    return [
      ...readArrayLikeLength(b, instr, argArray, count).instrs,
      ...withinLimit(b, instr, count, (s) => listOf(count, s))(r),
    ];
  };
  const byList = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    nullishIsEmpty && MEMBER_ACCESS_ARM[kind] === "type-error"
      ? none(r)
      : IS_OBJECT[kind]
        ? arrayLike(r)
        : typeErrorAnswer(b, instr, "CreateListFromArrayLike called on non-object", r);
  return (r) => b.kindChain(instr, argArray, r, byList, b.kinds.kindsOf(argArray), CARRIER);
}

/** §20.2.3.1 Function.prototype.apply(thisArg, argArray): Call(`this`, thisArg, the list of argArray). */
function apply(b: FunctionMethodBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const [thisArg, argArray] = call.args as [IrValueId, IrValueId];
  const invoke = withArgumentList(b, call.instr, argArray, true, callWithList(call.receiver, thisArg));
  return whereCallable(b, call, invoke, result);
}

/**
 * §20.2.3.2 Function.prototype.bind(thisArg, ...args): BoundFunctionCreate of `this` with the call's arguments, which
 * takes the target's [[Prototype]] first ({@link targetPrototype}), whose own `length` (steps 4–6) and `name` (steps
 * 7–9) the realm seeds ({@link seedBoundFunction}; a bound function has no [[Construct]] of its own here).
 */
function bind(b: ObjectStaticBuilders, call: CallerCall, result: IrValueId): IrInstr[] {
  const { argumentVector: vector } = call;
  const create: Arm = (r) => {
    const [bound, length, name, nameValue] = Array.from({ length: 4 }, b.fresh);
    const prototype = targetPrototype(b, call);
    return [
      ...prototype.instrs,
      closureCall(IR_CLOSURE_BIND, [call.receiver, vector], bound),
      ...boundLength(b, call, vector, length),
      ...boundName(b, call, name),
      carried(name, nameValue),
      ...seedBoundFunction(b, bound, nameValue, length),
      ...prototype.linked(bound)(r),
    ];
  };
  return whereCallable(b, call, create, result);
}

/**
 * (#8602) §10.4.1.3 step 1: the [[GetPrototypeOf]] of `bind`'s target, and `linked`, the bound function with it. A fresh
 * bound function has %Function.prototype%, so only a proxy's, (#8368) another function kind's or (#9189) a changed one
 * needs a link ({@link holdsOtherFunctionPrototypes}): the realm links it to a function, an ordinary object, null or,
 * (#9756) where functions may inherit from one, a proxy. Any other prototype is the run-time abort. (#8781) Where the
 * program makes realms, the fresh one's is the reading realm's, so every bound function is linked
 * ({@link linkPrototype}).
 */
function targetPrototype(
  b: ObjectStaticBuilders,
  { instr, receiver }: CallerCall,
): { readonly instrs: IrInstr[]; readonly linked: (bound: IrValueId) => Arm } {
  const realms = crossesRealms(b.program);
  const answered =
    (bound: IrValueId): Arm =>
    (r) => [carried(bound, r)];
  if (!realms && !holdsOtherFunctionPrototypes(b.program) && !b.admitted.includes("proxy"))
    return { instrs: [], linked: answered };
  const prototype = b.fresh();
  const inherits =
    (bound: IrValueId): Arm =>
    (r) => [linkPrototype(bound, prototype), carried(bound, r)];
  const unsupported: Arm = (r) => b.abort(instr, "bind of a function whose [[Prototype]] the realm cannot link", r);
  const byKind =
    (bound: IrValueId) =>
    (kind: CarrierKind, r: IrValueId): IrInstr[] => {
      const links = kind === "function" || kind === "null" || (kind === "proxy" && linksFunctionsToProxies(b.program));
      if (links) return inherits(bound)(r);
      if (!IS_OBJECT[kind]) return unsupported(r);
      const ordinary = b.fresh();
      return [
        realmCall("js.object.is-ordinary-carrier", [prototype], ordinary),
        b.branch(ordinary, inherits(bound), unsupported, r, CARRIER),
      ];
    };
  return {
    instrs: objectStatic(b, instr, "getPrototypeOf", [receiver], prototype),
    linked: (bound) =>
      builtinMethodChain(
        b,
        [() => identityTest(b, instr, FUNCTION_PROTOTYPE_ID, prototype, (realms ? inherits : answered)(bound))],
        (r) => b.answeringProxies.kindChain(instr, prototype, r, byKind(bound), b.kinds.kindsOf(prototype), CARRIER),
        CARRIER,
      ),
  };
}

/**
 * (#8781) `bound`'s [[Prototype]] set to `prototype`, a function, an ordinary object or null. A source closure's own
 * is implicit, the %Function.prototype% of the realm that reads it.
 */
const linkPrototype = (bound: IrValueId, prototype: IrValueId): IrInstr =>
  realmCall("js.object.link-constructor-heritage", [bound, prototype]);

/** (#8781) `fn` linked to the running realm's %Function.prototype% ({@link linkPrototype}). */
function ownRealmsPrototype(b: ObjectStaticBuilders, fn: IrValueId): IrInstr[] {
  const prototype = b.fresh();
  return [...b.realmIntrinsic(FUNCTION_PROTOTYPE_ID, prototype), linkPrototype(fn, prototype)];
}

/**
 * The realm's seeding of the bound function `bound` with its own `name` (the carrier `nameValue`) and `length`, as it
 * seeds a source function's (`js.object.init-source-function`): no [[Construct]], no `prototype`, no own `caller`, and
 * the text of a built-in (§20.2.3.5 step 3).
 */
export function seedBoundFunction(
  b: Pick<ObjectStaticBuilders, "fresh" | "text">,
  bound: IrValueId,
  nameValue: IrValueId,
  length: IrValueId,
): IrInstr[] {
  const [none, no, text, textValue] = Array.from({ length: 4 }, b.fresh);
  return [
    { kind: "const", value: { kind: "i32", value: FUNCTION_CONSTRUCTOR_KIND.none }, result: none, resultType: I32 },
    { kind: "const", value: { kind: "bool", value: false }, result: no, resultType: BOOLEAN },
    b.text(NATIVE_FUNCTION_SOURCE, text),
    carried(text, textValue),
    realmCall("js.object.init-source-function", [bound, nameValue, length, none, no, textValue]),
  ];
}

/**
 * Steps 4–6: where the target has an own `length` that is a Number, max(0, ToIntegerOrInfinity(it) − the bound
 * argument count (the vector's elements after `thisArg`)); else 0.
 */
function boundLength(b: ObjectStaticBuilders, call: BuiltinCall, vector: IrValueId, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [value, has, count, one, after, bound] = Array.from({ length: 6 }, b.fresh);
  const length = getNamedOf(b, receiver, "length", value);
  const remaining = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "number") return [numberConst(0, r)];
    const [target, whole, left] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.number.unbox", [value], target),
      { kind: "unary", op: "f64.trunc", rand: target, result: whole, resultType: F64 },
      { kind: "binary", op: "f64.sub", lhs: whole, rhs: bound, result: left, resultType: F64 },
      ...nonNegative(b, left, r),
    ];
  };
  return [
    ...length.instrs,
    argumentCount(vector, count),
    numberConst(1, one),
    { kind: "binary", op: "f64.sub", lhs: count, rhs: one, result: after, resultType: F64 },
    ...nonNegative(b, after, bound),
    ...ownsProperty(b, instr, receiver, length.key)(has),
    b.branch(
      has,
      (r) => [length.get, ...b.kindChain(instr, value, r, remaining, b.kinds.kindsOf(value), F64)],
      (r) => [numberConst(0, r)],
      result,
      F64,
    ),
  ];
}

/** §7.3.13 HasOwnProperty(`object`, `key`), a Boolean: a proxy's is whether its [[GetOwnProperty]] answers one. */
const ownsProperty = (b: ObjectStaticBuilders, instr: Call, object: IrValueId, key: IrValueId): Arm =>
  byProxy(
    b,
    instr,
    object,
    (proxy) => (r) => {
      const descriptor = b.fresh();
      return [
        ...objectStatic(b, instr, "getOwnPropertyDescriptor", [proxy, key], descriptor),
        ...b.anyKind(instr, objectKinds(b.admitted), descriptor, r),
      ];
    },
    (ordinary) => (r) => b.selectorCall("js.object.has-own", [ordinary, key], 0, r),
    BOOLEAN,
  );

/** Steps 7–9: "bound " followed by Get(target, "name") where it is a String, else "bound ". */
function boundName(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = b.fresh();
  const name = getNamedOf(b, call.receiver, "name", value);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "string") return [b.text("bound ", r)];
    const [prefix, text] = [b.fresh(), b.fresh()];
    return [
      b.text("bound ", prefix),
      b.intrinsic(call.instr, "js.value.as_string", [value], text),
      b.concat(prefix, text, r),
    ];
  };
  return [...name.instrs, name.get, ...b.kindChain(call.instr, value, result, arm, b.kinds.kindsOf(value), STRING)];
}

/**
 * The caller's rungs for Function.prototype's methods, in the order it tests them: the list loop's element read where
 * the source spells `apply` or may build another argument list through it (`argumentLists`: (#7979) Reflect.apply or
 * Reflect.construct, (#8347) a RegExp replace's function replacement); a bound function's [[Call]] where it spells
 * `bind`; then `call`, `apply`, `bind` and `toString`, each
 * where it is spelled (a method call `f.call(…)` reaches the caller through the dispatcher's built-in arm, so no site
 * tests them).
 */
export function functionMethodRungs(program: LegalizationProgram): CallerRung[] {
  // A conversion calls another realm's `toString` through its value (#9218).
  const spelled = (name: FunctionPrototypeMethod) =>
    program.objects.prototypeMethodNames.has(name) || (name === "toString" && crossesRealms(program));
  const rungs: CallerRung[] = [];
  if (spelled("apply") || program.objects.argumentLists) rungs.push({ ids: [], test: listElementTest });
  if (bindsFunctions(program))
    rungs.push({
      ids: [],
      test: (b, site) => boundFunctionTest(b, site.callee, (record) => (r) => boundCall(b, record, site, r)),
    });
  const method = (
    name: FunctionPrototypeMethod,
    algorithm: (b: FunctionMethodBuilders, call: CallerCall, result: IrValueId) => IrInstr[],
  ) => {
    if (spelled(name))
      rungs.push({
        name,
        ids: [functionPrototypeMethodId(name)],
        test: (b, site) => functionMethodTest(b, site.instr, name, site.callee, (r) => algorithm(b, site, r)),
      });
  };
  method("call", call);
  method("apply", apply);
  method("bind", bind);
  method("toString", functionToString);
  return rungs;
}

/** Bind private state to a non-constructible realm algorithm with an anonymous public name. */
export function anonymousBuiltin(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { id, length }: { id: string; length: number },
  state: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [absent, target, bindings, name, nameValue, count] = Array.from({ length: 6 }, b.fresh);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...b.realmIntrinsic(id, target),
    ...vectorOf(b, [absent, ...state], bindings),
    closureCall(IR_CLOSURE_BIND, [target, bindings], result),
    b.text("", name),
    carried(name, nameValue),
    numberConst(length, count),
    ...seedBoundFunction(b, result, nameValue, count),
    // (#8781) The realm that makes it may not be the one that reads it.
    ...(crossesRealms(b.program) ? ownRealmsPrototype(b, result) : []),
  ];
}
