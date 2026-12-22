// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7926, #7928) The parameters a dynamic function binds in its entry on the Prepared path (§10.2.11 step 26): a
// default, and a binding pattern over a dynamic argument, left to right; which lists the entry lowering takes; the
// conditional that takes a default. from-ast owns the initializer's lowering, the pattern's and the scope.
import { emitBindingReferenceError } from "../realm/throw-reference-error.js";
import { ts } from "../../ts-api.js";
import { identifierWritesOf, isNonReferenceName } from "../../shared/binding-writes.js";
import { collectReferencedIdentifiers, isFunctionScopeBoundary } from "../analysis/ast-scope.js";
import type { IrFunctionBuilder } from "../builder.js";
import { isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { declaresOverNonSimpleParameters, parameterNames } from "./function-hoisting.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { IrClosureSignature, IrType, IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";

/** A parameter its function binds in the entry: its raw argument, and the type the entry binds it at. */
export interface PendingParameterBinding {
  readonly parameter: ts.ParameterDeclaration;
  readonly rawValue: IrValueId;
  readonly tdzDefault?: string;
  readonly type: IrType;
}

/**
 * (#8383) §15.1.5 ExpectedArgumentCount, a function's `length`, counts the parameters before the first one with a
 * default and before the rest parameter.
 */
export const endsExpectedArguments = (parameter: ts.ParameterDeclaration): boolean =>
  parameter.initializer !== undefined || parameter.dotDotDotToken !== undefined;

/**
 * A parameter whose binding evaluates code: a default, (#8383) a rest parameter (its Array is made), or a pattern
 * over a dynamic argument (its reads are [[Get]]s, its elements have defaults). These bind in the entry, in order; a
 * pattern over a typed argument reads fields only.
 */
export function bindsInEntry(parameter: ts.ParameterDeclaration, type: IrType): boolean {
  return endsExpectedArguments(parameter) || (!ts.isIdentifier(parameter.name) && type.kind === "dynamic");
}

/**
 * §10.2.11 step 26 binds the formals left to right, so an expression in a parameter (a default, or a pattern
 * element's key or default) that names a binding not yet initialized, its own included, reads it in its TDZ: a
 * ReferenceError. In a dynamic entry a direct identifier default can throw at exactly that step.
 * Nested reads still need expression-level tracking and remain a refusal.
 */
function readsParameterInTdz(
  parameters: readonly (ts.ParameterDeclaration | ts.VariableDeclaration)[],
  direct?: Map<ts.Node, string>,
): boolean {
  let reads = false;
  const uninitialized = parameterNames(parameters);
  const readsUninitialized = (node: ts.Node): boolean =>
    ts.isIdentifier(node)
      ? uninitialized.has(node.text) && !isNonReferenceName(node)
      : (ts.forEachChild(node, (child) => readsUninitialized(child) || undefined) ?? false);
  const evaluate = (expression: ts.Node | undefined): void => {
    reads ||= expression !== undefined && readsUninitialized(expression);
  };
  const bind = (name: ts.BindingName, initializer: ts.Expression | undefined): void => {
    evaluate(initializer);
    if (ts.isIdentifier(name)) uninitialized.delete(name.text);
    else
      for (const element of name.elements) {
        if (ts.isOmittedExpression(element)) continue;
        if (element.propertyName && ts.isComputedPropertyName(element.propertyName))
          evaluate(element.propertyName.expression);
        bind(element.name, element.initializer);
      }
  };
  for (const parameter of parameters) {
    const init = parameter.initializer;
    if (direct && ts.isIdentifier(parameter.name) && init && ts.isIdentifier(init) && uninitialized.has(init.text)) {
      direct.set(parameter, init.text);
      uninitialized.delete(parameter.name.text);
    } else bind(parameter.name, init);
  }
  return reads;
}

/** Record direct defaults for dynamic entries. Refuse every unhandled TDZ read before binding. */
export function refuseParameterTdzReads(
  parameters: readonly (ts.ParameterDeclaration | ts.VariableDeclaration)[],
  funcName: string,
  dynamic = false,
): ReadonlyMap<ts.Node, string> {
  const direct = new Map<ts.Node, string>();
  if (readsParameterInTdz(parameters, dynamic ? direct : undefined))
    demoteToLegacy("param-shape-rejected", `ir/from-ast: a parameter reads a binding in its TDZ (${funcName})`);
  return direct;
}

/**
 * (#8490) A write in the parameter list to a parameter without storage of its own: only a parameter the body writes and
 * no closure shares has its slot while the list is bound.
 */
export function refuseParameterListWrite(target: ts.Identifier, funcName: string): void {
  if (ts.findAncestor(target, (node) => (ts.isBlock(node) ? "quit" : ts.isParameter(node))))
    demoteToLegacy(
      "param-shape-rejected",
      `ir/from-ast: a parameter list writes its parameter "${target.text}" (${funcName})`,
    );
}

/** An object rest element at any depth (ES2018 CopyDataProperties), which `dynamic-binding-pattern.ts` refuses. */
const holdsObjectRest = (name: ts.BindingName): boolean =>
  !ts.isIdentifier(name) &&
  name.elements.some(
    (element) =>
      ts.isBindingElement(element) &&
      ((element.dotDotDotToken !== undefined && ts.isObjectBindingPattern(name)) || holdsObjectRest(element.name)),
  );

/**
 * A closure in the parameter list that names a parameter the function writes. A written parameter a closure shares
 * lives in a cell the body's entry makes (`sharedStorage`), after the list is bound, so a closure made in the list has no
 * binding to share with the body. By name, as the TDZ rule is: a write of a shadowing binding only costs a refusal.
 */
function listClosureSharesWrittenParameter(parameters: readonly ts.ParameterDeclaration[], body: ts.Block): boolean {
  const captured = new Set<string>();
  const capture = (node: ts.Node): void => {
    if (isFunctionScopeBoundary(node)) collectReferencedIdentifiers(node, captured);
    else ts.forEachChild(node, capture);
  };
  parameters.forEach(capture);
  const shared = [...parameterNames(parameters)].filter((name) => captured.has(name));
  const writes = (node: ts.Node): boolean =>
    identifierWritesOf(node).some((write) => shared.includes(write.target.text)) ||
    (ts.forEachChild(node, (child) => writes(child) || undefined) ?? false);
  return shared.length > 0 && [...parameters, body].some(writes);
}

/**
 * (#7961) What the entry of an all-dynamic function does not bind of `parameters`, by name: for a function whose
 * refusal is the program's, not an abort body (a class member, `prepared-class-refusals.ts`), asked before its body
 * is lowered.
 */
export function entryBindingRefusal(
  parameters: readonly ts.ParameterDeclaration[],
  body: ts.Block,
): string | undefined {
  if (parameters.some((parameter) => parameter.questionToken)) return "an optional parameter";
  if (parameters.some((parameter) => holdsObjectRest(parameter.name)))
    return "an object rest element in a parameter pattern";
  if (readsParameterInTdz(parameters, new Map())) return "a parameter that reads a binding in its TDZ";
  if (listClosureSharesWrittenParameter(parameters, body))
    return "a closure in its parameters that shares a written parameter";
  return declaresOverNonSimpleParameters(parameters, body.statements.filter(isFunctionLocalDeclaration))
    ? "a function declaration named as a parameter of a list that is not simple"
    : undefined;
}

/**
 * A dynamic binding's value where its initializer is the default (a parameter, §10.2.11 step 26; a pattern element,
 * §14.3.3.3): `lowerInitializer` runs, in place, exactly when `raw` is undefined.
 */
export function lowerDynamicDefault(
  builder: IrFunctionBuilder,
  raw: IrValueId,
  lowerInitializer: () => IrValueId,
): IrValueId {
  const missing = builder.emitTagTest(raw, JS_TAG_IDS.Undefined);
  return builder.emitIfElseValue(missing, lowerInitializer, () => raw, builder.typeOf(raw));
}

/**
 * The all-dynamic contract: its defaults are any expression, evaluated in the body's entry, so only a typed
 * signature's numeric default suffix is re-derived from the source.
 */
export function isDynamicClosureSignature(signature: IrClosureSignature): boolean {
  return signature.returnType?.kind === "dynamic" && signature.params.every((param) => param.kind === "dynamic");
}

/** A supplied value skips the initializer. On undefined, a direct read always throws here. */
export function checkedParameterValue(builder: IrFunctionBuilder, raw: IrValueId, name: string): IrValueId {
  const cond = builder.emitTagTest(raw, JS_TAG_IDS.Undefined);
  const then = builder.collectBodyInstrs(() => emitBindingReferenceError(builder, name, true));
  builder.emitIfStmt({ cond, then, else: [] });
  return raw;
}
