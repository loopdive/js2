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
import {
  NATIVE_FUNCTION_SOURCE,
  NATIVE_FUNCTION_SOURCE_AROUND_NAME,
} from "../../shared/contracts/native-function-source.js";
import {
  IR_CLOSURE_ARGUMENTS_LENGTH,
  IR_CLOSURE_PUBLISH_ARGC,
  IR_CLOSURE_PUBLISH_CONSTRUCT,
  irClosureMethodReference,
} from "../core/closure-invocation-callables.js";
import { defaultPrototype } from "./default-prototype-family.js";
import { constructorBase, unwrapBound } from "./dynamic-bound-construction.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentOf,
  callbackCall,
  callWithList,
  closureCall,
  fixedPrototype,
  realmCall,
  realmConstructorOf,
  typeErrorAnswer,
  typeErrorThen,
  vectorOf,
  type ErrorAnswerBuilders,
} from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, I32, booleanConst, booleanOf, carried } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  article,
  crossesRealms,
  isOrdinaryObject,
  readsSymbolKey,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { HAS_INSTANCE_ID, OBJECT_PROTOTYPE_ID, isCatalogConstructor } from "./builtin-prototype-keys.js";
import {
  bindsFunctions,
  boundFunctionTest,
  builtinMethodChain,
  identityTest,
  isRealmFunction,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import { getMethod, mayDefineUnder } from "./dynamic-symbol.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { linkedObject, linksByProxy } from "./prototype-chain-links.js";
import { inheritsFrom } from "./prototype-chain.js";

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
    readonly nonConstructors: () => readonly string[];
    readonly proxies: ProxyArms | undefined;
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
  options?: ConstructOptions,
): Arm {
  const typeError = notConstructor(b, instr);
  return whereFunction(b, instr, callee, construction(b, instr, callee, args, typeError, options), typeError);
}

/**
 * (#8098) IsConstructor(`value`) (§7.2.4): `then` where it is a function with a [[Construct]], else `otherwise`. The
 * realm's bit answers a source function and a built-in alike (the catalog sets a built-in's, and Symbol's and BigInt's
 * are set though their [[Construct]] throws); a bound function delegates this test to its ultimate target.
 */
