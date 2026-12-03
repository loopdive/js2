// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1, #7561) The realm's built-in methods the dispatcher cannot call, answered where a call may reach one: in
 * OrdinaryToPrimitive (`ordinary-to-primitive.ts`), in P1's method call (`dynamic-prototype-methods.ts`) and in the
 * folded object tag (`dynamic-object-tag-call.ts`). Each is a
 * {@link BuiltinMethodTest} on the method the call read: by identity with the realm's function object (an
 * Object.prototype method, Error.prototype.toString), or for the wrappers' `valueOf` and `toString` (§22.1.3.35 /
 * §22.1.3.29, §21.1.3.7 / §21.1.3.6, §20.3.3.3 / §20.3.3.2) through the realm: `js.object.wrapper-data` answers
 * thisXValue(this) where the method is a held prototype's of that name, and `null` for any other method; `toString`
 * then answers ToString of that primitive. A call tests them in turn ({@link builtinMethodChain}), so an override of
 * any of them is a source function the dispatcher calls.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { IR_CLOSURE_BOUND } from "../core/closure-invocation-callables.js";
import {
  ERROR_TO_STRING_ID,
  WRAPPER_DATA,
  WRAPPER_OF_PRIMITIVE,
  functionPrototypeMethodId,
  objectPrototypeMethodId,
  wrapperMethodId,
  type FunctionPrototypeMethod,
} from "./builtin-prototype-keys.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  MEMBER_ACCESS_ARM,
  holdsFamily,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import { objectTagOf } from "./dynamic-object-tag.js";
import { numberToStringRadix, type RadixArgument } from "./number-to-string-radix.js";
import { bigintMethodAnswer, bigintMethodId } from "./dynamic-bigint.js";

/** A built-in method a call may reach: whether the method read is it (`instrs` into `cond`), and its answer. */
export interface BuiltinMethodTest {
  readonly instrs: IrInstr[];
  readonly cond: IrValueId;
  readonly answer: (result: IrValueId) => IrInstr[];
}
type Arm = (result: IrValueId) => IrInstr[];

/** The legalization's builders the tests are written with: the chains and the program's ToString. */
export type BuiltinMethodBuilders = ChainBuilders & {
  readonly stringOf: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
};

const PRIMITIVES = Object.keys(WRAPPER_OF_PRIMITIVE) as CarrierKind[];

/** Whether `method` is the realm's function object `id` (SameValue), answering `answer`. */
export function identityTest(
  b: ChainBuilders,
  instr: IrInstr,
  id: string,
  method: IrValueId,
  answer: Arm,
): BuiltinMethodTest {
  const [builtin, cond] = [b.fresh(), b.fresh()];
  return {
    instrs: [...b.realmIntrinsic(id, builtin), b.intrinsic(instr, "js.value.strict_eq", [method, builtin], cond)],
    cond,
    answer,
  };
}

/**
 * The kinds the `this` of a built-in's call may hold: any for a `detached` call (the built-in caller's); else never
 * `undefined` or `null`, since the [[Get]] that read the callee of a method call threw for them and ToPrimitive
 * converts an object.
 */
export const receiverKinds = (b: ChainBuilders, receiver: IrValueId, detached: boolean): readonly CarrierKind[] =>
  b.kinds.kindsOf(receiver).filter((kind) => detached || MEMBER_ACCESS_ARM[kind] !== "type-error");

/**
 * The wrappers' method `name` called on `receiver` through `method`, read under that name (read under another name it
 * is no such call: the dispatcher's built-in arm aborts). `radix`: the call's argument, which (#7350 B3e)
 * Number.prototype.toString reads as its radix (`number-to-string-radix.ts`; String's and Boolean's `toString` ignore
 * it).
 */
function wrapperMethodTest(
  b: BuiltinMethodBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  name: "valueOf" | "toString",
  method: IrValueId,
  receiver: IrValueId,
  radix: RadixArgument | undefined,
): BuiltinMethodTest {
  const [value, absent, cond, primitive] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(primitive, PRIMITIVES);
  const text: Arm = (r) => {
    const string = b.fresh();
    return [...b.stringOf(instr, primitive, string), carried(string, r)];
  };
  const answer: Arm = (r) =>
    name === "valueOf"
      ? [carried(primitive, r)]
      : radix === undefined
        ? text(r)
        : b.kindChain(
            instr,
            primitive,
            r,
            (kind, s) =>
              kind === "number" ? numberToStringRadix(b, instr, program, primitive, radix, text)(s) : text(s),
            PRIMITIVES,
            CARRIER,
          );
  return {
    instrs: [
      ...b.selectorCall("js.object.wrapper-data", [receiver, method], WRAPPER_DATA[name], value),
      ...b.anyKind(instr, ["null"], value, absent),
      { kind: "unary", op: "i32.eqz", rand: absent, result: cond, resultType: BOOLEAN },
    ],
    cond,
    answer: (r) => [carried(value, primitive), ...answer(r)],
  };
}

