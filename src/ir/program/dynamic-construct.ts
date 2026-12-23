// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8585) `new callee(…args)` of a dynamic callee (§13.3.5.1.1). A callee the site names as a realm constructor is
 * constructed there, but for a TypedArray of a value that may be an object (`callsShared`). Any other is one of four,
 * tested in this order: a proxy, a held realm constructor, a TypedArray constructor, a source function. The program
 * writes that general form once per operand count, as a shared function (`objects/shared-functions.ts`), but where it is
 * short (`callsShared`). A site that reads a source binding whose function has a direct entry keeps that call.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { taggedArity } from "../core/closure-invocation-callables.js";
import { isTypedArrayFamily } from "./builtin-prototype-keys.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import { constructValue, whereSourceClosure, type Construct } from "./dynamic-function-operations.js";
import { constructHeldThroughValue, constructsByIdentity } from "./dynamic-held-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { proxyConstruct } from "./dynamic-proxy-invocation.js";
import { realmConstructorOf, vectorOf } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { constructTypedArrayThroughValue } from "./dynamic-typed-array.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, IS_OBJECT, sharesConverting } from "./dynamic-value-kinds.js";
import { sharedConversionCall, type SharedFunction } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The helper symbol of the shared function that constructs with so many arguments: the callee, then the arguments. */
const CONSTRUCT_HELPER = "__ir_construct:";
export const isConstructHelper = (symbol: string): boolean => taggedArity(symbol, CONSTRUCT_HELPER) !== undefined;

/** The name of the shared function that constructs with so many arguments. */
const CONSTRUCT_FUNCTION = "__construct:";
/** (#8781) Whether `name` is a shared construct function's. */
export const isSharedConstruct = (name: string): boolean => taggedArity(name, CONSTRUCT_FUNCTION) !== undefined;

/**
 * The shared function a construct helper symbol names, if it is one: a third family beside the conversions and the
 * built-ins (`objects/shared-functions.ts`), under the same program flag, `sharedToPrimitive`.
 */
export const sharedConstruct = (symbol: string): SharedFunction | undefined => {
  const arity = taggedArity(symbol, CONSTRUCT_HELPER);
  if (arity === undefined) return undefined;
  const args = Array.from({ length: arity }, (_, index) => `argument${index}`);
  return { name: CONSTRUCT_FUNCTION + arity, parameters: ["callee", ...args] };
};

/** `instr` at its site. `candidate` is the direct entry of the source binding the callee is read from, if any. */
export function dynamicConstruct(b: ObjectStaticBuilders, instr: Construct, candidate: string | undefined): IrInstr[] {
  const { callee, args } = instr;
  const result = instr.result!;
  const ctor = realmConstructorOf(callee, b.definitions);
  if (ctor !== undefined && !(isTypedArrayFamily(ctor.family) && callsShared(b, args, true)))
    return dynamicRealmConstruction(b, instr, ctor, args);
  b.kinds.learn(result, b.functionOperations.objects);
  const ofSource = constructValue(b.functionOperations, instr, callee, args, candidate);
  const beyondSource = constructsBeyondSource(b, callee);
  const onlyTypedArray = mayBeTypedArray(b, callee) && !mayBeProxy(b, callee) && !constructsByIdentity(b.program);
  if (!callsShared(b, args, onlyTypedArray) || (candidate !== undefined && !beyondSource))
    return generalConstruct(b, instr, ofSource);
  const symbol = CONSTRUCT_HELPER + args.length;
  const shared: Arm = (r) => [sharedConversionCall(instr, symbol, [callee, ...args], r, CARRIER)];
  if (candidate === undefined) return shared(result);
  // The layout test takes any value, and spares the named function the tests of the realm's constructors.
  return whereSourceClosure(b.functionOperations, callee, ofSource, shared)(result);
}

/** The body of the shared function a call of its helper symbol stands for. */
export function constructFunction(b: ObjectStaticBuilders, call: Call): IrInstr[] {
  const [callee, ...args] = call.args as [IrValueId, ...IrValueId[]];
  const instr: Construct = { kind: "dyn.construct", callee, args, result: call.result, resultType: CARRIER };
  return generalConstruct(b, instr, constructValue(b.functionOperations, instr, callee, args));
}

const mayBeTypedArray = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  holdsFamily(b.program, "typedArray") && b.kinds.kindsOf(callee).includes("function");
const mayBeProxy = (b: ObjectStaticBuilders, callee: IrValueId): boolean => b.kinds.kindsOf(callee).includes("proxy");

/**
 * Whether a site calls the shared function. A TypedArray's construction is long only from an object (`fromObject`), so
 * where it is all a callee of the realm can be (`onlyTypedArray`) and the first argument is known to be no object, the
 * site writes the short one.
 */
const callsShared = (b: ObjectStaticBuilders, args: readonly IrValueId[], onlyTypedArray: boolean): boolean =>
  sharesConverting(b.program) &&
  (!onlyTypedArray || (args.length > 0 && b.kinds.kindsOf(args[0]!).some((kind) => IS_OBJECT[kind])));

/** Whether a callee of the general form may be constructed by anything but `constructValue`. */
const constructsBeyondSource = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  mayBeProxy(b, callee) || mayBeTypedArray(b, callee) || constructsByIdentity(b.program);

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
    );
  if (!mayBeProxy(b, callee)) return unproxied(instr.result!);
  return b.answeringProxies.splitKinds(
    instr,
    callee,
    (kind) => kind === "proxy",
    proxyConstruct(b, instr, callee, vectorOfArguments(b, instr)),
    () => (r) => unproxied(r).map(inCarrierForm),
    instr.result!,
    CARRIER,
  );
}

/** The caller vector of `instr`'s arguments. The trap's array reads its length, so no arguments make one too. */
const vectorOfArguments =
  (b: ObjectStaticBuilders, instr: Construct) =>
  (then: (list: IrValueId) => Arm): Arm =>
  (r) => {
    const [list, absent] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...vectorOf(b, [...instr.args, absent], list, instr.args.length),
      ...then(list)(r),
    ];
  };
