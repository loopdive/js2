// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557, #7560) §20.2.3 Function.prototype's `call`, `apply` and `bind` and a bound function's [[Call]] (§10.4.1.1), as
 * rungs of the realm's built-in caller (`dynamic-builtin-call.ts`), each only where the source spells the method's
 * name. Every one ends in Call(F, thisArg, list), which throws the dispatcher's TypeError for a value that is not
 * callable and hands a built-in or bound callee back to the caller. `call` passes the arguments the caller already
 * read through the dispatcher's methods, which every program that calls has. A list of run-time length (`apply`'s, a
 * bound function's) goes through the dispatcher over an argument vector (`js.closure.apply-arguments`), which only a
 * program that spells `apply` or `bind` carries. `apply`'s list is CreateListFromArrayLike (§7.3.19): the runtime's
 * loop (`js.closure.argument-list`) asks the caller for each element ({@link listElementTest}), because Get and the
 * key's string are the program's.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import {
  IR_CLOSURE_APPLY_ARGUMENTS,
  IR_CLOSURE_ARGUMENT,
  IR_CLOSURE_ARGUMENT_COUNT,
  IR_CLOSURE_ARGUMENT_LIST,
  IR_CLOSURE_ARGUMENTS,
  IR_CLOSURE_BIND,
  irClosureMethodReference,
} from "../core/closure-invocation-callables.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { functionPrototypeMethodId, type FunctionPrototypeMethod } from "./builtin-prototype-keys.js";
import {
  bindsFunctions,
  boundFunctionTest,
  builtinMethodChain,
  functionMethodTest,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import type { Arm } from "./dynamic-value-chains.js";
import { unlessStringObject } from "./own-property-guards.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { IS_OBJECT, MEMBER_ACCESS_ARM, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { countedLoop, number, type LoopConstants } from "./slot-instrs.js";

/** The legalization's builders with its ToNumber (LengthOfArrayLike). */
export type FunctionMethodBuilders = ObjectStaticBuilders & {
  readonly toNumber: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
};
/** The caller's call: a {@link BuiltinCall} with its argument vector and the vector's first elements. */
export interface CallerCall extends BuiltinCall {
  readonly vector: IrValueId;
  readonly values: readonly IrValueId[];
}
/** A rung only the caller tests (`BuiltinRung`, over a {@link CallerCall}). */
export type CallerRung = Pick<BuiltinRung, "name" | "ids"> & {
  readonly test: (b: FunctionMethodBuilders, call: CallerCall) => BuiltinMethodTest;
};

/** The most arguments after `thisArg` a `call` passes on; a call with more is the run-time abort. */
export const CALL_ARGUMENTS = 3;
/**
 * The most elements `apply` reads off an array-like; a longer one is the run-time abort (an engine's own limit is
 * above it, and its RangeError is not modelled).
 */
const LIST_LIMIT = 10_000;
const STRING: IrType = Object.freeze({ kind: "string" });

/** The caller-route callable `symbol` on `args`, into `result`. */
export const closureCall = (
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId,
  resultType = CARRIER,
): IrInstr => ({
  kind: "call",
  target: irIntrinsicFuncRef(symbol),
  args,
  result,
  resultType,
});
/** The number of elements of the argument vector `vector`, into `result`. */
export const argumentCount = (vector: IrValueId, result: IrValueId): IrInstr =>
  closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], result, F64);
/** Element `index` of the argument vector `vector` (`undefined` past its end). */
export function argumentOf(b: ObjectStaticBuilders, vector: IrValueId, index: number) {
  const [position, value] = [b.fresh(), b.fresh()];
  return { value, instrs: [number(index, position), closureCall(IR_CLOSURE_ARGUMENT, [vector, position], value)] };
}

