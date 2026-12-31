// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8585) `new callee(…args)` of a dynamic callee (§13.3.5.1.1). A callee the site names as a realm constructor is
 * constructed there, but for a TypedArray of a value that may be an object (`callsShared`). Any other is a source
 * function, a proxy, a held realm constructor or a TypedArray constructor. The program writes that general form once per
 * operand count, as a shared function (`objects/shared-functions.ts`), but where it is short (`callsShared`); (#9328) all
 * but the source function in a second one. A site that reads a source binding whose function has a direct entry keeps
 * that call.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { taggedArity } from "../core/closure-invocation-callables.js";
import { isTypedArrayFamily } from "./builtin-prototype-keys.js";
import { unlessAbstract } from "./dynamic-abstract-constructors.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import { completedConstruction } from "./construction-failure.js";
import {
  constructOther,
  constructSourceClosure,
  constructValue,
  whereSourceClosure,
  type Construct,
} from "./dynamic-function-operations.js";
import { constructHeldThroughValue, constructsByIdentity } from "./dynamic-held-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constructBoundBuiltin, constructInCalleesRealm, constructThroughProxies } from "./dynamic-proxy-invocation.js";
import { mayBeProxy } from "./proxy-target-checks.js";
import { realmConstructorOf } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { constructTypedArrayThroughValue } from "./dynamic-typed-array.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { crossesRealms, holdsFamily, IS_OBJECT, sharesConverting } from "./dynamic-value-kinds.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";
import { CONSTRUCT_OTHER_HELPER, CONSTRUCT_HELPER } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The names of the two shared functions by helper prefix. */
const CONSTRUCT_FUNCTIONS = {
  [CONSTRUCT_HELPER]: "__construct",
  [CONSTRUCT_OTHER_HELPER]: "__construct_other",
};

/**
 * The shared function a construct helper symbol names, if it is one: a third family beside the conversions and the
 * built-ins (`objects/shared-functions.ts`), under the same program flag, `sharedToPrimitive`.
 */
export const sharedConstruct = (symbol: string): SharedFunction | undefined => {
  for (const [helper, name] of Object.entries(CONSTRUCT_FUNCTIONS)) {
    const arity = taggedArity(symbol, helper);
    if (arity === undefined) continue;
    const args = Array.from({ length: arity }, (_, index) => `argument${index}`);
    return { name: `${name}:${arity}`, parameters: ["callee", ...args], realmOfParameter: 0 };
  }
  return undefined;
};

export const isConstructHelper = (symbol: string): boolean => sharedConstruct(symbol) !== undefined;

/** `instr` at its site. `candidate` is the direct entry of the source binding the callee is read from, if any. */
export function dynamicConstruct(b: ObjectStaticBuilders, instr: Construct, candidate: string | undefined): IrInstr[] {
  const { callee, args } = instr;
  const result = instr.result!;
  const ctor = realmConstructorOf(callee, b.definitions);
  if (ctor !== undefined && !(isTypedArrayFamily(ctor.family) && callsShared(b, args, true)))
    return dynamicRealmConstruction(b, instr, ctor, args);
  b.kinds.learn(result, b.functionOperations.objects);
  const completed = (construct: Arm): Arm => completedConstruction(b, instr, construct);
  const beyondSource = constructsBeyondSource(b, callee);
  const onlyTypedArray = mayBeTypedArray(b, callee) && !mayBeProxy(b, callee) && !constructsByIdentity(b.program);
  if (!callsShared(b, args, onlyTypedArray) || (candidate !== undefined && !beyondSource))
    return generalConstruct(b, instr, completed(constructSource(b, instr, candidate)));
  const symbol = CONSTRUCT_HELPER + args.length;
  // (#8781) Another realm's constructor is that realm's to construct, but `new`'s TypeError is the running realm's.
  const shared = constructInCalleesRealm(b, instr, callee, args, (r) => [
    sharedCall(instr, symbol, [callee, ...args], r, CARRIER),
  ]);
  if (candidate === undefined) return shared(result);
  // The layout test takes any value, and spares the named function the tests of the realm's constructors.
  const ofClosure = completed(constructClosure(b, instr, candidate));
  return whereSourceClosure(b.functionOperations, callee, ofClosure, shared)(result);
}

/**
 * The body of the shared function a call of its helper `symbol` stands for. (#9328) Where a callee may be more than a source
 * function, one of those is constructed there and any other in a second function, whose many locals would cost each call.
 */
export function constructFunction(b: ObjectStaticBuilders, call: Call, symbol: string): IrInstr[] {
  const [callee, ...args] = call.args as [IrValueId, ...IrValueId[]];
  const instr: Construct = { kind: "dyn.construct", callee, args, result: call.result, resultType: CARRIER };
  const f = b.functionOperations;
  if (taggedArity(symbol, CONSTRUCT_OTHER_HELPER) !== undefined)
    return generalConstruct(b, instr, unlessAbstract(b, instr, callee, constructOther(f, instr, callee)));
  if (!constructsBeyondSource(b, callee)) return generalConstruct(b, instr, constructSource(b, instr));
  const other: Arm = (r) => [sharedCall(instr, CONSTRUCT_OTHER_HELPER + args.length, call.args, r, CARRIER)];
  return whereSourceClosure(f, callee, constructClosure(b, instr), other)(call.result!);
}

/** [[Construct]] of a source function, or of a bound one, which may end at a built-in: of any value, or of a closure. */
const constructing =
  (construct: typeof constructValue | typeof constructSourceClosure) =>
  (b: ObjectStaticBuilders, instr: Construct, prototypeMethod?: string): Arm =>
    construct(b.functionOperations, instr, instr.callee, instr.args, {
      ...(prototypeMethod === undefined ? {} : { prototypeMethod }),
      boundBuiltin: constructBoundBuiltin(b, instr),
    });
const constructSource = constructing(constructValue);
const constructClosure = constructing(constructSourceClosure);

const mayBeTypedArray = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  holdsFamily(b.program, "typedArray") && b.kinds.kindsOf(callee).includes("function");

/**
 * Whether a site calls the shared function. A TypedArray's construction is long only from an object (`fromObject`), so
 * where it is all a callee of the realm can be (`onlyTypedArray`) and the first argument is known to be no object, the
 * site writes the short one.
 */
const callsShared = (b: ObjectStaticBuilders, args: readonly IrValueId[], onlyTypedArray: boolean): boolean =>
  sharesConverting(b.program) &&
  (!onlyTypedArray ||
    crossesRealms(b.program) ||
    (args.length > 0 && b.kinds.kindsOf(args[0]!).some((kind) => IS_OBJECT[kind])));

/** Whether a callee of the general form may be constructed by anything but `constructValue`. */
const constructsBeyondSource = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  mayBeProxy(b, callee) || mayBeTypedArray(b, callee) || constructsByIdentity(b.program) || crossesRealms(b.program);

/** Every callee `instr` may have, `ofSource` where none of the realm's own constructions applies. */
function generalConstruct(b: ObjectStaticBuilders, instr: Construct, ofSource: Arm): IrInstr[] {
  const { callee, args } = instr;
  const unproxied: Arm = (result) =>
    constructHeldThroughValue(
      b,
      { ...instr, result },
      mayBeTypedArray(b, callee)
        ? (r) => constructTypedArrayThroughValue(b, { ...instr, result: r }, ofSource)
        : ofSource,
    ).map(inCarrierForm);
  return constructThroughProxies(b, instr, callee, args, () => unproxied)(instr.result!);
}