/**
 * (§20.5.3.4) Error.prototype.toString of `receiver`: the realm's for an object; a TypeError for a primitive, which
 * reaches it only where a program can write it to a wrapper prototype or (#7557) call it with any `this` (`primitives`).
 */
function errorToString(b: ChainBuilders, instr: IrInstr, receiver: IrValueId, primitives: boolean): Arm {
  const object: Arm = (r) => [realmCall("js.object.error-to-string", [receiver], r)];
  if (!primitives) return object;
  return (r) =>
    b.kindChain(
      instr,
      receiver,
      r,
      (kind, s) =>
        IS_OBJECT[kind]
          ? object(s)
          : typeErrorThen(
              { ...b, carrier: CARRIER },
              "Error.prototype.toString requires that 'this' be an Object",
              b.intrinsic(instr, "js.value.undefined", [], s),
            ),
      b.kinds.kindsOf(receiver),
      CARRIER,
    );
}

/** §20.1.3.6 Object.prototype.toString's answer: the tag of `receiver` (of `kinds`). */
export const tagAnswer =
  (
    b: ChainBuilders,
    program: LegalizationProgram,
    instr: IrInstr,
    receiver: IrValueId,
    kinds: readonly CarrierKind[] = b.kinds.kindsOf(receiver),
  ): Arm =>
  (r) => {
    const tag = b.fresh();
    return [...objectTagOf(b, program, instr, receiver, tag, kinds), carried(tag, r)];
  };

/**
 * (#7574) Object.prototype's `toString` (§20.1.3.6, the tag of `receiver`) and `valueOf` (§20.1.3.7: ToObject of
 * `receiver`, the Object constructor's own (`toObjectOf`): its TypeError for `undefined` and `null`, which only a
 * `detached` call's `this` can be ({@link receiverKinds}), a primitive's wrapper where the realm holds its prototype,
 * else the run-time abort) called on `receiver` (of `kinds`) through `method`.
 */
function objectPrototypeMethodTest(
  b: BuiltinMethodBuilders,
  call: ConversionCall,
  program: LegalizationProgram,
  name: "valueOf" | "toString",
): BuiltinMethodTest {
  const { instr, method, receiver } = call;
  const answer: Arm =
    name === "toString"
      ? tagAnswer(b, program, instr, receiver, thisOf(call, b.kinds.kindsOf(receiver)))
      : (r) =>
          b.kindChain(
            instr,
            receiver,
            r,
            (kind, s) => {
              if (MEMBER_ACCESS_ARM[kind] === "type-error")
                return typeErrorThen(
                  { ...b, carrier: CARRIER },
                  "Cannot convert undefined or null to object",
                  b.intrinsic(instr, "js.value.undefined", [], s),
                );
              const object = toObjectOf(b, receiver, kind, s);
              return object && (object.wrapper === undefined || program.objects.wrappers.has(object.wrapper))
                ? object.instrs
                : b.abort(instr, "Object.prototype.valueOf of a primitive whose wrapper the realm does not hold", s);
            },
            thisKinds(b, call),
            CARRIER,
          );
  return identityTest(b, instr, objectPrototypeMethodId(name), method, answer);
}

/**
 * A call of a conversion method read as `method`: its `this`, the argument Number.prototype.toString reads as its
 * radix, and (#7557) whether `this` may be any value (`detached`: the built-in caller's).
 */
export interface ConversionCall {
  readonly instr: IrInstr;
  readonly method: IrValueId;
  readonly receiver: IrValueId;
  readonly radix?: RadixArgument;
  readonly detached?: boolean;
  /**
   * (#7732) Kinds `this` provably does not hold beyond its value's: OrdinaryToPrimitive's receiver is the object it
   * converts, never a BigInt. Excluding every primitive kind there would narrow every program's chains, and their bytes;
   * excluding the BigInt alone leaves the programs that hold none as they were.
   */
  readonly notThis?: readonly CarrierKind[];
}
/** `kinds` without the kinds `call`'s `this` provably does not hold. */
const thisOf = (call: ConversionCall, kinds: readonly CarrierKind[]): readonly CarrierKind[] =>
  call.notThis === undefined ? kinds : kinds.filter((kind) => !call.notThis!.includes(kind));
/** The kinds `this` of `call` may hold ({@link receiverKinds}). */
const thisKinds = (b: ChainBuilders, call: ConversionCall): readonly CarrierKind[] =>
  thisOf(call, receiverKinds(b, call.receiver, call.detached === true));
