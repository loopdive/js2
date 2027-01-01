// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `new` on a value: a direct run of the code of a constructor that the facts know, else the general operation. */
import { holdsPrivateState } from "../analysis/object-flow/instance-state.js";
import { accumulateArray } from "../arrays/array-accumulation.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { chosenCallees } from "../classes/constructed-instances.js";
import { constructGeneral } from "../classes/general-constructions.js";
import { throwIfNullish } from "../classes/present-values.js";
import { allocateSealedInstance, constructedBy, type SealedConstructionSite } from "../classes/sealed-instances.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";
import { CONSTRUCT_SPREAD_HELPER } from "../program/dynamic-realm-calls.js";
import { throwRealmError } from "../realm/realm-intrinsics.js";
import { lowerRegExpFactory } from "../regexp/regexp-factory.js";
import type { ts } from "../../ts-api.js";
import { hasSpreadArgument } from "./counted-arguments.js";
import {
  concreteIntoDynamic,
  dynamicStoreOperand,
  functionObjectDynamicValue,
  type FunctionObjectLoweringHost,
  namedMemberRead,
  nativeClosureCall,
  onPreparedDynamicLane,
} from "./function-object-lowering.js";

/** One of the two callees of `new (a ? A : B)(…)`. A site's callee is steady, and its code runs directly. */
interface Choice {
  readonly callee: ts.Expression;
  readonly site: SealedConstructionSite | undefined;
}

/** Evaluate the callee and arguments in order. A spread constructs over the collected array (#8337). */
export function lowerDynamicConstruct(expr: ts.NewExpression, cx: FunctionObjectLoweringHost): IrValueId {
  const sealed = cx.sealedSites?.construction(expr.expression);
  if (sealed) return constructSealed(expr, sealed, cx);
  const choices = chosenCallees(expr)?.map((callee) => ({ callee, site: cx.sealedSites?.construction(callee) }));
  if (choices?.some(({ site }) => site)) return constructChosen(expr, choices, cx);
  const lower = (argument: ts.Expression) =>
    dynamicStoreOperand(cx.lowerExpression(argument), argument, cx, "construct argument");
  const args = expr.arguments ?? [];
  const kept = (made: IrValueId): IrValueId => {
    if (cx.makesTemporary(expr)) cx.builder.emitObjectTemporary(made);
    return made;
  };
  const general = cx.sealedSites?.generalConstruction(expr);
  if (general)
    return kept(
      constructGeneral(cx.builder, general, args.map(lower), () =>
        namedMemberRead(cx.builder, constructCallee(expr, cx), "prototype"),
      ),
    );
  const callee = constructCallee(expr, cx);
  if (!hasSpreadArgument(expr)) {
    const values = args.map(lower);
    return kept(
      lowerRegExpFactory(expr, cx, callee, values) ??
        cx.builder.emitDynConstruct(callee, values, holdsPrivateState(expr)),
    );
  }
  if (!onPreparedDynamicLane(cx)) {
    throw new IrUnsupportedError(
      "constructor-arity-unsupported",
      "build",
      `ir/from-ast: dynamic construct spread argument escaped selection (${cx.funcName})`,
    );
  }
  const { array } = accumulateArray(cx.builder, args, lower);
  return cx.builder.emitCall(irRuntimeFuncRef(CONSTRUCT_SPREAD_HELPER), [callee, array], irDynamic())!;
}

function constructCallee(expr: ts.NewExpression, cx: FunctionObjectLoweringHost): IrValueId {
  const callee = concreteIntoDynamic(cx.lowerExpression(expr.expression), expr.expression, cx);
  if (cx.builder.typeOf(callee).kind === "dynamic") return callee;
  throw new IrUnsupportedError(
    "constructor-resolution-unsupported",
    "build",
    `ir/from-ast: dynamic construct callee "${expr.expression.getText()}" lost its carrier (${cx.funcName})`,
  );
}

/** (#8948) `new F(…)` of a sealed constructor. (#9117) A direct call runs F's code where it can. */
function constructSealed(
  expr: ts.NewExpression,
  site: SealedConstructionSite,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const early = site.isSteady ? undefined : constructCallee(expr, cx);
  const readCallee = () => early ?? constructCallee(expr, cx);
  if (site.run) return runSealed(site, constructorArguments(expr, cx), readCallee, cx);
  let instance!: IrValueId;
  const make = () => (instance = allocateSealed(site, readCallee, cx));
  const result = nativeClosureCall(early!, make, expr.arguments ?? [], cx);
  return constructedBy(cx.builder, site, instance, result);
}

const constructorArguments = (expr: ts.NewExpression, cx: FunctionObjectLoweringHost): readonly IrValueId[] =>
  (expr.arguments ?? []).map((argument) => functionObjectDynamicValue(cx.lowerExpression(argument), argument, cx));

/** §10.2.2 step 5: the prototype is read, and the object made, after the arguments. */
const allocateSealed = (
  site: SealedConstructionSite,
  readCallee: () => IrValueId,
  { builder }: FunctionObjectLoweringHost,
): IrValueId => allocateSealedInstance(builder, site, () => namedMemberRead(builder, readCallee(), "prototype"));

/** Makes the instance and runs the site's code on it, which it has. */
function runSealed(
  site: SealedConstructionSite,
  given: readonly IrValueId[],
  readCallee: () => IrValueId,
  cx: FunctionObjectLoweringHost,
): IrValueId {
  if (site.mayBeNullish)
    throwIfNullish(cx.builder, readCallee(), () =>
      throwRealmError("%TypeError%", "Value is not a constructor", cx.builder),
    );
  const instance = allocateSealed(site, readCallee, cx);
  return constructedBy(cx.builder, site, instance, site.run!(cx.builder, instance, given));
}

/** (#10835) `new (a ? A : B)(…)`, where A, B or both are sealed constructors. */
function constructChosen(
  expr: ts.NewExpression,
  choices: readonly Choice[],
  cx: FunctionObjectLoweringHost,
): IrValueId {
  const { builder } = cx;
  const callee = constructCallee(expr, cx);
  const given = constructorArguments(expr, cx);
  const make = (site: SealedConstructionSite | undefined) => (): IrValueId =>
    site ? runSealed(site, given, () => callee, cx) : builder.emitDynConstruct(callee, given, holdsPrivateState(expr));
  // Reading the callee of a site does nothing else, unlike that of the other one.
  const known = choices.find(({ site }) => site)!;
  const other = choices.find((choice) => choice !== known)!;
  const knownCallee = functionObjectDynamicValue(cx.lowerExpression(known.callee), known.callee, cx);
  const isKnown = builder.emitDynEq(callee, knownCallee, { loose: false, negate: false });
  return builder.emitIfElseValue(isKnown, make(known.site), make(other.site), irDynamic());
}
