// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C2) The dynamic-value legalization of the three operations a plain function takes part in as an object:
 * `this` (`dyn.current_this`), `new` (`dyn.construct`) and `instanceof` (`dyn.instanceof`), and (#7562) the count of
 * its arguments (`dyn.arguments_length`, `dyn.publish_argc`). Each is a chain over the
 * kinds its operands may hold (`dynamic-value-kinds.ts`) around the realm's function objects (`js.object.*`) and the
 * native dispatcher (`js.closure.*`): the dispatcher installs a call's receiver in `__current_this`, pads and drops
 * arguments and throws its TypeError for a value that is no source closure, so [[Construct]] is its call with the new
 * object as the receiver.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  IR_CLOSURE_ARGUMENTS_LENGTH,
  IR_CLOSURE_PUBLISH_ARGC,
  IR_CLOSURE_PUBLISH_CONSTRUCT,
  IR_CLOSURE_RECEIVER,
  irClosureMethodReference,
} from "../core/closure-invocation-callables.js";
import { argumentOf, callSpliced, closureCall, realmCall, typeErrorThen, vectorOf } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { BOOLEAN, CARRIER, I32, booleanConst, carried, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import {
  IS_OBJECT,
  article,
  holdsFamily,
  isOrdinaryObject,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import {
  ERROR_ID,
  FUNCTION_PROTOTYPE_ID,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  OBJECT_PROTOTYPE_ID,
  holdsGeneratorFunction,
  isCatalogConstructor,
} from "./builtin-prototype-keys.js";
import {
  bindsFunctions,
  boundFunctionTest,
  builtinMethodChain,
  identityTest,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";

import { callWithList } from "./dynamic-function-methods.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import { unlessSymbolProtocol } from "./dynamic-symbol.js";

type CurrentThis = Extract<IrInstr, { kind: "dyn.current_this" }>;
/** A `new` of a dynamic callee; (#7978, #8142) a constructor reached through a value is tested before it. */
export type Construct = Extract<IrInstr, { kind: "dyn.construct" }>;
type InstanceOf = Extract<IrInstr, { kind: "dyn.instanceof" }>;
type ArgumentsCount = Extract<IrInstr, { kind: "dyn.arguments_length" | "dyn.publish_argc" }>;

/**
 * The one legalization's builders, beside the program it answers for, the admitted kinds whose values are objects
 * (`IS_OBJECT`) and (#7557) the catalog ids of the built-ins a value may be that have no [[Construct]]
 * (`heldNonConstructors`).
 */
type Builders = ChainBuilders & {
  readonly program: LegalizationProgram;
  readonly objects: readonly CarrierKind[];
  readonly nonConstructors: readonly string[];
};
/** (#7979) The builders, for the realm's other algorithms that run `new`'s steps (`ObjectStaticBuilders`). */
export type FunctionOperationBuilders = Builders;

/** A TypeError with `message`, then the arm's unread `answer` into `result`. */
export const throwing = (b: Builders, message: string, answer: (result: IrValueId) => IrInstr) => (result: IrValueId) =>
  typeErrorThen({ ...b, carrier: CARRIER }, message, answer(result));

/** Get(C, "prototype") of the once-evaluated function value `callee` into `prototype` (its own data property). */
export function getPrototype(b: Builders, callee: IrValueId, prototype: IrValueId): IrInstr[] {
  const [name, key] = [b.fresh(), b.fresh()];
  return [b.text("prototype", name), carried(name, key), realmCall("js.object.get", [callee, key, callee], prototype)];
}

/** OrdinaryCallBindThis: strict code keeps the supplied receiver. Sloppy code uses the realm
 * global object for a nullish receiver and ToObject for the other receivers.
 */
export function dynamicCurrentThis(b: Builders, instr: CurrentThis): IrInstr[] {
  const receiver = instr.strict ? instr.result! : b.fresh();
  const read = closureCall(IR_CLOSURE_RECEIVER, [], receiver);
  if (instr.strict) return [read];
  b.kinds.learn(instr.result!, b.objects);
  const { instrs, cond } = b.holds(instr, receiver, b.objects);
  return [
    read,
    ...instrs,
    b.branch(
      cond,
      (r) => [carried(receiver, r)],
      (r) =>
        b.kindChain(
          instr,
          receiver,
          r,
          (kind, out) => {
            if (kind === "null" || kind === "undefined") return b.realmIntrinsic(GLOBAL_OBJECT_ID, out);
            return (
              toObjectOf(b, receiver, kind, out)?.instrs ??
              b.abort(instr, "a sloppy-mode this primitive has no wrapper", out)
            );
          },
          b.kinds.kindsOf(receiver).filter((kind) => !b.objects.includes(kind)),
          CARRIER,
        ),
      instr.result!,
      CARRIER,
    ),
  ];
}

/**
 * (#7562) The dispatcher's count protocol (`__argc`, `__extra_args`) outside it. A function that reads its own
 * `arguments.length` takes the count at entry; a direct call to one publishes its count, and no extras, first: from-ast
 * emits that publication at every such call on this path, because a caller the dispatcher entered still has its own
 * count installed.
 */
export function argumentsCount(b: Builders, instr: ArgumentsCount): IrInstr[] {
  if (instr.kind === "dyn.arguments_length")
    return [closureCall(IR_CLOSURE_ARGUMENTS_LENGTH, [], instr.result, instr.resultType)];
  const count = b.fresh();
  return [
    { kind: "const", value: { kind: "i32", value: instr.count }, result: count, resultType: I32 },
    closureCall(IR_CLOSURE_PUBLISH_ARGC, [count], null),
  ];
}

/**
 * `new C(…args)` (§13.3.5.1.1 EvaluateNew, after its operands): IsConstructor(C), else a TypeError; then [[Construct]]
 * (§10.2.2): OrdinaryCreateFromConstructor reads C's `prototype` once and links the new object to it if it is an
 * ordinary object (`isOrdinaryObject`; another object kind is the run-time abort) or else to the realm's
 * Object.prototype; the body runs with the new object as `this` (the dispatcher); an object result (`IS_OBJECT`)
 * replaces the new object.
 *
 * (#7844) Where the program observes new.target (`observesNewTarget`), the call is the last step after the callee is
 * recorded (`js.closure.publish-construct`): the callee's entry takes the record as its new.target, and a class's
 * [[Call]] without one throws (`function-declaration-values.ts`).
 *
 * IsConstructor is the function-kind test, then (#7354 O2) the function object's own answer
 * (`js.object.is-constructor`, the bit `init-function` sets from `constructorKindOf`: an accessor has no
 * [[Construct]]), and (#7557) the held built-ins that have none (`Builders.nonConstructors`).
 */
export function dynamicConstruct(b: Builders, instr: Construct, prototypeMethod?: string): IrInstr[] {
  b.kinds.learn(instr.result!, b.objects);
  return constructValue(b, instr, instr.callee, instr.args, prototypeMethod)(instr.result!);
}

/** (#8098) Construct(`callee`, `args`) (§7.3.15) behind IsConstructor's TypeError: `new`'s steps after operands. */
export function constructValue(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  prototypeMethod?: string,
): Arm {
  const typeError = notConstructor(b, instr);
  return whereFunction(b, instr, callee, construction(b, instr, callee, args, typeError, prototypeMethod), typeError);
}

/**
 * (#8098) IsConstructor(`value`) (§7.2.4): `then` where it is a function with a [[Construct]], else `otherwise`. The
 * realm's bit answers a source function and a built-in alike (the catalog sets a built-in's, and Symbol's and BigInt's
 * are set though their [[Construct]] throws); a bound function inherits its target’s bit. Nested bindings remain guarded.
 */
export const whereConstructor = (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm => {
  if (!bindsFunctions(b.program))
    return whereFunction(b, instr, value, constructorBit(b, value, then, otherwise), otherwise);
  const bound = (record: IrValueId) => (r: IrValueId) => {
    const target = argumentOf(b, record, 0);
    const nested = () => (s: IrValueId) => b.abort(instr, "IsConstructor of a nested bound function", s);
    return [
      ...target.instrs,
      ...builtinMethodChain(b, boundTests(b, target.value, nested), (s) => [carried(target.value, s)], CARRIER)(r),
    ];
  };
  const chain: Arm = (r) => {
    const effective = b.fresh();
    return [
      ...builtinMethodChain(b, boundTests(b, value, bound), (s) => [carried(value, s)], CARRIER)(effective),
      ...constructorBit(b, effective, then, otherwise)(r),
    ];
  };
  return whereFunction(b, instr, value, chain, otherwise);
};

/**
 * (#8083) Construct(`callee`, `args`) where IsConstructor(`callee`), else `otherwise`: the constructor-generic step of
 * Array.from and Array.of (§23.1.2.1 steps 5.a and 9.a, §23.1.2.3 step 4), where a `this` that is no constructor makes
 * an Array instead of `new`'s TypeError.
 */
export const constructOr = (
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  otherwise: Arm,
): Arm => whereFunction(b, instr, callee, construction(b, instr, callee, args, otherwise), otherwise);

/** [[Construct]] of the function value `callee` over `args`, `nonConstructor` where it has none. */
function construction(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  nonConstructor: Arm,
  prototypeMethod?: string,
): Arm {
  const direct: Invoke = (fn, object, answer) => [
    {
      kind: "call",
      target: irClosureMethodReference(args.length),
      args: [object, fn, ...args],
      ...(prototypeMethod && { prototypeMethod }),
      result: answer,
      resultType: CARRIER,
    },
  ];
  return constructChain(
    b,
    instr,
    callee,
    ordinaryConstruct(b, instr, callee, direct),
    (record) => boundConstruct(b, instr, args, record, nonConstructor),
    nonConstructor,
  );
}

/** [[Construct]]'s call of `fn` with the new `object` as `this`, its result into `answer`. */
type Invoke = (fn: IrValueId, object: IrValueId, answer: IrValueId) => IrInstr[];

const notConstructor = (b: Builders, instr: IrInstr) =>
  throwing(b, "Value is not a constructor", (r) => b.intrinsic(instr, "js.value.undefined", [], r));

/** `then` where `value` is a function value, else `otherwise` (without a dispatcher where it holds none). */
export const whereFunction =
  (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    if (!b.kinds.kindsOf(value).includes("function")) return otherwise(r);
    const isFunction = b.holds(instr, value, ["function"]);
    return [...isFunction.instrs, b.branch(isFunction.cond, then, otherwise, r, CARRIER)];
  };

/**
 * `then` where the function value `value` has a source closure's layout, else `otherwise` (a built-in). A bound function
 * has that layout too.
 */
export const whereSourceClosure =
  (b: Builders, value: IrValueId, then: Arm, otherwise: Arm, resultType: IrType = CARRIER): Arm =>
  (r) => {
    const layout = b.fresh();
    return [
      realmCall("js.object.has-source-closure-layout", [value], layout),
      b.branch(layout, then, otherwise, r, resultType),
    ];
  };

/**
 * [[Construct]] of the source function `callee` (§10.2.2) once it passed IsConstructor: OrdinaryCreateFromConstructor
 * reads `prototype` once off `newTarget` (the callee, but (#7979) for `Reflect.construct`) and links the new object to
 * it, `invoke` runs the body with the new object as `this`, and an object result replaces the new object.
 */
export function ordinaryConstruct(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  invoke: Invoke,
  newTarget: IrValueId = callee,
  readPrototype: (result: IrValueId) => IrInstr[] = (result) => getPrototype(b, newTarget, result),
): Arm {
  return (r) => {
    const [prototype, object, answer] = [b.fresh(), b.fresh(), b.fresh()];
    const link = (kind: CarrierKind, s: IrValueId): IrInstr[] =>
      isOrdinaryObject(kind)
        ? [realmCall("js.object.create-with-prototype", [prototype], s)]
        : b.abort(instr, `new with a 'prototype' that is ${article(kind)}, not an ordinary object`, s);
    const isObject = b.holds(instr, answer, b.objects);
    return [
      ...readPrototype(prototype),
      // A primitive prototype always allocates with the realm default. Split
      // once, then retain the per-kind object decisions and proxy refusal.
      ...b.splitKinds(
        instr,
        prototype,
        (kind) => !IS_OBJECT[kind],
        (s) => [realmCall("js.object.create-default", [], s)],
        (objects) => (s) => b.kindChain(instr, prototype, s, link, objects, CARRIER),
        object,
        CARRIER,
        b.admitted,
      ),
      ...(b.program.observesNewTarget ? [closureCall(IR_CLOSURE_PUBLISH_CONSTRUCT, [callee], null)] : []),
      ...invoke(callee, object, answer),
      ...isObject.instrs,
      b.branch(
        isObject.cond,
        (s) => [carried(answer, s)],
        (s) => [carried(object, s)],
        r,
        CARRIER,
      ),
    ];
  };
}

/**
 * IsConstructor of the function value `callee`: `construct` where it is a source constructor, `nonConstructor` where
 * it has no [[Construct]]; a bound function's is `bound`'s over its record. Symbol and BigInt have one, which throws.
 */
function constructChain(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  construct: Arm,
  bound: (record: IrValueId) => Arm,
  nonConstructor: Arm,
): Arm {
  const typeError = notConstructor(b, instr);
  // (#7354 G1) Without a source function no dispatcher exists, and a function value is a built-in the realm holds,
  // whose [[Construct]] through a value is the run-time abort (the dispatcher's own answer for a built-in).
  const builtin = (r: IrValueId): IrInstr[] => b.abort(instr, "new on a built-in function the realm holds", r);
  // (#7557) A held built-in the realm's built-in caller answers has no [[Construct]]. (#7560) A bound function's is
  // its target's (§10.4.1.2), which the dispatcher's call of it is not. Holding `bind`, or any id in `nonConstructors`,
  // installs the built-in caller, which sets `objects.functions`, so neither test below needs that flag.
  const methods = boundTests(b, callee, bound);
  // (#7979) With a dispatcher, the source test's bit answers a built-in the catalog does not mark constructible; only
  // the held ones it marks constructible (Symbol and BigInt, whose [[Construct]] throws) need their identity.
  const thrown = b.nonConstructors.filter(isCatalogConstructor);
  if (thrown.length > 0) {
    // After the bound-function test, a source closure cannot equal any realm builtin, so (#8002) one layout test
    // spares it even a single identity test. Its IsConstructor bit still rules out accessors and arrow functions.
    methods.push(() => {
      const cond = b.fresh();
      const no = (r: IrValueId) => [booleanConst(false, r)];
      const yes = (r: IrValueId) => [booleanConst(true, r)];
      const identities = thrown.map((id) => () => identityTest(b, instr, id, callee, yes));
      return {
        instrs: whereSourceClosure(b, callee, no, builtinMethodChain(b, identities, no, BOOLEAN), BOOLEAN)(cond),
        cond,
        answer: typeError,
      };
    });
  }
  const source = constructorBit(b, callee, construct, nonConstructor);
  return builtinMethodChain(b, methods, b.program.objects.functions ? source : builtin, CARRIER);
}

/** The bound-function test of `value` with `bound`'s answer over its record, where the program can bind one. */
const boundTests = (b: Builders, value: IrValueId, bound: (record: IrValueId) => Arm): (() => BuiltinMethodTest)[] =>
  bindsFunctions(b.program) ? [() => boundFunctionTest(b, value, bound)] : [];

/** `then` where the function object `value` carries the realm's IsConstructor bit, else `otherwise`. */
const constructorBit =
  (b: Builders, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const test = b.fresh();
    return [realmCall("js.object.is-constructor", [value], test), b.branch(test, then, otherwise, r, CARRIER)];
  };

/**
 * (#7979) §28.1.2 Reflect.construct(target, argumentsList, newTarget) after its operands: IsConstructor(target), then
 * IsConstructor(newTarget) where one is passed, then `withList`'s CreateListFromArrayLike and [[Construct]] of the
 * target over that list with newTarget's `prototype`. Refused by name at run time: a bound target or newTarget (the
 * list is no site vector to splice), a built-in target (its [[Construct]] is not the dispatcher's call) and, where
 * the program observes new.target, a newTarget other than the target (the protocol records the callee alone). A
 * built-in newTarget is IsConstructor's answer: the realm marks the catalog's non-constructors.
 */
export function reflectConstruct(
  b: Builders,
  instr: IrInstr,
  target: IrValueId,
  newTarget: IrValueId | undefined,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  result: IrValueId,
): IrInstr[] {
  b.kinds.learn(result, b.objects);
  const bound = () => (r: IrValueId) => b.abort(instr, "Reflect.construct of a bound function", r);
  const typeError = notConstructor(b, instr);
  const construct = withList((list) =>
    ordinaryConstruct(b, instr, target, (fn, object, answer) => callWithList(fn, object)(list)(answer), newTarget),
  );
  const sameTarget: Arm =
    newTarget === undefined || !b.program.observesNewTarget
      ? construct
      : (r) => {
          const same = b.fresh();
          const other = (s: IrValueId) => b.abort(instr, "Reflect.construct with a newTarget other than the target", s);
          return [
            b.intrinsic(instr, "js.value.strict_eq", [newTarget, target], same),
            b.branch(same, construct, other, r, CARRIER),
          ];
        };
  const checkedNewTarget = (value: IrValueId) => whereConstructor(b, instr, value, sameTarget, typeError);
  /** `then` where the target, which passed IsConstructor's source test, is a source closure, not a built-in. */
  const sourceTarget = whereSourceClosure(
    b,
    target,
    newTarget === undefined ? construct : checkedNewTarget(newTarget),
    (s) => b.abort(instr, "Reflect.construct of a built-in target", s),
  );
  return whereFunction(
    b,
    instr,
    target,
    constructChain(b, instr, target, sourceTarget, bound, typeError),
    typeError,
  )(result);
}

/**
 * (#7927) A bound function's [[Construct]] (§10.4.1.2): its target's, over the bound arguments followed by the site's,
 * with the target as new.target (the record `[target, boundThis, ...boundArgs]`; the bound `this` is unused). The
 * splice calls a held built-in as [[Call]], so a built-in target is the run-time abort, as is a target that is itself
 * bound. A target without [[Construct]] is `nonConstructor` (IsConstructor of a bound function is its target's).
 */
function boundConstruct(
  b: Builders,
  instr: IrInstr,
  args: readonly IrValueId[],
  record: IrValueId,
  nonConstructor: Arm,
): Arm {
  return (r) => {
    const target = argumentOf(b, record, 0);
    const site = b.fresh();
    const spliced: Invoke = (fn, object, answer) =>
      whereSourceClosure(
        b,
        fn,
        (s) => callSpliced(b, fn, object, record, 2, site, s),
        (s) => b.abort(instr, "new on a bound built-in function", s),
      )(answer);
    const nested = () => (s: IrValueId) => b.abort(instr, "new on a bound function whose target is bound", s);
    return [
      ...target.instrs,
      ...siteVector(b, args, site),
      ...constructChain(
        b,
        instr,
        target.value,
        ordinaryConstruct(b, instr, target.value, spliced),
        nested,
        nonConstructor,
      )(r),
    ];
  };
}

/** A site's arguments as an argument vector (`js.closure.vector:N`), or null (none) where it passes none. */
function siteVector(b: Builders, args: readonly IrValueId[], result: IrValueId): IrInstr[] {
  if (!args.length) return [{ kind: "const", value: { kind: "null", ty: CARRIER }, result, resultType: CARRIER }];
  return vectorOf(b, args, result);
}

/**
 * `v instanceof C` (§13.10.2 InstanceofOperator). `@@hasInstance` is reachable only by naming `Symbol`: (#7934) where
 * the realm holds `Symbol`, an object C with such a method ends at the run-time abort (`unlessSymbolProtocol`;
 * Function.prototype's own is OrdinaryHasInstance, which the realm leaves out), and any other naming of `Symbol`
 * refuses by name. Then IsCallable(C), else a TypeError; then OrdinaryHasInstance (§7.3.21): a non-object `v` is not an
 * instance (before `prototype` is read); C's `prototype` must be an object, else a TypeError; and an ordinary
 * object's chain is walked (`isOrdinaryObject`, (#7354 G1) an error's included): a function's holds built-in
 * prototypes alone, which no Prepared program obtains (M1, C1; tests/issue-7354-m-prototype-premise.test.ts), so no
 * `prototype` is on it, but (G1) %Error% (`functionChainAnswer`).
 */
export function dynamicInstanceOf(b: Builders, instr: InstanceOf): IrInstr[] {
  const symbols = b.admitted.includes("symbol");
  if (b.program.objects.namesSymbol && !symbols) gap("instanceof in a program that names 'Symbol'");
  const { value, target } = instr;
  const result = instr.result!;
  const unread = (r: IrValueId) => booleanConst(false, r);
  const hasInstance = (r: IrValueId): IrInstr[] => {
    const valueObjects = b.kinds.kindsOf(value).filter((kind) => IS_OBJECT[kind]);
    const prototype = b.fresh();
    const objectValue = b.holds(instr, value, b.objects);
    const prototypeObject = b.holds(instr, prototype, b.objects);
    const walk = (kind: CarrierKind, s: IrValueId): IrInstr[] =>
      isOrdinaryObject(kind)
        ? [realmCall("js.object.inherits", [value, prototype], s)]
        : functionChainAnswer(b, instr, b.program, value, prototype, (t) => [unread(t)], s, BOOLEAN);
    const ordinary = (s: IrValueId): IrInstr[] => [
      ...getPrototype(b, target, prototype),
      ...prototypeObject.instrs,
      b.branch(
        prototypeObject.cond,
        (t) => b.kindChain(instr, value, t, walk, valueObjects, BOOLEAN),
        throwing(b, "Function has non-object prototype in instanceof check", unread),
        s,
        BOOLEAN,
      ),
    ];
    return [...objectValue.instrs, b.branch(objectValue.cond, ordinary, (s) => [unread(s)], r, BOOLEAN)];
  };
  // (#7560) A bound function's [[HasInstance]] is its target's (§7.3.21 step 2), which this walk does not follow: the
  // run-time abort, which ends the program before the arm's own (unread) answer.
  const bound = bindsFunctions(b.program)
    ? [
        () =>
          boundFunctionTest(b, target, () => (r) => [
            ...b.abort(instr, "instanceof a bound function", b.fresh()),
            unread(r),
          ]),
      ]
    : [];
  const notCallable = throwing(b, "Right-hand side of 'instanceof' is not callable", unread);
  const withoutMethod: Arm = (r) => {
    const callable = b.holds(instr, target, ["function"]);
    return [
      ...callable.instrs,
      b.branch(callable.cond, builtinMethodChain(b, bound, hasInstance, BOOLEAN), notCallable, r, BOOLEAN),
    ];
  };
  if (!symbols) return withoutMethod(result);
  const object = b.holds(instr, target, b.objects);
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      (r) => unlessSymbolProtocol(b, instr, target, "hasInstance", withoutMethod, r, BOOLEAN, (s) => [unread(s)]),
      throwing(b, "Right-hand side of 'instanceof' is not an object", unread),
      result,
      BOOLEAN,
    ),
  ];
}

/** (#7486) The reason of the walk's run-time abort. */
const ERROR_WALK = "a function's [[Prototype]] walk for %Error%";

/**
 * (#8167) Where the program defines derived classes, a function's chain may pass through program functions (the
 * heritages its constructor links to), which the walk does not model: `prototype` being a function is the run-time
 * abort. No program object but a function is on a function's chain.
 */
function heritageWalkTest(b: ChainBuilders, instr: IrInstr, prototype: IrValueId, no: Arm): BuiltinMethodTest {
  const isFunction = b.holds(instr, prototype, ["function"]);
  return {
    ...isFunction,
    answer: (s) => [...b.abort(instr, "a function's [[Prototype]] walk through a class heritage", b.fresh()), ...no(s)],
  };
}

/**
 * The answer of a walk over the function `fn`'s [[Prototype]] chain for `prototype` (OrdinaryHasInstance's step 6,
 * isPrototypeOf's step 3): `no` (false), but (#7574) `true` where the program holds the Object family and `prototype`
 * is the realm's root, which ends every function's chain, (#7557) where it holds the Function family and `prototype`
 * is %Function.prototype%, on every function's chain but its own, (#8130) where it holds the generator family and
 * `prototype` is %GeneratorFunction.prototype%, whether that is `fn`'s [[Prototype]] (a generator function's), (#8138)
 * where it holds both and `prototype` is %Function%, whether that is `fn`'s (%GeneratorFunction%'s), and where
 * the program holds the Error family and `prototype` is `%Error%` the run-time abort, which ends the program before the
 * arm's own (unread) answer (`dynamic-error-constructors.ts`), as (#8167) where `prototype` is a function in a program
 * that defines derived classes ({@link heritageWalkTest}).
 */
export function functionChainAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  fn: IrValueId,
  prototype: IrValueId,
  no: (r: IrValueId) => IrInstr[],
  r: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const yes = (s: IrValueId): IrInstr[] => [booleanConst(true, s)];
  // Function.prototype's own [[Prototype]] is the root.
  const functionPrototype = (s: IrValueId): IrInstr[] => {
    const own = identityTest(b, instr, FUNCTION_PROTOTYPE_ID, fn, no);
    return [...own.instrs, b.branch(own.cond, own.answer, yes, s, resultType)];
  };
  // `prototype` is the realm's `id`, on `fn`'s chain only as its [[Prototype]]: only the immediate one is read. That is
  // exact while no function's chain reaches %GeneratorFunction.prototype% or %Function% further up: (#8167) a class
  // whose heritage is a generator function throws (no constructor), one whose heritage is %GeneratorFunction% or
  // `Function` is refused at select (its `extends` clause), and Object.setPrototypeOf of a function aborts
  // (tests/issue-8138-ir-generator-function-constructor.test.ts).
  const parentTest = (id: string) => () =>
    identityTest(b, instr, id, prototype, (s) => {
      const [parent, expected] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.get-prototype-of", [fn], parent),
        ...b.realmIntrinsic(id, expected),
        b.intrinsic(instr, "js.value.strict_eq", [parent, expected], s),
      ];
    });
  const tests = [
    ...(holdsFamily(program, "object") ? [() => identityTest(b, instr, OBJECT_PROTOTYPE_ID, prototype, yes)] : []),
    ...(holdsFamily(program, "generator") ? [parentTest(GENERATOR_FUNCTION_PROTOTYPE_ID)] : []),
    ...(holdsGeneratorFunction((family) => holdsFamily(program, family)) ? [parentTest("%Function%")] : []),
    ...(holdsFamily(program, "function")
      ? [() => identityTest(b, instr, FUNCTION_PROTOTYPE_ID, prototype, functionPrototype)]
      : []),
    ...(holdsFamily(program, "error")
      ? [() => identityTest(b, instr, ERROR_ID, prototype, (s) => [...b.abort(instr, ERROR_WALK, b.fresh()), ...no(s)])]
      : []),
    ...(program.objects.derivedClasses ? [() => heritageWalkTest(b, instr, prototype, no)] : []),
  ];
  return builtinMethodChain(b, tests, no, resultType)(r);
}