/** A conversion method the realm holds: the catalog ids of its function objects, and its test at a call. */
export interface ConversionMethod {
  readonly ids: readonly string[];
  readonly test: (b: BuiltinMethodBuilders, call: ConversionCall) => BuiltinMethodTest;
}

/**
 * The realm's conversion methods a method read under `name` may be, in the order a call tests them:
 * Error.prototype.toString where a value may be an error, a wrapper prototype's `valueOf` / `toString` where a value
 * may be a wrapper, (#7732) BigInt.prototype's where a value may be a BigInt, (#7574) Object.prototype's where the
 * program can obtain the root. The one list OrdinaryToPrimitive,
 * P1's call, the object tag and (#7557) the built-in caller share.
 */
export function conversionMethods(program: LegalizationProgram, name: string): ConversionMethod[] {
  if (name !== "valueOf" && name !== "toString") return [];
  const wrappers = [...program.objects.wrappers];
  return [
    ...(name === "toString" && holdsFamily(program, "error")
      ? [
          {
            ids: [ERROR_TO_STRING_ID],
            test: (b: BuiltinMethodBuilders, { instr, method, receiver, detached }: ConversionCall) =>
              identityTest(
                b,
                instr,
                ERROR_TO_STRING_ID,
                method,
                errorToString(b, instr, receiver, detached === true || wrappers.length > 0),
              ),
          },
        ]
      : []),
    ...(wrappers.length > 0
      ? [
          {
            ids: wrappers.map((wrapper) => wrapperMethodId(wrapper, name)),
            test: (b: BuiltinMethodBuilders, { instr, method, receiver, radix }: ConversionCall) =>
              wrapperMethodTest(b, instr, program, name, method, receiver, radix),
          },
        ]
      : []),
    ...(holdsFamily(program, "bigint")
      ? [
          {
            ids: [bigintMethodId(name)],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) =>
              identityTest(
                b,
                call.instr,
                bigintMethodId(name),
                call.method,
                bigintMethodAnswer(b, call.instr, name, call.receiver, thisKinds(b, call), call.radix),
              ),
          },
        ]
      : []),
    ...(holdsFamily(program, "object")
      ? [
          {
            ids: [objectPrototypeMethodId(name)],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) => objectPrototypeMethodTest(b, call, program, name),
          },
        ]
      : []),
  ];
}

/** {@link conversionMethods}' tests at `call`. */
export const conversionMethodTests = (
  b: BuiltinMethodBuilders,
  program: LegalizationProgram,
  name: string,
  call: ConversionCall,
): (() => BuiltinMethodTest)[] =>
  conversionMethods(program, name).map(
    ({ test }) =>
      () =>
        test(b, call),
  );

/** (#7557, #7560) Whether `callee` is the realm's `Function.prototype.<name>` (§20.2.3), answering `answer`. */
export const functionMethodTest = (
  b: ChainBuilders,
  instr: IrInstr,
  name: FunctionPrototypeMethod,
  callee: IrValueId,
  answer: Arm,
): BuiltinMethodTest => identityTest(b, instr, functionPrototypeMethodId(name), callee, answer);

/**
 * (#7560) Whether `value` is a bound function (§10.4.1), answering `answer` over its record
 * `[target, boundThis, ...boundArgs]` (`js.closure.bound`, null for any other value). Only a program that spells
 * `bind` can hold one ({@link bindsFunctions}).
 */
export function boundFunctionTest(
  b: ChainBuilders,
  value: IrValueId,
  answer: (record: IrValueId) => Arm,
): BuiltinMethodTest {
  const [record, unbound, cond] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    instrs: [
      {
        kind: "call",
        target: irIntrinsicFuncRef(IR_CLOSURE_BOUND),
        args: [value],
        result: record,
        resultType: CARRIER,
      },
      { kind: "unary", op: "ref.is_null", rand: record, result: unbound, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: unbound, result: cond, resultType: BOOLEAN },
    ],
    cond,
    answer: answer(record),
  };
}
/** (#7560) Whether a value of the program may be a bound function: the source spells `bind`. */
export const bindsFunctions = (program: LegalizationProgram): boolean =>
  program.objects.prototypeMethodNames.has("bind");

/** The tests in turn, each answering where it holds, else `otherwise`; into the arm's result, of `resultType`. */
export function builtinMethodChain(
  b: { readonly branch: (cond: IrValueId, then: Arm, else_: Arm, result: IrValueId, resultType: IrType) => IrInstr },
  tests: readonly (() => BuiltinMethodTest)[],
  otherwise: Arm,
  resultType: IrType,
): Arm {
  return tests.reduceRight(
    (next: Arm, test) =>
      (r: IrValueId): IrInstr[] => {
        const { instrs, cond, answer } = test();
        return [...instrs, b.branch(cond, answer, next, r, resultType)];
      },
    otherwise,
  );
}
