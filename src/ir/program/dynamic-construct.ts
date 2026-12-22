// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8585) `new callee(…args)` of a dynamic callee (§13.3.5.1.1). A callee the site names as a realm constructor is
 * constructed there, but for a TypedArray of a value that may be an object. Any other is one of four, tested in this
 * order: a proxy, a held realm constructor, a TypedArray constructor, a source function. The program writes that
 * general form once per operand count, as a shared function (`objects/shared-functions.ts`). A site that names a
 * source function keeps its direct call.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import { taggedArity } from "../core/closure-invocation-callables.js";
import { inCarrierForm } from "./dynamic-carrier-types.js";
import { constructValue, whereSourceClosure, type Construct } from "./dynamic-function-operations.js";
import { constructHeldThroughValue, holdsConstructors } from "./dynamic-held-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { proxyInvoke } from "./dynamic-proxy-invocation.js";
import { realmConstructorOf } from "./dynamic-realm-calls.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { constructTypedArrayThroughValue } from "./dynamic-typed-array.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, IS_OBJECT } from "./dynamic-value-kinds.js";
import type { SharedFunction } from "./shared-function.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The helper symbol of the shared function that constructs with so many arguments: the callee, then the arguments. */
const CONSTRUCT_HELPER = "__ir_construct:";
export const isConstructHelper = (symbol: string): boolean => taggedArity(symbol, CONSTRUCT_HELPER) !== undefined;

export const sharedConstruct = (symbol: string): SharedFunction | undefined => {
  const arity = taggedArity(symbol, CONSTRUCT_HELPER);
  if (arity === undefined) return undefined;
  const args = Array.from({ length: arity }, (_, index) => `argument${index}`);
  return { name: `__construct:${arity}`, parameters: ["callee", ...args] };
};

/** `instr` at its site. `candidate` is the source entry the callee is, unless it was reassigned. */
export function dynamicNew(b: ObjectStaticBuilders, instr: Construct, candidate: string | undefined): IrInstr[] {
  const { callee, args } = instr;
  const result = instr.result!;
  const ctor = realmConstructorOf(callee, b.definitions);
  if (ctor !== undefined && !(b.program.sharesFunctions && ctor.family === "typedArray" && mayPassObject(b, args)))
    return dynamicRealmConstruction(b, instr, ctor, args);
  b.kinds.learn(result, b.functionOperations.objects);
  const ofSource = constructValue(b.functionOperations, instr, callee, args, candidate);
  if (!b.program.sharesFunctions) return generalConstruct(b, instr, ofSource);
  const shared: Arm = (r) => [
    {
      kind: "call",
      target: irRuntimeFuncRef(CONSTRUCT_HELPER + args.length),
      args: [callee, ...args],
      result: r,
      resultType: CARRIER,
      ...(instr.site === undefined ? {} : { site: instr.site }),
    },
  ];
  if (candidate === undefined) return shared(result);
  if (!constructsBeyondSource(b, callee)) return ofSource(result);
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

/** Only an object as the first argument makes a TypedArray's construction long (`fromObject`); a length stays inline. */
const mayPassObject = (b: ObjectStaticBuilders, args: readonly IrValueId[]): boolean =>
  args.length > 0 && b.kinds.kindsOf(args[0]!).some((kind) => IS_OBJECT[kind]);

/** Whether a callee of the general form may be constructed by anything but `constructValue`. */
const constructsBeyondSource = (b: ObjectStaticBuilders, callee: IrValueId): boolean =>
  mayBeProxy(b, callee) || mayBeTypedArray(b, callee) || holdsConstructors(b.program);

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
    proxyInvoke(b, instr, callee, args),
    () => (r) => unproxied(r).map(inCarrierForm),
    instr.result!,
    CARRIER,
  );
}
