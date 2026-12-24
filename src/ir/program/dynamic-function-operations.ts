// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C2) The dynamic-value legalization of the operations a plain function takes part in as an object:
 * `new` (`dyn.construct`) and `instanceof` (`dyn.instanceof`), and (#7562) the count of its arguments
 * (`dyn.arguments_length`, `dyn.publish_argc`); its `this` is `dynamic-this-binding.ts`. Each is a chain over the
 * kinds its operands may hold (`dynamic-value-kinds.ts`) around the realm's function objects (`js.object.*`) and the
 * native dispatcher (`js.closure.*`): the dispatcher installs a call's receiver in `__current_this`, pads and drops
 * arguments and throws its TypeError for a value that is no source closure, so [[Construct]] is its call with the new
 * object as the receiver.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import {
  IR_CLOSURE_ARGUMENTS_LENGTH,
  IR_CLOSURE_PUBLISH_ARGC,
  IR_CLOSURE_PUBLISH_CONSTRUCT,
  irClosureMethodReference,
} from "../core/closure-invocation-callables.js";
import { unwrapConstructor } from "./dynamic-bound-construction.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentOf,
  callbackCall,
  callWithList,
  closureCall,
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  vectorOf,
  type ErrorAnswerBuilders,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, I32, booleanConst, carried, type Arm, type ChainBuilders } from "./dynamic-value-chains.js";
