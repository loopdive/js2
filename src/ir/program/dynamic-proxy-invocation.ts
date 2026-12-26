// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { argumentArray } from "./dynamic-array-like.js";
import {
  constructOr,
  constructValue,
  whereConstructor,
  constructList,
  getPrototype,
  notConstructor,
  type ListConstruct,
} from "./dynamic-function-operations.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import { constructBuiltin } from "./dynamic-builtin-construction.js";
import { bindsFunctions } from "./dynamic-builtin-methods.js";
import { holdsConstructors } from "./dynamic-held-constructors.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { byProxy } from "./proxy-dispatch.js";
import { crossesRealms, IS_OBJECT, sharesConverting } from "./dynamic-value-kinds.js";
import { sharedCall } from "./shared-function-family.js";
import { CONSTRUCT_HELPER, CONSTRUCT_LIST_HELPER } from "./to-primitive-variants.js";
import { namedKey, callWithList, realmConstructorOf, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { internalMethod, unlessRevoked } from "./dynamic-proxy.js";
import { mayBeProxy, proxyBase, targetOf, throughProxies } from "./proxy-target-checks.js";

/** (#8254) The last target of `proxy` for `operation`, which throws where a proxy on the way is revoked. */
export const liveProxyBase = (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, operation: string) =>
  proxyBase(b, instr, proxy, (layer) => unlessRevoked(b, instr, layer, operation, () => targetOf(layer), CARRIER));

/**
 * §10.5.12 [[Call]] of `proxy` with `self` and the arguments of the caller vector `vector`: the `apply` trap's answer
 * over a fresh array of them; without a trap, Call of the target with the vector itself.
 */
export function proxyCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  self: IrValueId,
  vector: IrValueId,
): Arm {
  const list = b.fresh();
  const callable = b.callable(instr, proxy);
  const invoke = internalMethod(b, instr, proxy, {
    trap: "apply",
    resultType: CARRIER,
    prepare: argumentArray(b, vector, undefined, list),
    operands: [self, list],
    called: (_target, answer, r) => [carried(answer, r)],
    forward: (target) => callWithList(target, self)(vector),
  });
  const notCallable: Arm = (r) => typeErrorAnswer(b, instr, "Value is not callable", r);
  return (r) => [...callable.instrs, b.branch(callable.cond, invoke, notCallable, r, CARRIER)];
}

/**
 * Get(`newTarget`, "prototype"), a proxy's by its [[Get]] (§10.1.14 GetPrototypeFromConstructor). The realm of
 * the default prototype is the last target's (GetFunctionRealm), so a proxy the read revoked throws.
 */
const prototypeReader =
  (b: ObjectStaticBuilders, instr: IrInstr) =>
  (newTarget: IrValueId): Arm => {
    const throughGet =
      (proxy: IrValueId): Arm =>
      (r) => {
        const [name, prototype] = [namedKey(b, "prototype"), b.fresh()];
        const primitive: Arm = (s) => [...liveProxyBase(b, instr, proxy, "construct").instrs, carried(prototype, s)];
        return [
          ...name.instrs,
          objectOperation(b, "get", [proxy, name.key, proxy], prototype),
          ...b.answeringProxies.splitKinds(
            instr,
            prototype,
            (kind) => IS_OBJECT[kind],
            (s) => [carried(prototype, s)],
            () => primitive,
            r,
            CARRIER,
          ),
        ];
      };
    const ordinary =
      (fn: IrValueId): Arm =>
      (r) =>
        getPrototype(b.functionOperations, fn, r);
    return mayBeProxy(b, newTarget) ? byProxy(b, instr, newTarget, throughGet, ordinary, CARRIER) : ordinary(newTarget);
  };

/** (#9676) Whether a function of the program may be a bound proxy, in one that shares its constructions. */
export const mayBindProxies = (b: ObjectStaticBuilders): boolean =>
  sharesConverting(b.program) && bindsFunctions(b.program) && b.functionOperations.admitted.includes("proxy");

/**
 * (#9676) `builtin`, but of the proxy that a bound target may end at, its [[Construct]]: where the program shares the
 * construction, since a proxy without a trap goes on with its own target's.
 */
const boundProxyOr = (b: ObjectStaticBuilders, instr: IrInstr, builtin: ListConstruct): ListConstruct =>
  mayBindProxies(b)
    ? (target, list, newTarget) =>
        byProxy(
          b,
          instr,
          target,
          (proxy) => proxyConstruct(b, instr, proxy, (then) => then(list), newTarget),
          (fn) => builtin(fn, list, newTarget),
          CARRIER,
        )
    : builtin;

