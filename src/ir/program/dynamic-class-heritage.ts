// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8167) The dynamic-value legalization of a derived class's steps over the program's values (`class-values.ts`,
 * `derived-constructors.ts`): ClassDefinitionEvaluation's heritage (§15.7.14 step 8), SuperCall's [[Construct]] of
 * the parent (§13.3.7.1 steps 3–6) and the check of a derived constructor's completion value, written with `new`'s
 * chains (`dynamic-function-operations.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { FUNCTION_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { operand, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { CARRIER, carried, type Arm } from "./dynamic-value-chains.js";
import {
  IS_OBJECT,
  article,
  crossesRealms,
  holdsFamily,
  isOrdinaryObject,
  sharesConverting,
  type CarrierKind,
} from "./dynamic-value-kinds.js";
import { completedConstruction, failedConstruction } from "./construction-failure.js";
import { bindsFunctions, builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { unwrapBound } from "./dynamic-bound-construction.js";
import { builtinSuperTests, mayExtendBuiltin, type SuperOperands } from "./dynamic-builtin-construction.js";
import {
  callWith,
  callWithVector,
  constructOn,
  getPrototype,
  ordinaryCreate,
  throwing,
  whereConstructor,
  whereFunction,
  whereSourceClosure,
  type FunctionOperationBuilders,
  type Invoke,
} from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { unlessRevoked } from "./dynamic-proxy.js";
import { mayBindProxies, whereBaseConstructs } from "./dynamic-proxy-invocation.js";
import { linkFresh } from "./prototype-chain-links.js";
import { byProxy } from "./proxy-dispatch.js";
import { sharedCall } from "./shared-function-family.js";
import { SUPER_BUILTIN_HELPER } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;

const undefinedInto = (b: FunctionOperationBuilders, instr: IrInstr) => (r: IrValueId) =>
  b.intrinsic(instr, "js.value.undefined", [], r);

/**
 * `__ir_class_heritage(heritage, prototype, constructor)`: steps 8.b–8.h for the evaluated `heritage`, then the links
 * of the class's fresh `prototype` object to protoParent and of its `constructor` to constructorParent (step 13).
 * `null` links the prototype to null and leaves the constructor's [[Prototype]] Function.prototype; otherwise
 * IsConstructor(heritage), else a TypeError, and its `prototype` must be an object or null, else a TypeError, and the
 * constructor links to the heritage. (#9722) A protoParent that is a function or a proxy is a link of its own
 * (`prototype-chain-links.ts`); where the program does not expect one, that is the run-time abort. So is a proxy of a
 * constructor: Get of its `prototype` may run a trap, and the realm links a constructor to a function only; (#8254) for a
 * revoked one that Get throws.
 * (#9317) %Function.prototype% has a link of its own.
 */
export function classHeritageAlgorithm(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const f = b.functionOperations;
  const [heritage, prototype, classConstructor] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  const linkTo = (parent: IrValueId) => [realmCall("js.object.set-prototype-link", [prototype, parent])];
  const linked = (prototypeLink: readonly IrInstr[], constructorParent?: IrValueId) => (r: IrValueId) => [
    ...prototypeLink,
    ...(constructorParent !== undefined
      ? [realmCall("js.object.link-constructor-heritage", [classConstructor, constructorParent])]
      : []),
    undefinedInto(f, instr)(r),
  ];
  const link = (parent: IrValueId) => (kind: CarrierKind, r: IrValueId) => {
    if (kind === "null" || isOrdinaryObject(kind)) return linked(linkTo(parent), heritage)(r);
    const exotic = linkFresh(b, kind, prototype, parent);
    const unlinked: Arm = exotic
      ? linked(exotic, heritage)
      : (s) => f.abort(instr, `a class heritage whose prototype is ${article(kind)}`, s);
    if (kind === "function" && holdsFamily(b.program, "function")) {
      const toFunctionPrototype = linked([realmCall("js.object.link-function-prototype", [prototype])], heritage);
      const heir = () => identityTest(f, instr, FUNCTION_PROTOTYPE_ID, parent, toFunctionPrototype);
      return builtinMethodChain(f, [heir], unlinked, CARRIER)(r);
    }
    if (IS_OBJECT[kind]) return unlinked(r);
    return throwing(f, "Class extends value does not have valid prototype property", undefinedInto(f, instr))(r);
  };
  const isConstructor: Arm = (r) => {
    const parent = f.fresh();
    return [
      ...getPrototype(f, heritage, parent),
      ...b.answeringProxies.kindChain(instr, parent, r, link(parent), f.admitted, CARRIER),
    ];
  };
  const notConstructor = throwing(f, "Class extends value is not a constructor or null", undefinedInto(f, instr));
  /** (#8693) A proxy has a [[Construct]] where its innermost target has one (§10.5.14). */
  const liveProxy = (): Arm => (r) => f.abort(instr, "a class heritage that is a proxy of a constructor", r);
  const proxyOfConstructor = unlessRevoked(b, instr, heritage, "get", liveProxy, CARRIER);
  const ofProxy = whereBaseConstructs(b, instr, heritage, proxyOfConstructor, notConstructor);
  const evaluated = (kind: CarrierKind): Arm => {
    switch (kind) {
      case "null":
        return linked(linkTo(heritage));
      case "function":
        return whereConstructor(f, instr, heritage, isConstructor, notConstructor);
      case "proxy":
        return ofProxy;
      default:
        return notConstructor;
    }
  };
  return b.answeringProxies.kindChain(
    instr,
    heritage,
    instr.result!,
    (kind, r) => evaluated(kind)(r),
    f.kinds.kindsOf(heritage),
    CARRIER,
  );
}

/** The new object of a `super(…)` whose parent is a TypedArray or one of `newTargetConstructors`; any other is the abort. */
function builtinSuper(b: ObjectStaticBuilders, operands: SuperOperands): Arm {
  const f = b.functionOperations;
  const unnamed = "super() of a realm built-in constructor no class names as its heritage";
  const otherwise: Arm = (r) => f.abort(operands.instr, unnamed, r);
  return builtinMethodChain(f, builtinSuperTests(b, operands), otherwise, CARRIER);
}

/**
 * (#8822) {@link builtinSuper} at its site. It holds a construction per built-in the program names, so the program
 * writes it once, as a shared function (`objects/shared-functions.ts`), unless there is none ({@link mayExtendBuiltin})
 * or (#9218) the program makes realms, whose constructions also read new.target.
 */
function superOfBuiltin(b: ObjectStaticBuilders, operands: SuperOperands): Arm {
  if (!mayExtendBuiltin(b) || !sharesConverting(b.program) || crossesRealms(b.program))
    return builtinSuper(b, operands);
  const { instr, parent, prototype, list } = operands;
  return (r) => [sharedCall(instr, SUPER_BUILTIN_HELPER, [parent, prototype, list], r, CARRIER)];
}

/** The body of the shared function a call of `SUPER_BUILTIN_HELPER` stands for. */
export function superBuiltinFunction(b: ObjectStaticBuilders, call: Call): IrInstr[] {
  const [parent, prototype, list] = call.args as readonly [IrValueId, IrValueId, IrValueId];
  return builtinSuper(b, { instr: call, parent, prototype, list })(call.result!);
}

/** The arguments of a `super(…)`: how a source parent is called with them, and the vector any other takes. */
interface SuperArguments {
  readonly invoke: Invoke;
  readonly list: Arm;
}

/**
 * `__ir_super_construct(parent, object, newTarget, ...arguments)`: Construct(parent, arguments, newTarget) of a derived
 * constructor's `super(…)`. `object` is the one a constructor that runs on it takes, new from newTarget's `prototype`.
 * (#8470) A bound parent's construction is its target's, which also takes the place of a newTarget that is the bound
 * parent (§10.4.1.2). A source parent's is `new`'s (`constructOn`); a built-in the program names as a heritage makes its
 * object (`dynamic-builtin-construction.ts`) with the [[Prototype]] of `object`, and any other built-in parent is the
 * run-time abort. A parent that is no function (a class that `extends null`) is a TypeError; (#9189) so is one without a
 * [[Construct]], which only a change of the class's [[Prototype]] can make its parent.
 */
export function superConstruct(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const args = instr.args.slice(SUPER_FRAME);
  const list: Arm = (r) => {
    const none = operand(b, instr, args[0]);
    return [...none.instrs, ...vectorOf(b, args.length ? args : [none.value], r, args.length)];
  };
  return constructSuper(b, instr, { invoke: callWith(args), list });
}

/** `__ir_super_construct_list(parent, object, newTarget, vector)`: {@link superConstruct} with a vector of arguments. */
export function superConstructList(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const vector = instr.args[SUPER_FRAME]!;
  return constructSuper(b, instr, { invoke: callWithVector(vector), list: (r) => [carried(vector, r)] });
}

/** The operands of a `super(…)` before its arguments: the parent, the new object and newTarget. */
const SUPER_FRAME = 3;

function constructSuper(b: ObjectStaticBuilders, instr: Call, { invoke, list }: SuperArguments): IrInstr[] {
  const f = b.functionOperations;
  const [parent, object, newTarget] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  f.kinds.learn(instr.result!, f.objects);
  const construct = (fn: IrValueId, target: IrValueId, made: IrValueId, call: SuperArguments): Arm => {
    const builtin: Arm = (r) => {
      const [prototype, vector] = [f.fresh(), f.fresh()];
      f.kinds.learn(prototype, ["object"]);
      return [
        realmCall("js.object.get-prototype-of", [made], prototype),
        ...call.list(vector),
        ...superOfBuiltin(b, {
          instr,
          parent: fn,
          prototype,
          list: vector,
          ...(crossesRealms(b.program) && { newTarget: target }),
        })(r),
      ];
    };
    const refused: Arm = (r) => f.abort(instr, "super() of a class that extends a bound proxy", r);
    const other = mayBindProxies(b)
      ? byProxy(
          b,
          instr,
          fn,
          () => refused,
          () => builtin,
          CARRIER,
        )
      : builtin;
    return whereSourceClosure(f, fn, constructOn(f, instr, fn, made, call.invoke, target), other);
  };
  const constructed: Arm = (r) => {
    if (!bindsFunctions(b.program)) return construct(parent, newTarget, object, { invoke, list })(r);
    const [vector, same, made] = [f.fresh(), f.fresh(), f.fresh()];
    const walk = unwrapBound(f, instr, parent, { call: { list: vector, newTarget } });
    const args = walk.args!;
    const unbound = { invoke: callWithVector(args.list), list: (s: IrValueId) => [carried(args.list, s)] };
    return [
      ...list(vector),
      ...walk.instrs,
      f.intrinsic(instr, "js.value.strict_eq", [args.newTarget, newTarget], same),
      f.branch(
        same,
        (s) => [carried(object, s)],
        ordinaryCreate(f, instr, (s) => getPrototype(f, args.newTarget, s), args.newTarget),
        made,
        CARRIER,
      ),
      ...construct(walk.target, args.newTarget, made, unbound)(r),
    ];
  };
  const whereParent = b.program.objects.setsPrototypeOf ? whereConstructor : whereFunction;
  const notConstructor = throwing(f, "Super constructor is not a constructor", undefinedInto(f, instr));
  const completed = completedConstruction(b, instr, constructed);
  return whereParent(f, instr, parent, completed, notConstructor)(instr.result!);
}

/**
 * `__ir_derived_result(result, bound, record)`: the end of a derived construction (§10.2.2 steps 10–14): `result`, the
 * constructor's completion value, where it is an object, and for `undefined` the `this` its frame's `record` holds, a
 * ReferenceError where that is `undefined`, not bound; any other value is a TypeError.
 */
export function derivedResult(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const f = b.functionOperations;
  const [result, bound, record] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  const boundThis: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      bound,
      (kind) => kind === "undefined",
      failedConstruction(b, instr, "unbound-this", record),
      () => (s) => [carried(bound, s)],
      r,
      CARRIER,
    );
  return b.answeringProxies.kindChain(
    instr,
    result,
    instr.result!,
    (kind, r) => {
      if (IS_OBJECT[kind]) return [carried(result, r)];
      return kind === "undefined" ? boundThis(r) : failedConstruction(b, instr, "invalid-result", record)(r);
    },
    f.kinds.kindsOf(result),
    CARRIER,
  );
}