import {
  IS_OBJECT,
  article,
  holdsFamily,
  isOrdinaryObject,
  readsSymbolKey,
  type CarrierKind,
  crossesRealms,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import {
  ERROR_ID,
  FUNCTION_PROTOTYPE_ID,
  FUNCTION_KINDS,
  HAS_INSTANCE_ID,
  OBJECT_PROTOTYPE_ID,
  heldFunctionConstructors,
  isCatalogConstructor,
} from "./builtin-prototype-keys.js";
import {
  bindsFunctions,
  boundFunctionTest,
  builtinMethodChain,
  identityTest,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";

import { getNamedOf } from "./dynamic-object-operations.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";
import { getMethod } from "./dynamic-symbol.js";

/** A `new` of a dynamic callee; (#7978, #8142) a constructor reached through a value is tested before it. */
export type Construct = Extract<IrInstr, { kind: "dyn.construct" }>;
type InstanceOf = Extract<IrInstr, { kind: "dyn.instanceof" }>;
type ArgumentsCount = Extract<IrInstr, { kind: "dyn.arguments_length" | "dyn.publish_argc" }>;

/**
 * The one legalization's builders, beside the program it answers for, the admitted kinds whose values are objects
 * (`IS_OBJECT`) and (#7557) the catalog ids of the built-ins a value may be that have no [[Construct]]
 * (`heldNonConstructors`).
 */
type Builders = ChainBuilders &
  Pick<ObjectStaticBuilders, "slot"> & {
    readonly program: LegalizationProgram;
    readonly objects: readonly CarrierKind[];
    readonly nonConstructors: readonly string[];
  };
/** (#7979) The builders, for the realm's other algorithms that run `new`'s steps (`ObjectStaticBuilders`). */
export type FunctionOperationBuilders = Builders;

/** A TypeError with `message`, then the arm's unread `answer` into `result`. */
export const throwing = (b: Builders, message: string, answer: (result: IrValueId) => IrInstr) => (result: IrValueId) =>
  typeErrorThen({ ...b, carrier: CARRIER }, message, answer(result));

/** Get(C, "prototype") of the once-evaluated function value `callee` into `prototype`; an accessor runs here. */
export function getPrototype(b: Builders, callee: IrValueId, prototype: IrValueId): IrInstr[] {
  const [name, key] = [b.fresh(), b.fresh()];
  return [b.text("prototype", name), carried(name, key), realmCall("js.object.get", [callee, key, callee], prototype)];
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
 * `new C(…args)` (§13.3.5.1.1 EvaluateNew, after its operands), and (#8098) Construct(C, args) (§7.3.15):
 * IsConstructor(C), else a TypeError; then [[Construct]] (§10.2.2): OrdinaryCreateFromConstructor reads C's
 * `prototype` once and links the new object to it if it is an ordinary object (`isOrdinaryObject`; another object kind
 * is the run-time abort) or else to the realm's Object.prototype; the body runs with the new object as `this` (the
 * dispatcher); an object result (`IS_OBJECT`) replaces the new object.
 *
 * (#7844) Where the program observes new.target (`observesNewTarget`), the call is the last step after the callee is
 * recorded (`js.closure.publish-construct`): the callee's entry takes the saved newTarget, and a class's
 * [[Call]] without one throws (`function-declaration-values.ts`).
 *
 * IsConstructor is the function-kind test, then (#7354 O2) the function object's own answer
 * (`js.object.is-constructor`, the bit `init-function` sets from `constructorKindOf`: an accessor has no
 * [[Construct]]), and (#7557) the held built-ins that have none (`Builders.nonConstructors`).
 */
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
 * are set though their [[Construct]] throws); a bound function delegates this test to its ultimate target.
 */
export const whereConstructor = (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm => {
  const chain: Arm = (r) => {
    const walk = bindsFunctions(b.program) ? unwrapConstructor(b, instr, value) : undefined;
    return [...(walk?.instrs ?? []), ...constructorBit(b, instr, walk?.target ?? value, then, otherwise)(r)];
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
    () => boundConstruct(b, instr, args, callee, nonConstructor),
    nonConstructor,
  );
}

/** [[Construct]]'s call of `fn` with the new `object` as `this`, its result into `answer`. */
type Invoke = (fn: IrValueId, object: IrValueId, answer: IrValueId) => IrInstr[];

/** Construct's TypeError where its callee is no constructor. */
export const notConstructor =
  (b: ErrorAnswerBuilders, instr: IrInstr): Arm =>
  (r) =>
    typeErrorAnswer(b, instr, "Value is not a constructor", r);

/** `then` where `value` is a function value, else `otherwise` (without a dispatcher where it holds none). */
export const whereFunction =
  (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    if (!b.kinds.kindsOf(value).includes("function")) return otherwise(r);
    const isFunction = b.callable(instr, value);
    return [...isFunction.instrs, b.branch(isFunction.cond, then, otherwise, r, CARRIER)];
  };

/**
 * `then` where the function value `value` has a source closure's layout, else `otherwise` (a built-in). A bound function
 * has that layout too.
 */
export const whereSourceClosure =
  (
    b: Pick<Builders, "fresh" | "branch">,
    value: IrValueId,
    then: Arm,
    otherwise: Arm,
    resultType: IrType = CARRIER,
  ): Arm =>
  (r) => {
    const layout = b.fresh();
    return [
      realmCall("js.object.has-source-closure-layout", [value], layout),
      b.branch(layout, then, otherwise, r, resultType),
    ];
  };

/** The contract that reads the text a source function keeps. */
export const SOURCE_TEXT_READ = "js.object.source-text";

/**
 * §20.2.3.5: the text of the function `value`: (#8327) the one a source function keeps, (#8631) a built-in's NativeFunction
 * text, else `unknown` (a bound function, a class, a method, an accessor). (#8853) Where the build omits the texts, step
 * 4 answers the NativeFunction text for every function.
 */
export const functionSourceText =
  (b: Pick<Builders, "fresh" | "branch" | "text" | "program">, value: IrValueId, unknown: Arm): Arm =>
  (r) => {
    const native: Arm = (s) => {
      const string = b.fresh();
      return [b.text(NATIVE_FUNCTION_SOURCE, string), carried(string, s)];
    };
    if (b.program.omitsFunctionSource) return native(r);
    const hasText = b.fresh();
    const kept: Arm = (s) => [realmCall(SOURCE_TEXT_READ, [value], s)];
    return [
      realmCall("js.object.has-source-text", [value], hasText),
      b.branch(hasText, kept, whereSourceClosure(b, value, unknown, native), r, CARRIER),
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
      ...(b.program.observesNewTarget ? [closureCall(IR_CLOSURE_PUBLISH_CONSTRUCT, [callee, newTarget], null)] : []),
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
  // lets a call through a value reach a built-in, which sets `objects.functions`, so neither test below needs that flag.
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
  const source = constructorBit(b, instr, callee, construct, nonConstructor);
  return builtinMethodChain(b, methods, b.program.objects.functions ? source : builtin, CARRIER);
}

/** The bound-function test of `value` with `bound`'s answer over its record, where the program can bind one. */
const boundTests = (b: Builders, value: IrValueId, bound: (record: IrValueId) => Arm): (() => BuiltinMethodTest)[] =>
  bindsFunctions(b.program) ? [() => boundFunctionTest(b, value, bound)] : [];

/**
 * `then` where `value`, a function object or what a bound one ends at, carries the realm's IsConstructor bit, else
 * `otherwise`. (#8602) A bound function may end at a proxy, whose [[Construct]] is not written through it.
 */
const constructorBit =
  (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const test = b.fresh();
    const bit: Arm = (s) => [
      realmCall("js.object.is-constructor", [value], test),
      b.branch(test, then, otherwise, s, CARRIER),
    ];
    if (!bindsFunctions(b.program) || !b.admitted.includes("proxy")) return bit(r);
    const isProxy = b.fresh();
    return [
      realmCall("js.object.is-proxy", [value], isProxy),
      b.branch(isProxy, (s) => b.abort(instr, "[[Construct]] of a bound proxy", s), bit, r, CARRIER),
    ];
  };

/**
 * (#7979) §28.1.2 Reflect.construct(target, argumentsList, newTarget) after its operands: IsConstructor(target), then
 * IsConstructor(newTarget) where one is passed, then `withList`'s CreateListFromArrayLike and [[Construct]] of the
 * target over that list. A bound constructor substitutes its target only for a matching newTarget.
 * (#8593) `builtin` constructs a target that is no source function.
 */
export function reflectConstruct(
  b: Builders,
  instr: IrInstr,
  target: IrValueId,
  newTarget: IrValueId | undefined,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  builtin: BuiltinConstruct,
  result: IrValueId,
): IrInstr[] {
  b.kinds.learn(result, b.objects);
  const typeError = notConstructor(b, instr);
  const construct = withList((list) => constructList(b, instr, target, list, newTarget ?? target, builtin));
  const checked = newTarget === undefined ? construct : whereConstructor(b, instr, newTarget, construct, typeError);
  return whereConstructor(b, instr, target, checked, typeError)(result);
}

/** Construct(target, list, newTarget) of a target that is no source function, over its unbound operands. */
export type BuiltinConstruct = (target: IrValueId, list: IrValueId, newTarget: IrValueId) => Arm;

/**
 * [[Construct]] of `target` with the arguments `list`, after the checks of both constructors; `builtin` answers a
 * target that is no source function. For a bound function its target runs, the bound arguments first, and is the
 * new.target where the bound function was (§10.4.1.2). `readPrototype` replaces the Get of `prototype` for a
 * new.target that may be a proxy.
 */
export function constructList(
  b: Builders,
  instr: IrInstr,
  target: IrValueId,
  list: IrValueId,
  newTarget: IrValueId,
  builtin: BuiltinConstruct,
  {
    nonConstructor,
    readPrototype,
  }: { readonly nonConstructor?: Arm; readonly readPrototype?: (newTarget: IrValueId) => Arm } = {},
): Arm {
  return (r) => {
    const walk = bindsFunctions(b.program) ? unwrapConstructor(b, instr, target, { list, newTarget }) : undefined;
    const fn = walk?.target ?? target;
    const nt = walk?.args?.newTarget ?? newTarget;
    const args = walk?.args?.list ?? list;
    const construct = ordinaryConstruct(
      b,
      instr,
      fn,
      (callee, object, answer) => callWithList(callee, object)(args)(answer),
      nt,
      readPrototype?.(nt),
    );
    const invoke = whereSourceClosure(b, fn, construct, builtin(fn, args, nt));
    const valid = nonConstructor ? constructorBit(b, instr, fn, invoke, nonConstructor) : invoke;
    return [...(walk?.instrs ?? []), ...valid(r)];
  };
}

function boundConstruct(
  b: Builders,
  instr: IrInstr,
  args: readonly IrValueId[],
  callee: IrValueId,
  nonConstructor: Arm,
): Arm {
  const refused: BuiltinConstruct = () => (r) => b.abort(instr, "new on a bound built-in function", r);
  return (r) => {
    const site = b.fresh();
    return [
      ...siteVector(b, args, site),
      ...constructList(b, instr, callee, site, callee, refused, { nonConstructor })(r),
    ];
  };
}

function siteVector(b: Builders, args: readonly IrValueId[], result: IrValueId): IrInstr[] {
  if (!args.length) return [{ kind: "const", value: { kind: "null", ty: CARRIER }, result, resultType: CARRIER }];
  return vectorOf(b, args, result);
}

/**
 * `v instanceof C` (§13.10.2 InstanceofOperator).
 */
export function dynamicInstanceOf(b: Builders, instr: InstanceOf): IrInstr[] {
  return instanceofOperator(b, instr, instr.value, instr.target, true)(instr.result!);
}

const unread = (r: IrValueId) => booleanConst(false, r);
const notInstance: Arm = (r) => [unread(r)];

/**
 * InstanceofOperator(`value`, `target`) as a boolean arm. Where the realm holds `Symbol`, a non-object `target` is a
 * TypeError and (#8589) GetMethod(`target`, @@hasInstance) decides: a method other than the realm's own is called, its
 * answer converted by ToBoolean; else OrdinaryHasInstance, whose non-callable `target` is a TypeError only where there
 * is no method (the realm's own, §20.2.3.6, answers false).
 */
function instanceofOperator(
  b: Builders,
  instr: IrInstr,
  value: IrValueId,
  target: IrValueId,
  unwrapsBound: boolean,
): Arm {
  const notCallable = throwing(b, "Right-hand side of 'instanceof' is not callable", unread);
  if (!b.admitted.includes("symbol")) return hasInstanceSteps(b, instr, value, target, notCallable, unwrapsBound);
  const called =
    (method: IrValueId): Arm =>
    (r) => {
      const answer = b.fresh();
      return [
        ...callbackCall(b, instr, "instanceof", method, target, [value], answer),
        b.intrinsic(instr, "js.value.to_boolean", [answer], r),
      ];
    };
  const byMethod: Arm = (r) => {
    const [method, absent] = [b.fresh(), b.fresh()];
    const absentNotCallable: Arm = (s) => [b.branch(absent, notCallable, notInstance, s, BOOLEAN)];
    const ordinary = ordinaryHasInstanceTest(b, instr, method, absent);
    return [
      ...getMethod(b, instr, target, "hasInstance", method, absent),
      ...ordinary.instrs,
      b.branch(
        ordinary.cond,
        hasInstanceSteps(b, instr, value, target, absentNotCallable, unwrapsBound),
        called(method),
        r,
        BOOLEAN,
      ),
    ];
  };
  return (r) => {
    const object = b.holds(instr, target, b.objects);
    return [
      ...object.instrs,
      b.branch(
        object.cond,
        byMethod,
        throwing(b, "Right-hand side of 'instanceof' is not an object", unread),
        r,
        BOOLEAN,
      ),
    ];
  };
}

/**
 * Whether InstanceofOperator takes OrdinaryHasInstance: `method` is `absent` or the realm's own. (#8589) The realm holds
 * its own where the source reads `Symbol.hasInstance`, and (#8541) may hold it in a program with proxies, whose shared
 * [[Get]] reads any key, or (#8972) in one that queries every own key of a value, whose Function.prototype row is
 * complete.
 */
function ordinaryHasInstanceTest(
  b: Builders,
  instr: IrInstr,
  method: IrValueId,
  absent: IrValueId,
): { readonly instrs: readonly IrInstr[]; readonly cond: IrValueId } {
  const { objects } = b.program;
  if (!readsSymbolKey(objects, "hasInstance") && !objects.queriesOwnKeys && !b.admitted.includes("proxy"))
    return { instrs: [], cond: absent };
  const realms = identityTest(b, instr, HAS_INSTANCE_ID, method, notInstance);
  const cond = b.fresh();
  return {
    instrs: [
      ...realms.instrs,
      { kind: "binary", op: "i32.or", lhs: absent, rhs: realms.cond, result: cond, resultType: BOOLEAN },
    ],
    cond,
  };
}

/** (#8589) §7.3.21 OrdinaryHasInstance(`target`, `value`) as a boolean arm, `notCallable` where `target` is not callable. */
export const ordinaryHasInstance = (
  b: Builders,
  instr: IrInstr,
  value: IrValueId,
  target: IrValueId,
  notCallable: Arm,
): Arm => hasInstanceSteps(b, instr, value, target, notCallable, true);

/**
 * OrdinaryHasInstance's steps: `notCallable` where `target` is not callable ((#8602) a proxy of a function is);
 * (#8589) a bound function's InstanceofOperator over its target, where `unwrapsBound` (a target that is itself bound
 * is the run-time abort, which ends the program before the arm's own unread answer); a non-object `value` is not an
 * instance (before `prototype` is read); `target`'s `prototype` must be an object, else a TypeError; and an ordinary
 * object's chain is walked (`isOrdinaryObject`, (#7354 G1) an error's included): a function's holds built-in
 * prototypes alone, which no Prepared program obtains (M1, C1; tests/issue-7354-m-prototype-premise.test.ts), so no
 * `prototype` is on it, but (G1) %Error% (`functionChainAnswer`).
 */
function hasInstanceSteps(
  b: Builders,
  instr: IrInstr,
  value: IrValueId,
  target: IrValueId,
  notCallable: Arm,
  unwrapsBound: boolean,
): Arm {
  const instance = (r: IrValueId): IrInstr[] => {
    const valueObjects = b.kinds.kindsOf(value).filter((kind) => IS_OBJECT[kind]);
    const prototype = b.fresh();
    const read = getNamedOf(b, target, "prototype", prototype);
    const objectValue = b.holds(instr, value, b.objects);
    const prototypeObject = b.holds(instr, prototype, b.objects);
    const walk = (kind: CarrierKind, s: IrValueId): IrInstr[] =>
      isOrdinaryObject(kind)
        ? [realmCall("js.object.inherits", [value, prototype], s)]
        : functionChainAnswer(b, instr, b.program, value, prototype, s);
    const ordinary = (s: IrValueId): IrInstr[] => [
      ...read.instrs,
      read.get,
      ...prototypeObject.instrs,
      b.branch(
        prototypeObject.cond,
        (t) => b.kindChain(instr, value, t, walk, valueObjects, BOOLEAN),
        throwing(b, "Function has non-object prototype in instanceof check", unread),
        s,
        BOOLEAN,
      ),
    ];
    return [...objectValue.instrs, b.branch(objectValue.cond, ordinary, notInstance, r, BOOLEAN)];
  };
  const boundTarget = (record: IrValueId): Arm =>
    unwrapsBound
      ? (r) => {
          const next = argumentOf(b, record, 0);
          return [...next.instrs, ...instanceofOperator(b, instr, value, next.value, false)(r)];
        }
      : (r) => [...b.abort(instr, "instanceof a function bound twice", b.fresh()), unread(r)];
  const bound = bindsFunctions(b.program) ? [() => boundFunctionTest(b, target, boundTarget)] : [];
  return (r) => {
    const callable = b.callable(instr, target);
    return [
      ...callable.instrs,
      b.branch(callable.cond, builtinMethodChain(b, bound, instance, BOOLEAN), notCallable, r, BOOLEAN),
    ];
  };
}

/** (#7486) The reason of the walk's run-time abort. */
const ERROR_WALK = "a function's [[Prototype]] walk for %Error%";

/**
 * (#8167) Where the program defines derived classes, a function's chain may pass through program functions (the
 * heritages its constructor links to), which the walk does not model: `prototype` being a function is the run-time
 * abort. No program object but a function is on a function's chain.
 */
function heritageWalkTest(b: ChainBuilders, instr: IrInstr, prototype: IrValueId, no: Arm): BuiltinMethodTest {
  const isFunction = b.callable(instr, prototype);
  return {
    ...isFunction,
    answer: (s) => [...b.abort(instr, "a function's [[Prototype]] walk through a class heritage", b.fresh()), ...no(s)],
  };
}

/**
 * The answer of a walk over the function `fn`'s [[Prototype]] chain for `prototype` (OrdinaryHasInstance's step 6,
 * isPrototypeOf's step 3): `no` (false), but (#7574) `true` where the program holds the Object family and `prototype`
 * is the realm's root, which ends every function's chain, (#7557) where it holds the Function family and `prototype`
 * is %Function.prototype%, on every function's chain but its own, (#8130, #8386) where it holds a generator family and
 * `prototype` is the [[Prototype]] of its functions, whether that is `fn`'s, (#8138)
 * where it holds both and `prototype` is %Function%, whether that is `fn`'s (%GeneratorFunction%'s), and where
 * the program holds the Error family and `prototype` is `%Error%` the run-time abort, which ends the program before the
 * arm's own (unread) answer (`dynamic-error-constructors.ts`), as (#8167) where `prototype` is a function in a program
 * that defines derived classes ({@link heritageWalkTest}). (#8781) Those answers name the running realm's prototypes; a
 * program that makes realms walks the links instead ({@link functionChainWalk}).
 */
export function functionChainAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  fn: IrValueId,
  prototype: IrValueId,
  r: IrValueId,
): IrInstr[] {
  if (crossesRealms(program)) return [sharedCall(instr, FUNCTION_CHAIN_HELPER, [fn, prototype], r, BOOLEAN)];
  const yes = (s: IrValueId): IrInstr[] => [booleanConst(true, s)];
  // Function.prototype's own [[Prototype]] is the root.
  const functionPrototype = (s: IrValueId): IrInstr[] => {
    const own = identityTest(b, instr, FUNCTION_PROTOTYPE_ID, fn, notInstance);
    return [...own.instrs, b.branch(own.cond, own.answer, yes, s, BOOLEAN)];
  };
  // `prototype` is the realm's `id`, on `fn`'s chain only as its [[Prototype]]: only the immediate one is read. That is
  // exact while no function's chain reaches one of `FUNCTION_KINDS`' prototypes or %Function% further up: (#8167) a class
  // whose heritage is a generator function throws (no constructor), one that names `Function` as its heritage is
  // refused at select (its `extends` clause), one of a held %GeneratorFunction% has that as its immediate one, and
  // Object.setPrototypeOf of a function aborts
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
    ...FUNCTION_KINDS.filter(({ family }) => holdsFamily(program, family)).map(({ prototype: id }) => parentTest(id)),
    ...(heldFunctionConstructors((family) => holdsFamily(program, family)).length ? [parentTest("%Function%")] : []),
    ...(holdsFamily(program, "function")
      ? [() => identityTest(b, instr, FUNCTION_PROTOTYPE_ID, prototype, functionPrototype)]
      : []),
    ...(holdsFamily(program, "error")
      ? [
          () =>
            identityTest(b, instr, ERROR_ID, prototype, (s) => [
              ...b.abort(instr, ERROR_WALK, b.fresh()),
              ...notInstance(s),
            ]),
        ]
      : []),
    ...(program.objects.derivedClasses ? [() => heritageWalkTest(b, instr, prototype, notInstance)] : []),
  ];
  return builtinMethodChain(b, tests, notInstance, BOOLEAN)(r);
}

/** (#8781) The helper symbol of the walk over a function's [[Prototype]] links ({@link functionChainWalk}). */
export const FUNCTION_CHAIN_HELPER = "__ir_function_chain";

/** (#8781) The shared function of {@link functionChainWalk}, if `symbol` names it. */
export const sharedFunctionChain = (symbol: string): SharedFunction | undefined =>
  symbol === FUNCTION_CHAIN_HELPER
    ? { name: "__function_chain", parameters: ["fn", "prototype"], result: BOOLEAN }
    : undefined;

/**
 * (#8781) The body of the shared function: whether `prototype` is on the chain of the function `fn` (its first
 * operand), by its links, not by the names of the running realm's prototypes, since `fn` may be another realm's. A
 * function's link is a function or an ordinary object (`js.object.get-prototype-of`, which stops at a link it cannot
 * name); the walk goes on by this function for the one and by `js.object.inherits` for the other.
 */
export function functionChainWalk(b: ChainBuilders, call: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [fn, prototype] = call.args as [IrValueId, IrValueId];
  const [parent, same] = [b.fresh(), b.fresh()];
  const further: Arm = (r) => {
    const callable = b.callable(call, parent);
    return [
      ...callable.instrs,
      b.branch(
        callable.cond,
        (s) => [sharedCall(call, FUNCTION_CHAIN_HELPER, [parent, prototype], s, BOOLEAN)],
        (s) => [realmCall("js.object.inherits", [parent, prototype], s)],
        r,
        BOOLEAN,
      ),
    ];
  };
  return [
    realmCall("js.object.get-prototype-of", [fn], parent),
    b.intrinsic(call, "js.value.strict_eq", [parent, prototype], same),
    b.branch(same, (s) => [booleanConst(true, s)], further, call.result!, BOOLEAN),
  ];
}