/** The body of {@link constructOverList}: `known` is the built-in the call spells as its target, if any. */
const constructTarget =
  (b: ObjectStaticBuilders, instr: IrInstr, known: RealmConstructor | undefined): ListConstruct =>
  (target, list, newTarget) => {
    const readPrototype = prototypeReader(b, instr);
    const ofBuiltin = constructBuiltin(b, instr, known, readPrototype);
    const builtin = known === undefined ? boundProxyOr(b, instr, ofBuiltin) : ofBuiltin;
    return constructList(b.functionOperations, instr, target, list, newTarget, builtin, { readPrototype });
  };

/** Construct(target, list, newTarget) by the program's shared function for it ({@link constructListFunction}). */
const sharedConstructList =
  (instr: IrInstr): ListConstruct =>
  (target, list, newTarget) =>
  (r) => [sharedCall(instr, CONSTRUCT_LIST_HELPER, [target, list, newTarget], r, CARRIER)];

/**
 * (#9097) The [[Construct]] of the built-in, or (#9676) the proxy, that a bound callee of `new` ends at. It holds a
 * construction per built-in the program names, so a program that names one calls the shared function at each site.
 */
export const constructBoundBuiltin = (b: ObjectStaticBuilders, instr: IrInstr): ListConstruct =>
  mayBindProxies(b) || (b.program.objects.newTargetConstructors !== undefined && sharesConverting(b.program))
    ? sharedConstructList(instr)
    : constructBuiltin(b, instr, undefined, prototypeReader(b, instr));

/**
 * Construct(target, list, newTarget) at `instr`, after the checks: `Reflect.construct`'s, and (#9280) a proxy's without
 * a trap, whose new.target may be a proxy. It holds a construction per built-in the program names, so the program
 * writes it once, as a shared function, unless the call spells the one built-in it constructs.
 */
export const constructOverList =
  (b: ObjectStaticBuilders, instr: IrInstr): ListConstruct =>
  (target, list, newTarget) => {
    const known = realmConstructorOf(target, b.definitions);
    return known === undefined && sharesConverting(b.program)
      ? sharedConstructList(instr)(target, list, newTarget)
      : constructTarget(b, instr, known)(target, list, newTarget);
  };

/** The body of the shared function that {@link sharedConstructList} calls. */
export function constructListFunction(b: ObjectStaticBuilders, call: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [target, list, newTarget] = call.args as readonly [IrValueId, IrValueId, IrValueId];
  return constructTarget(b, call, undefined)(target, list, newTarget)(call.result!);
}

/** IsConstructor of `value`: `then` where it, or a proxy's innermost target, is one (§10.5.14 step 7), no trap run. */
export const whereBaseConstructs =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, then: Arm, otherwise: Arm): Arm =>
  (r) => {
    const { base, instrs } = throughProxies(b, instr, value);
    return [...instrs, ...whereConstructor(b.functionOperations, instr, base, then, otherwise)(r)];
  };

/**
 * §10.5.13 [[Construct]] of `proxy` with `newTarget` and the arguments `withList` reads once both are known to be
 * constructors: the `construct` trap's answer, which must be an object; without a trap, [[Construct]] of the target.
 * Where one of them is no constructor, `otherwise` answers.
 */
export function proxyConstruct(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  withList: (then: (list: IrValueId) => Arm) => Arm,
  newTarget: IrValueId = proxy,
  otherwise: Arm = notConstructor(b, instr),
): Arm {
  const construct = (vector: IrValueId): Arm => {
    const list = b.fresh();
    return internalMethod(b, instr, proxy, {
      trap: "construct",
      resultType: CARRIER,
      prepare: argumentArray(b, vector, undefined, list),
      operands: [list, newTarget],
      called: (_target, answer, r) =>
        b.answeringProxies.splitKinds(
          instr,
          answer,
          (kind) => IS_OBJECT[kind],
          (s) => [carried(answer, s)],
          () => (s) => typeErrorAnswer(b, instr, "Proxy construct trap must return an object", s),
          r,
          CARRIER,
        ),
      // (§10.5.13 step 7) new.target is passed on, not reset to the target.
      forward: (target) => constructOverList(b, instr)(target, vector, newTarget),
    });
  };
  const collected = withList(construct);
  const whereBoth = newTarget === proxy ? collected : whereBaseConstructs(b, instr, newTarget, collected, otherwise);
  return whereBaseConstructs(b, instr, proxy, whereBoth, otherwise);
}