export const whereConstructor = (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  whereFunction(b, instr, value, whereConstructs(b, instr, value, then, otherwise), otherwise);

/** {@link whereConstructor} of a function object, or (#9676) of the proxy a bound one ends at. */
const whereConstructs =
  (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const walk = bindsFunctions(b.program) ? constructorBase(b, instr, value) : undefined;
    return [...(walk?.instrs ?? []), ...constructorBit(b, walk?.target ?? value, then, otherwise)(r)];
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

/**
 * [[Construct]] of the function value `callee` over `args`, `nonConstructor` where it has none: Symbol and BigInt have one,
 * which throws. (#7354 G1) Without a source function no dispatcher exists, and `callee` is a built-in the realm holds.
 */
function construction(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  nonConstructor: Arm,
  options?: ConstructOptions,
): Arm {
  if (!b.program.objects.functions) return refuseBuiltin(b, instr);
  const source = constructSourceClosure(b, instr, callee, args, options, nonConstructor);
  const identities = throwingConstructors(b, instr, callee, (r) => [booleanConst(true, r)]);
  if (identities.length === 0) return source;
  // A source closure cannot equal any realm builtin, so (#8002) one layout test spares it even a single identity test.
  return (r) => {
    const [cond, no] = [b.fresh(), (s: IrValueId) => [booleanConst(false, s)]];
    return [
      ...whereSourceClosure(b, callee, no, builtinMethodChain(b, identities, no, BOOLEAN), BOOLEAN)(cond),
      b.branch(cond, notConstructor(b, instr), source, r, CARRIER),
    ];
  };
}

/** [[Construct]]'s call of `fn` with the new `object` as `this`, its result into `answer`. */
export type Invoke = (fn: IrValueId, object: IrValueId, answer: IrValueId) => IrInstr[];

/** An {@link Invoke} with `args`, through the program's dispatcher. */
export const callWith =
  (args: readonly IrValueId[], prototypeMethod?: string): Invoke =>
  (fn, object, answer) => [
    {
      kind: "call",
      target: irClosureMethodReference(args.length),
      args: [object, fn, ...args],
      ...(prototypeMethod && { prototypeMethod }),
      result: answer,
      resultType: CARRIER,
    },
  ];

/** An {@link Invoke} with the arguments in `vector`. */
export const callWithVector =
  (vector: IrValueId): Invoke =>
  (fn, object, answer) =>
    callWithList(fn, object)(vector)(answer);

interface ConstructOptions {
  /** The direct entry of the source binding the callee is read from. */
  readonly prototypeMethod?: string;
  /** The [[Construct]] of the built-in that a bound callee ends at; without it a named abort. */
  readonly boundBuiltin?: ListConstruct;
}

const refusedBuiltin =
  (b: Builders, instr: IrInstr): ListConstruct =>
  () =>
  (r) =>
    b.abort(instr, "new on a bound built-in function", r);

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

type SourceTextBuilders = Pick<Builders, "fresh" | "branch" | "text" | "framed" | "intrinsic" | "program">;
/** The contract that reads the text a source function keeps. */
export const SOURCE_TEXT_READ = "js.object.source-text";

/**
 * §20.2.3.5: the text of the function `value`: (#8327) the one a source or bound function keeps, (#8631) a built-in's
 * NativeFunction text (#9741) with its name, else `unknown` (a function of a TypeScript source, `functionSourceTextOf`).
 * (#8853) Where the build omits the texts, step 4 answers the NativeFunction text for every function.
 */
export const functionSourceText =
  (b: SourceTextBuilders, instr: IrInstr, value: IrValueId, unknown: Arm): Arm =>
  (r) => {
    const nameless: Arm = (s) => {
      const string = b.fresh();
      return [b.text(NATIVE_FUNCTION_SOURCE, string), carried(string, s)];
    };
    if (b.program.omitsFunctionSource) return nameless(r);
    const [name, none] = [b.fresh(), b.fresh()];
    const named: Arm = (s) => {
      const [text, string] = [b.fresh(), b.fresh()];
      const [before, after] = NATIVE_FUNCTION_SOURCE_AROUND_NAME;
      return [
        b.intrinsic(instr, "js.value.as_string", [name], text),
        ...b.framed(before, text, after, string),
        carried(string, s),
      ];
    };
    const native: Arm = (s) => [
      realmCall("js.object.built-in-name", [value], name),
      { kind: "unary", op: "ref.is_null", rand: name, result: none, resultType: BOOLEAN },
      b.branch(none, nameless, named, s, CARRIER),
    ];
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
    const object = b.fresh();
    return [
      ...ordinaryCreate(b, instr, readPrototype, newTarget === callee ? undefined : newTarget)(object),
      ...constructOn(b, instr, callee, object, invoke, newTarget)(r),
    ];
  };
}

/**
 * A new object whose [[Prototype]] is the value `readPrototype` answers, or the realm's default for a primitive:
 * (#8781) that of the realm of `foreign`, a newTarget which need not be the running one's.
 */
export const ordinaryCreate =
  (b: Builders, instr: IrInstr, readPrototype: (result: IrValueId) => IrInstr[], foreign?: IrValueId): Arm =>
  (object) => {
    const prototype = b.fresh();
    const linked: Arm = (s) => {
      const own = b.fresh();
      return [realmCall("js.object.create-null", [], own), ...linkedObject(b, own, prototype)(s)];
    };
    const link = (kind: CarrierKind, s: IrValueId): IrInstr[] =>
      linksByProxy(kind, b.proxies)
        ? linked(s)
        : b.abort(instr, `new with a 'prototype' that is ${article(kind)}, not an ordinary object`, s);
    const whereDefault: Arm = (s) => {
      if (foreign === undefined || !crossesRealms(b.program)) return [realmCall("js.object.create-default", [], s)];
      const byDefault = b.fresh();
      return [
        defaultPrototype(instr, OBJECT_PROTOTYPE_ID, foreign, byDefault),
        realmCall("js.object.create-with-prototype", [byDefault], s),
      ];
    };
    // A primitive prototype always allocates with the realm default. Split
    // once, then retain the per-kind object decisions and proxy refusal.
    const other: Arm = (r) =>
      b.answeringProxies.splitKinds(
        instr,
        prototype,
        (kind) => !IS_OBJECT[kind],
        whereDefault,
        (objects) => (s) => b.answeringProxies.kindChain(instr, prototype, s, link, objects, CARRIER),
        r,
        CARRIER,
        b.admitted.filter((kind) => !isOrdinaryObject(kind)),
      );
    // (#9328) An ordinary object, which nearly every prototype is, takes one test.
    const ordinary = b.fresh();
    return [
      ...readPrototype(prototype),
      realmCall("js.object.is-ordinary-carrier", [prototype], ordinary),
      b.branch(ordinary, (s) => [realmCall("js.object.create-with-prototype", [prototype], s)], other, object, CARRIER),
    ];
  };

/** The rest of {@link ordinaryConstruct}: `callee` runs on the new `object`, which an object result replaces. */
export function constructOn(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  object: IrValueId,
  invoke: Invoke,
  newTarget: IrValueId,
): Arm {
  return (r) => {
    const answer = b.fresh();
    const isObject = b.holds(instr, answer, b.objects);
    const created: Arm = (s) => [carried(object, s)];
    const replaced: Arm = (s) => [
      ...isObject.instrs,
      b.branch(isObject.cond, (t) => [carried(answer, t)], created, s, CARRIER),
    ];
    // (#9328) Most constructors return nothing: `undefined` takes one test instead of one per kind of primitive.
    const nothing = b.fresh();
    return [
      ...(b.program.observesNewTarget ? [closureCall(IR_CLOSURE_PUBLISH_CONSTRUCT, [callee, newTarget], null)] : []),
      ...invoke(callee, object, answer),
      ...b.anyKind(instr, ["undefined"], answer, nothing),
      b.branch(nothing, created, replaced, r, CARRIER),
    ];
  };
}

/**
 * {@link construction} of a `callee` with a source closure's layout: a bound function's is its target's (§10.4.1.2), any
 * other's follows its IsConstructor bit, which rules out accessors and arrow functions.
 */
export function constructSourceClosure(
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  { prototypeMethod, boundBuiltin = refusedBuiltin(b, instr) }: ConstructOptions = {},
  nonConstructor: Arm = notConstructor(b, instr),
): Arm {
  const construct = ordinaryConstruct(b, instr, callee, callWith(args, prototypeMethod));
  return builtinMethodChain(
    b,
    boundTests(b, callee, () => boundConstruct(b, instr, args, callee, boundBuiltin, nonConstructor)),
    constructorBit(b, callee, construct, nonConstructor),
    CARRIER,
  );
}

/** (#9328) `new` of a `callee` that is no source closure and no built-in the program constructs. */
export const constructOther = (b: Builders, instr: IrInstr, callee: IrValueId): Arm => {
  const [typeError, refused] = [notConstructor(b, instr), refuseBuiltin(b, instr)];
  const builtin = builtinMethodChain(
    b,
    throwingConstructors(b, instr, callee, typeError),
    constructorBit(b, callee, refused, typeError),
    CARRIER,
  );
  return whereFunction(b, instr, callee, b.program.objects.functions ? builtin : refused, typeError);
};

const refuseBuiltin =
  (b: Builders, instr: IrInstr): Arm =>
  (r) =>
    b.abort(instr, "new on a built-in function the realm holds", r);

/**
 * (#7979) The tests of `callee` with Symbol and BigInt, where the program holds them: the catalog marks them constructible,
 * so their IsConstructor bit does not tell that `new` throws.
 */
const throwingConstructors = (
  b: Builders,
  instr: IrInstr,
  callee: IrValueId,
  answer: Arm,
): (() => BuiltinMethodTest)[] =>
  b
    .nonConstructors()
    .filter(isCatalogConstructor)
    .map((id) => () => identityTest(b, instr, id, callee, answer));

/** The bound-function test of `value` with `bound`'s answer over its record, where the program can bind one. */
const boundTests = (b: Builders, value: IrValueId, bound: (record: IrValueId) => Arm): (() => BuiltinMethodTest)[] =>
  bindsFunctions(b.program) ? [() => boundFunctionTest(b, value, bound)] : [];

/** `then` where the function object `value`, not bound, carries the realm's IsConstructor bit, else `otherwise`. */
const constructorBit =
  (b: Builders, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const test = b.fresh();
    return [realmCall("js.object.is-constructor", [value], test), b.branch(test, then, otherwise, r, CARRIER)];
  };

/** {@link constructorBit} of `value`, which no bind made and (#9676) which may be a proxy. */
const whereUnboundConstructs = (b: Builders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  b.admitted.includes("proxy")
    ? whereConstructs(b, instr, value, then, otherwise)
    : constructorBit(b, value, then, otherwise);

/** Construct(target, list, newTarget) over operands that passed their checks. */
export type ListConstruct = (target: IrValueId, list: IrValueId, newTarget: IrValueId) => Arm;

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
  builtin: ListConstruct,
  {
    nonConstructor,
    readPrototype,
  }: { readonly nonConstructor?: Arm; readonly readPrototype?: (newTarget: IrValueId) => Arm } = {},
): Arm {
  return (r) => {
    const walk = bindsFunctions(b.program) ? unwrapBound(b, instr, target, { call: { list, newTarget } }) : undefined;
    const fn = walk?.target ?? target;
    const nt = walk?.args?.newTarget ?? newTarget;
    const args = walk?.args?.list ?? list;
    const construct = ordinaryConstruct(b, instr, fn, callWithVector(args), nt, readPrototype?.(nt));
    const invoke = whereSourceClosure(b, fn, construct, builtin(fn, args, nt));
    const valid = nonConstructor ? whereUnboundConstructs(b, instr, fn, invoke, nonConstructor) : invoke;
    return [...(walk?.instrs ?? []), ...valid(r)];
  };
}

function boundConstruct(
  b: Builders,
  instr: IrInstr,
  args: readonly IrValueId[],
  callee: IrValueId,
  builtin: ListConstruct,
  nonConstructor: Arm,
): Arm {
  return (r) => {
    const site = b.fresh();
    return [
      ...siteVector(b, args, site),
      ...constructList(b, instr, callee, site, callee, builtin, { nonConstructor })(r),
    ];
  };
}

function siteVector(b: Builders, args: readonly IrValueId[], result: IrValueId): IrInstr[] {
  if (!args.length) return [{ kind: "const", value: { kind: "null", ty: CARRIER }, result, resultType: CARRIER }];
  return vectorOf(b, args, result);
}

/** `v instanceof C` (§13.10.2 InstanceofOperator). */
export function dynamicInstanceOf(builders: ObjectStaticBuilders, instr: InstanceOf): IrInstr[] {
  const { functionOperations: b, definitions } = builders;
  const { value, target } = instr;
  const ctor = crossesRealms(b.program) ? undefined : realmConstructorOf(target, definitions);
  const id = fixedPrototype(ctor, b.program.objects);
  if (id === undefined) return instanceofOperator(b, instr, value, target)(instr.result!);
  // A direct realm constructor is callable and unbound. Look up @@hasInstance before testing even a primitive.
  const check: Arm = (r) => {
    const prototype = b.fresh();
    return [...b.realmIntrinsic(id, prototype), ...inheritsFrom(b, instr, value, prototype)(r)];
  };
  const isObject = (kind: CarrierKind) => IS_OBJECT[kind];
  const ordinary: Arm = (r) =>
    b.answeringProxies.splitKinds(instr, value, isObject, check, () => notInstance, r, BOOLEAN);
  const ask = askHasInstance(b, instr, value, target);
  const test = b.admitted.includes("symbol") ? byHasInstance(b, instr, target, () => ordinary, ask) : ordinary;
  return test(instr.result!);
}

const unread = (r: IrValueId) => booleanConst(false, r);
const notInstance: Arm = (r) => [unread(r)];

/**
 * InstanceofOperator(`value`, `target`) as a boolean arm. (#8589) OrdinaryHasInstance of a bound function is
 * InstanceofOperator of its target, so `target` is first unwrapped, up to a bound function whose @@hasInstance is not
 * the realm's own. Reading that method is visible, so the walk keeps the one it stopped for.
 */
function instanceofOperator(b: Builders, instr: IrInstr, value: IrValueId, target: IrValueId): Arm {
  if (!bindsFunctions(b.program)) return unboundInstanceof(b, instr, value, target);
  if (!readsSymbolKey(b.program.objects, "hasInstance"))
    return (r) => {
      const walk = unwrapBound(b, instr, target);
      return [...walk.instrs, ...unboundInstanceof(b, instr, value, walk.target)(r)];
    };
  const slot = b.slot("bound @@hasInstance", VALUE);
  const inheritsMethod = (bound: IrValueId): Arm =>
    byHasInstance(
      b,
      instr,
      bound,
      () => (r) => [booleanConst(true, r)],
      (method) => (r) => [writeSlot(slot, method), booleanConst(false, r)],
    );
  return (r) => {
    const [none, method, inherited] = [b.fresh(), b.fresh(), b.fresh()];
    const walk = unwrapBound(b, instr, target, { unwraps: inheritsMethod });
    const ordinary = unboundInstanceof(b, instr, value, walk.target);
    const custom = askHasInstance(b, instr, value, walk.target)(method);
    return [
      b.intrinsic(instr, "js.value.undefined", [], none),
      writeSlot(slot, none),
      ...walk.instrs,
      readSlot(slot, method, CARRIER),
      ...b.anyKind(instr, ["undefined"], method, inherited),
      b.branch(inherited, ordinary, custom, r, BOOLEAN),
    ];
  };
}

/** ToBoolean of `target`'s @@hasInstance `method` called with `value`. */
const askHasInstance =
  (b: Builders, instr: IrInstr, value: IrValueId, target: IrValueId) =>
  (method: IrValueId): Arm =>
  (r) => {
    const answer = b.fresh();
    return [
      ...callbackCall(b, instr, "instanceof", method, target, [value], answer),
      b.intrinsic(instr, "js.value.to_boolean", [answer], r),
    ];
  };

/** GetMethod(`target`, @@hasInstance): `ordinary` where it is `absent` or the realm's own, else `replaced`. */
function byHasInstance(
  b: Builders,
  instr: IrInstr,
  target: IrValueId,
  ordinary: (absent: IrValueId) => Arm,
  replaced: (method: IrValueId) => Arm,
): Arm {
  return (r) => {
    const [method, absent] = [b.fresh(), b.fresh()];
    // (#8589, #8972, #8541) A symbol read, an own-key query or proxy access can expose the realm's own method.
    const { objects } = b.program;
    const exposed = readsSymbolKey(objects, "hasInstance") || objects.queriesOwnKeys || b.admitted.includes("proxy");
    const own = exposed ? isRealmFunction(b, instr, HAS_INSTANCE_ID, method) : undefined;
    const cond = own ? b.fresh() : absent;
    const read = getMethod(b, instr, target, "hasInstance", method, absent);
    if (own) read.push(...own.instrs, booleanOf("i32.or", absent, own.cond, cond));
    return [...read, b.branch(cond, ordinary(absent), replaced(method), r, BOOLEAN)];
  };
}

/**
 * InstanceofOperator(`value`, `target`) of a `target` that OrdinaryHasInstance does not unwrap. Where the realm holds
 * `Symbol`, a non-object `target` is a TypeError and (#8589) GetMethod(`target`, @@hasInstance) decides: a method other
 * than the realm's own is called, its answer converted by ToBoolean; else OrdinaryHasInstance, whose non-callable
 * `target` is a TypeError only where there is no method (the realm's own, §20.2.3.6, answers false). (#9842) Where the
 * program cannot reach that symbol there is no other method, so only a non-callable `target` is asked for it.
 */
function unboundInstanceof(b: Builders, instr: IrInstr, value: IrValueId, target: IrValueId): Arm {
  const notCallable = throwing(b, "Right-hand side of 'instanceof' is not callable", unread);
  if (!b.admitted.includes("symbol")) return hasInstanceSteps(b, instr, value, target, notCallable);
  /** By the method of an object `target`; without another than the realm's, `steps` of what refuses a non-callable. */
  const byMethod =
    (steps: (refusal: Arm) => Arm): Arm =>
    (r) => {
      const object = b.holds(instr, target, b.objects);
      const ordinary = (absent: IrValueId) => steps((s) => [b.branch(absent, notCallable, notInstance, s, BOOLEAN)]);
      const answer = byHasInstance(b, instr, target, ordinary, askHasInstance(b, instr, value, target));
      const notObject = throwing(b, "Right-hand side of 'instanceof' is not an object", unread);
      return [...object.instrs, b.branch(object.cond, answer, notObject, r, BOOLEAN)];
    };
  const ordinary = (refusal: Arm): Arm => hasInstanceSteps(b, instr, value, target, refusal);
  if (mayDefineUnder(b, "hasInstance")) return byMethod(ordinary);
  return ordinary(byMethod((refusal) => refusal));
}

/**
 * (#8589) §7.3.21 OrdinaryHasInstance(`target`, `value`) as a boolean arm, `notCallable` where `target` is not callable:
 * InstanceofOperator over the target of a bound function, else {@link hasInstanceSteps}. The method of a bound `target`
 * itself is not asked, so only what it binds goes through the walk.
 */
export function ordinaryHasInstance(
  b: Builders,
  instr: IrInstr,
  value: IrValueId,
  target: IrValueId,
  notCallable: Arm,
): Arm {
  const steps = hasInstanceSteps(b, instr, value, target, notCallable);
  if (!bindsFunctions(b.program)) return steps;
  const ofTarget =
    (record: IrValueId): Arm =>
    (r) => {
      const next = argumentOf(b, record, 0);
      return [...next.instrs, ...instanceofOperator(b, instr, value, next.value)(r)];
    };
  return builtinMethodChain(b, [() => boundFunctionTest(b, target, ofTarget)], steps, BOOLEAN);
}

/**
 * OrdinaryHasInstance's steps for a `target` that is not bound: `notCallable` where it is not callable ((#8602) a proxy
 * of a function is); a non-object `value` is not an instance (before `prototype` is read); `target`'s `prototype` must
 * be an object, else a TypeError; and `value`'s chain is walked for it (`inheritsFrom`).
 */
function hasInstanceSteps(b: Builders, instr: IrInstr, value: IrValueId, target: IrValueId, notCallable: Arm): Arm {
  const instance = (r: IrValueId): IrInstr[] => {
    const prototype = b.fresh();
    const read = getNamedOf(b, target, "prototype", prototype);
    const objectValue = b.holds(instr, value, b.objects);
    const prototypeObject = b.holds(instr, prototype, b.objects);
    const inherits = inheritsFrom(b, instr, value, prototype);
    const invalid = throwing(b, "Function has non-object prototype in instanceof check", unread);
    const ordinary: Arm = (s) => [
      ...read.instrs,
      read.get,
      ...prototypeObject.instrs,
      b.branch(prototypeObject.cond, inherits, invalid, s, BOOLEAN),
    ];
    return [...objectValue.instrs, b.branch(objectValue.cond, ordinary, notInstance, r, BOOLEAN)];
  };
  return (r) => {
    const callable = b.callable(instr, target);
    return [...callable.instrs, b.branch(callable.cond, instance, notCallable, r, BOOLEAN)];
  };
}