/** {@link countedLoop} over the built-in caller's argument `vector` of `count` elements: `body` gets each element. */
export function forEachArgument(
  b: ObjectStaticBuilders,
  vector: IrValueId,
  count: IrValueId,
  slot: number,
  body: (argument: IrValueId, index: IrValueId, constants: LoopConstants) => IrInstr[],
): IrInstr[] {
  return countedLoop(b, count, slot, (index, constants) => {
    const argument = b.fresh();
    return [closureCall(IR_CLOSURE_ARGUMENT, [vector, index], argument), ...body(argument, index, constants)];
  });
}

/** max(0, `value`) into `result` (NaN gives 0). */
function nonNegative(b: ObjectStaticBuilders, value: IrValueId, result: IrValueId): IrInstr[] {
  const [zero, positive] = [b.fresh(), b.fresh()];
  return [
    number(0, zero),
    { kind: "binary", op: "f64.gt", lhs: value, rhs: zero, result: positive, resultType: BOOLEAN },
    b.branch(
      positive,
      // `value + 0` is `value` itself for a positive value: the arm's own copy of it.
      (r) => [{ kind: "binary", op: "f64.add", lhs: value, rhs: zero, result: r, resultType: F64 }],
      (r) => [number(0, r)],
      result,
      F64,
    ),
  ];
}

/** Get(`object`, `name`) into `result`, and the key it reads. */
function getNamed(b: ObjectStaticBuilders, object: IrValueId, name: string, result: IrValueId) {
  const [text, key] = [b.fresh(), b.fresh()];
  return {
    key,
    instrs: [b.text(name, text), carried(text, key)],
    get: realmCall("js.object.get", [object, key, object], result),
  };
}

/** Read and coerce `length` once. The caller applies its limit to this nonnegative integral value. */
export function readArrayLikeLength(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [value, converted, whole] = Array.from({ length: 3 }, b.fresh);
  const length = getNamed(b, object, "length", value);
  return [
    ...length.instrs,
    length.get,
    ...b.toNumber(instr, value, converted),
    { kind: "unary", op: "f64.trunc", rand: converted, result: whole, resultType: F64 },
    ...nonNegative(b, whole, result),
  ];
}

/** `then` where the call's `this` is callable, else a TypeError, into `result` (IsCallable(func), `apply`'s and `bind`'s step 2). */
function whereCallable(b: ObjectStaticBuilders, call: BuiltinCall, then: Arm, result: IrValueId): IrInstr[] {
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    kind === "function"
      ? then(r)
      : typeErrorThen(
          { ...b, carrier: CARRIER },
          "Function.prototype method called on a value that is not a function",
          b.intrinsic(call.instr, "js.value.undefined", [], r),
        );
  return b.kindChain(call.instr, call.receiver, result, arm, b.kinds.kindsOf(call.receiver), CARRIER);
}

/**
 * §20.2.3.3 Function.prototype.call(thisArg, ...args): Call(`this`, thisArg, args), the dispatcher's call of `this`
 * with as many of `values` (the vector's first elements) as the vector holds after `thisArg`.
 */
function call(b: ObjectStaticBuilders, { instr, receiver, values, vector }: CallerCall, result: IrValueId): IrInstr[] {
  const count = b.fresh();
  const passing = Array.from({ length: CALL_ARGUMENTS + 1 }, (_, passed) => (): BuiltinMethodTest => {
    const [bound, cond] = [b.fresh(), b.fresh()];
    return {
      instrs: [
        number(passed + 1, bound),
        { kind: "binary", op: "f64.le", lhs: count, rhs: bound, result: cond, resultType: BOOLEAN },
      ],
      cond,
      answer: (r) => [
        {
          kind: "call",
          target: irClosureMethodReference(passed),
          args: [values[0]!, receiver, ...values.slice(1, 1 + passed)],
          result: r,
          resultType: CARRIER,
        },
      ],
    };
  });
  return [
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
    ...builtinMethodChain(
      b,
      passing,
      (r) => b.abort(instr, `Function.prototype.call with more than ${CALL_ARGUMENTS} arguments after thisArg`, r),
      CARRIER,
    )(result),
  ];
}