/**
 * (#8039) Construct(`callee`, `args`), a proxy's by {@link proxyConstruct}: `construct` answers a callee that is no
 * proxy, `notConstructor` a proxy of no constructor.
 */
export function constructThroughProxies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  construct: (callee: IrValueId) => Arm,
  notConstructor?: Arm,
): Arm {
  if (!mayBeProxy(b, callee)) return construct(callee);
  const withList = (then: (list: IrValueId) => Arm): Arm => {
    // The trap's array reads its length, so a call without arguments has a vector too.
    const [list, absent] = [b.fresh(), b.fresh()];
    return (r) => [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...vectorOf(b, [...args, absent], list, args.length),
      ...then(list)(r),
    ];
  };
  const proxied = (proxy: IrValueId) => proxyConstruct(b, instr, proxy, withList, undefined, notConstructor);
  return byProxy(b, instr, callee, proxied, construct, CARRIER);
}

/**
 * Construct(`callee`, `args`) by the program's shared construction (`CONSTRUCT_HELPER`) where IsConstructor(`callee`),
 * asked in the running realm, else `otherwise`. (#8781) The shared construction runs in a built-in callee's realm, whose
 * copy of the kernel alone knows that realm's constructors.
 */
export const constructShared =
  (b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId, args: readonly IrValueId[], otherwise: Arm): Arm =>
  (r) => {
    const call: Arm = (s) => [sharedCall(instr, CONSTRUCT_HELPER + args.length, [callee, ...args], s, CARRIER)];
    return whereBaseConstructs(b, instr, callee, call, otherwise)(r);
  };

/**
 * (#8781) {@link constructShared} with `new`'s TypeError, which is the running realm's, where the program makes realms,
 * else `ownRealm`: the construction of a program whose constructors are all its own realm's.
 */
export const constructInCalleesRealm = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  ownRealm: Arm,
): Arm => (crossesRealms(b.program) ? constructShared(b, instr, callee, args, notConstructor(b, instr)) : ownRealm);

/**
 * Construct(`callee`, `args`), a callee that is no proxy by `construct`; a proxy's by the program's shared construction
 * (`CONSTRUCT_HELPER`) where it has one, else in place ({@link constructThroughProxies}). `otherwise` answers a proxy of
 * no constructor, the TypeError where left out. (#8781) Where the program makes realms, any callee is constructed by the
 * shared construction, in its own realm, (#9676) and where it may bind a proxy too.
 */
function constructSharing(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  construct: (callee: IrValueId) => Arm,
  otherwise?: Arm,
): Arm {
  if (crossesRealms(b.program) || mayBindProxies(b))
    return constructShared(b, instr, callee, args, otherwise ?? notConstructor(b, instr));
  if (!mayBeProxy(b, callee) || !sharesConverting(b.program))
    return constructThroughProxies(b, instr, callee, args, construct, otherwise);
  const shared = (proxy: IrValueId): Arm => {
    const call: Arm = (r) => [sharedCall(instr, CONSTRUCT_HELPER + args.length, [proxy, ...args], r, CARRIER)];
    return otherwise === undefined ? call : whereBaseConstructs(b, instr, proxy, call, otherwise);
  };
  return byProxy(b, instr, callee, shared, construct, CARRIER);
}

/**
 * (#8684) Construct(`callee`, `args`) where IsConstructor(`callee`), else `otherwise`; the callee may be a proxy, or
 * (#9676) a built-in constructor the program holds as a value, which the program's shared construction knows.
 */
export const constructAnyOr = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  otherwise: Arm,
): Arm =>
  holdsConstructors(b.program) && sharesConverting(b.program)
    ? constructShared(b, instr, callee, args, otherwise)
    : constructSharing(
        b,
        instr,
        callee,
        args,
        (ordinary) => constructOr(b.functionOperations, instr, ordinary, args, otherwise),
        otherwise,
      );

/** (#9073) Construct(`species`, `args`) of a species constructor (ArraySpeciesCreate, a RegExp's species copy). */
export const constructSpecies = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  species: IrValueId,
  args: readonly IrValueId[],
): Arm => constructSharing(b, instr, species, args, (ctor) => constructValue(b.functionOperations, instr, ctor, args));
