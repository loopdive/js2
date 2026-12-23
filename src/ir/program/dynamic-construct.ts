// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8585) `new callee(…args)` of a dynamic callee (§13.3.5.1.1). A callee the site names as a realm constructor is
 * constructed there, but for a TypedArray of a value that may be an object (`callsShared`). Any other is one of five,
 * tested in this order: a proxy, a wrapper's constructor or Object, a TypedArray constructor, a source function, (#8654)
 * another held realm constructor. The program writes that general form once per operand count, as a shared function
 * (`objects/shared-functions.ts`), but where it is short (`callsShared`). A site that reads a source binding whose
 * function has a direct entry keeps that call.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { taggedArity } from "../core/closure-invocation-callables.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import { constructValue, whereSourceClosure, type Construct } from "./dynamic-function-operations.js";
import {
  HELD_CONSTRUCT_HELPER,
  constructHeldThroughValue,
  heldConstructFunction,
  heldConstructOf,
  holdsShortConstructors,
} from "./dynamic-held-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { proxyInvoke } from "./dynamic-proxy-invocation.js";
import { realmConstructorOf } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { constructTypedArrayThroughValue } from "./dynamic-typed-array.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, IS_OBJECT, namesUnheldSymbol } from "./dynamic-value-kinds.js";
import { sharedConversionCall, type SharedFunction } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The helper symbol of the shared function that constructs with so many arguments: the callee, then the arguments. */
const CONSTRUCT_HELPER = "__ir_construct:";

/**
 * The shared function a construct helper symbol names, if it is one: `new`'s of an operand count, or (#8654) the held
 * constructors'. A third family beside the conversions and the built-ins (`objects/shared-functions.ts`), under the same
 * program flag, `sharedToPrimitive`.
 */
export const sharedConstruct = (symbol: string): SharedFunction | undefined => {
  if (symbol === HELD_CONSTRUCT_HELPER) return { name: "__held_construct", parameters: ["callee", "list"] };
  const arity = taggedArity(symbol, CONSTRUCT_HELPER);
  if (arity === undefined) return undefined;
  const args = Array.from({ length: arity }, (_, index) => `argument${index}`);
  return { name: `__construct:${arity}`, parameters: ["callee", ...args] };
};

/** `instr` at its site. `candidate` is the direct entry of the source binding the callee is read from, if any. */
export function dynamicConstruct(b: ObjectStaticBuilders, instr: Construct, candidate: string | undefined): IrInstr[] {
  const { callee, args } = instr;
  const result = instr.result!;
  const ctor = realmConstructorOf(callee, b.definitions);
  if (ctor !== undefined && !(ctor.family === "typedArray" && callsShared(b, args, true)))
    return dynamicRealmConstruction(b, instr, ctor, args);
  b.kinds.learn(result, b.functionOperations.objects);
  const onlyTypedArray = mayBeTypedArray(b, callee) && !mayBeProxy(b, callee) && !holdsShortConstructors(b.program);
  if (!callsShared(b, args, onlyTypedArray) || (candidate !== undefined && !testsBeforeSource(b, callee)))
    return generalConstruct(b, instr, candidate);
  const symbol = CONSTRUCT_HELPER + args.length;
  const shared: Arm = (r) => [sharedConversionCall(instr, symbol, [callee, ...args], r, CARRIER)];
  if (candidate === undefined) return shared(result);
  // The layout test takes any value, and spares the named function the tests of the realm's constructors.
  const ofSource = constructValue(b.functionOperations, instr, callee, args, candidate);
  return whereSourceClosure(b.functionOperations, callee, ofSource, shared)(result);
}

/** The body of the shared function of an operand count, which a call of its helper symbol stands for. */
function constructFunction(b: ObjectStaticBuilders, call: Call): IrInstr[] {
  const [callee, ...args] = call.args as [IrValueId, ...IrValueId[]];
  return generalConstruct(b, { kind: "dyn.construct", callee, args, result: call.result, resultType: CARRIER });
}

/** What writes the body of the shared function `symbol` names ({@link sharedConstruct}). */
export const constructFunctionOf = (symbol: string): typeof constructFunction | undefined =>
  symbol === HELD_CONSTRUCT_HELPER
    ? heldConstructFunction
    : taggedArity(symbol, CONSTRUCT_HELPER) === undefined
      ? undefined
      : constructFunction;

const mayBeTypedArray = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  holdsFamily(b.program, "typedArray") && b.kinds.kindsOf(callee).includes("function");
const mayBeProxy = (b: ObjectStaticBuilders, callee: IrValueId): boolean => b.kinds.kindsOf(callee).includes("proxy");

/**
 * Whether a site calls the shared function. A TypedArray's construction is long only from an object (`fromObject`), so
 * where it is all a callee of the realm can be (`onlyTypedArray`) and the first argument is known to be no object, the
 * site writes the short one. In a program that names an unheld `Symbol`, converting an object (an element, the key of a
 * proxy's trap) refuses (`toPrimitive`), which has to stay the refusal of the function that constructs.
 */
const callsShared = (b: ObjectStaticBuilders, args: readonly IrValueId[], onlyTypedArray: boolean): boolean =>
  b.program.sharedToPrimitive === true &&
  !namesUnheldSymbol(b.program.objects) &&
  (!onlyTypedArray || (args.length > 0 && b.kinds.kindsOf(args[0]!).some((kind) => IS_OBJECT[kind])));

/** Whether the general form tests `callee` for anything of the realm before it tests for a source function. */
const testsBeforeSource = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  mayBeProxy(b, callee) || mayBeTypedArray(b, callee) || holdsShortConstructors(b.program);

/** Every callee `instr` may have; `candidate` as in {@link dynamicConstruct}. */
function generalConstruct(b: ObjectStaticBuilders, instr: Construct, candidate?: string): IrInstr[] {
  const { callee, args } = instr;
  const ofSource = constructValue(
    b.functionOperations,
    instr,
    callee,
    args,
    candidate,
    heldConstructOf(b, { instr, callee, args }),
  );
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
    proxyInvoke(b, instr, callee, args),
    () => (r) => unproxied(r).map(inCarrierForm),
    instr.result!,
    CARRIER,
  );
}