/**
 * A bound function's [[Call]] (§10.4.1.1): Call of its target with its bound `this` and its bound arguments followed
 * by the call's (`vector`'s). `record` is `[target, boundThis, ...boundArgs]`.
 */
function boundCall(b: ObjectStaticBuilders, record: IrValueId, { vector }: CallerCall, result: IrValueId): IrInstr[] {
  const [target, thisArg] = [argumentOf(b, record, 0), argumentOf(b, record, 1)];
  const [start, list] = [b.fresh(), b.fresh()];
  return [
    ...target.instrs,
    ...thisArg.instrs,
    number(2, start),
    closureCall(IR_CLOSURE_ARGUMENTS, [record, start, vector], list),
    closureCall(IR_CLOSURE_APPLY_ARGUMENTS, [target.value, thisArg.value, list], result),
  ];
}

/**
 * §7.3.19 CreateListFromArrayLike step 6.b–c, for the runtime's loop: the caller called with a null callee (no call of
 * the program passes one), the array-like as `this` and the index as its one argument answers
 * Get(this, ToString(index)).
 */
function listElementTest(b: ObjectStaticBuilders, { instr, callee, receiver, vector }: CallerCall): BuiltinMethodTest {
  const cond = b.fresh();
  return {
    instrs: [{ kind: "unary", op: "ref.is_null", rand: callee, result: cond, resultType: BOOLEAN }],
    cond,
    answer: (r) => {
      const index = argumentOf(b, vector, 0);
      const [text, key] = [b.fresh(), b.fresh()];
      b.kinds.learn(index.value, ["number"]);
      return [
        ...index.instrs,
        ...b.stringOf(instr, index.value, text),
        carried(text, key),
        realmCall("js.object.get", [receiver, key, receiver], r),
      ];
    },
  };
}

/**
 * §20.2.3.1 Function.prototype.apply(thisArg, argArray): no arguments for an `undefined` or `null` argArray;
 * CreateListFromArrayLike's TypeError for any other primitive; an object's or a function's elements up to
 * ToLength(Get(argArray, "length")), read in index order. An object whose own index properties the realm lacks
 * (a String object, `unlessStringObject`) and a list above {@link LIST_LIMIT} are the run-time abort.
 */
function apply(b: FunctionMethodBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [thisArg, argArray] = call.args as [IrValueId, IrValueId];
  const callWith = (count: IrValueId, r: IrValueId): IrInstr[] => {
    const list = b.fresh();
    return [
      closureCall(IR_CLOSURE_ARGUMENT_LIST, [argArray, count], list),
      closureCall(IR_CLOSURE_APPLY_ARGUMENTS, [receiver, thisArg, list], r),
    ];
  };
  const none: Arm = (r) => {
    const zero = b.fresh();
    return [number(0, zero), ...callWith(zero, r)];
  };
  const arrayLike: Arm = (r) => {
    const [count, limit, short] = Array.from({ length: 3 }, b.fresh);
    return [
      ...readArrayLikeLength(b, instr, argArray, count),
      number(LIST_LIMIT, limit),
      { kind: "binary", op: "f64.le", lhs: count, rhs: limit, result: short, resultType: BOOLEAN },
      b.branch(
        short,
        (s) => callWith(count, s),
        (s) => b.abort(instr, `Function.prototype.apply with a list of more than ${LIST_LIMIT} elements`, s),
        r,
        CARRIER,
      ),
    ];
  };
  const byList = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    MEMBER_ACCESS_ARM[kind] === "type-error"
      ? none(r)
      : IS_OBJECT[kind]
        ? unlessStringObject(b, instr, b.program, argArray, undefined, arrayLike)(r)
        : typeErrorThen(
            { ...b, carrier: CARRIER },
            "CreateListFromArrayLike called on non-object",
            b.intrinsic(instr, "js.value.undefined", [], r),
          );
  return whereCallable(
    b,
    call,
    (r) => b.kindChain(instr, argArray, r, byList, b.kinds.kindsOf(argArray), CARRIER),
    result,
  );
}

/**
 * §20.2.3.2 Function.prototype.bind(thisArg, ...args): BoundFunctionCreate of `this` with the call's arguments, whose
 * own `length` (steps 4–6) and `name` (steps 7–9) the realm seeds as it seeds a source function's
 * (`js.object.init-function`; a bound function has no [[Construct]] of its own here, no `prototype` and no own
 * `caller`).
 */
function bind(b: ObjectStaticBuilders, call: CallerCall, result: IrValueId): IrInstr[] {
  const { vector } = call;
  const create: Arm = (r) => {
    const [bound, length, name, nameValue, no] = Array.from({ length: 5 }, b.fresh);
    return [
      closureCall(IR_CLOSURE_BIND, [call.receiver, vector], bound),
      ...boundLength(b, call, vector, length),
      ...boundName(b, call, name),
      carried(name, nameValue),
      { kind: "const", value: { kind: "bool", value: false }, result: no, resultType: BOOLEAN },
      realmCall("js.object.init-function", [bound, nameValue, length, no, no]),
      carried(bound, r),
    ];
  };
  return whereCallable(b, call, create, result);
}

/**
 * Steps 4–6: where the target has an own `length` that is a Number, max(0, ToIntegerOrInfinity(it) − the bound
 * argument count (the vector's elements after `thisArg`)); else 0.
 */
function boundLength(b: ObjectStaticBuilders, call: BuiltinCall, vector: IrValueId, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [value, has, count, one, after, bound] = Array.from({ length: 6 }, b.fresh);
  const length = getNamed(b, receiver, "length", value);
  const remaining = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "number") return [number(0, r)];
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
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
    number(1, one),
    { kind: "binary", op: "f64.sub", lhs: count, rhs: one, result: after, resultType: F64 },
    ...nonNegative(b, after, bound),
    ...b.selectorCall("js.object.has-own", [receiver, length.key], 0, has),
    b.branch(
      has,
      (r) => [length.get, ...b.kindChain(instr, value, r, remaining, b.kinds.kindsOf(value), F64)],
      (r) => [number(0, r)],
      result,
      F64,
    ),
  ];
}

/** Steps 7–9: "bound " followed by Get(target, "name") where it is a String, else "bound ". */
function boundName(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = b.fresh();
  const name = getNamed(b, call.receiver, "name", value);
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
 * the source spells `apply`; a bound function's [[Call]] where it spells `bind`; then `call`, `apply` and `bind`, each
 * where it is spelled (a method call `f.call(…)` reaches the caller through the dispatcher's built-in arm, so no site
 * tests them).
 */
export function functionMethodRungs(program: LegalizationProgram): CallerRung[] {
  const spelled = (name: FunctionPrototypeMethod) => program.objects.prototypeMethodNames.has(name);
  const method = (
    name: FunctionPrototypeMethod,
    algorithm: (b: FunctionMethodBuilders, call: CallerCall, result: IrValueId) => IrInstr[],
  ): CallerRung[] =>
    spelled(name)
      ? [
          {
            name,
            ids: [functionPrototypeMethodId(name)],
            test: (b, site) => functionMethodTest(b, site.instr, name, site.callee, (r) => algorithm(b, site, r)),
          },
        ]
      : [];
  return [
    ...(spelled("apply") ? [{ ids: [], test: listElementTest }] : []),
    ...(bindsFunctions(program)
      ? [
          {
            ids: [],
            test: (b: FunctionMethodBuilders, site: CallerCall) =>
              boundFunctionTest(b, site.callee, (record) => (r) => boundCall(b, record, site, r)),
          },
        ]
      : []),
    ...method("call", call),
    ...method("apply", apply),
    ...method("bind", bind),
  ];
}
