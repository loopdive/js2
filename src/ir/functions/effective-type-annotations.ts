// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isProvenAnnotation } from "../../shared/passed-as-proven.js";
import { ts } from "../../ts-api.js";
import type { IrType } from "../core/types.js";

/**
 * Return the declaration's effective parameter type node.
 *
 * For TypeScript this is the ordinary `param.type`. For JavaScript, the TS
 * parser/checker boundary exposes a standard `@param {T}` annotation through
 * `getJSDocType` while deliberately leaving `param.type` unset. Keeping this
 * lookup in one helper prevents the selector and the shared AST-to-IR
 * signature resolver from disagreeing about the same source declaration. No
 * comment text is parsed and no synthetic annotation is attached to the AST.
 */
export function effectiveIrParamTypeNode(param: ts.ParameterDeclaration): ts.TypeNode | undefined {
  if (param.type) return param.type;
  // A synthesized parameter (factory-built, no parent — the implicit-ctor
  // pipeline in from-ast) carries no JSDoc; `getJSDocType` walks `parent`
  // and would throw. Its type comes from `paramTypeOverrides`.
  if (param.parent === undefined) return undefined;
  return ts.getJSDocType(param);
}

/**
 * Return the declaration's effective return type node, including a JavaScript
 * JSDoc `@returns {T}` annotation when present.
 *
 * The caller still applies the existing narrow primitive/object/dynamic
 * mapping. In particular, this helper does not turn an unannotated, `any`,
 * union, or otherwise unsupported signature into a primitive claim.
 */
export function effectiveIrReturnTypeNode(fn: ts.SignatureDeclaration): ts.TypeNode | undefined {
  return fn.type ?? ts.getJSDocReturnType(fn);
}

/**
 * (#7354 W2) What types a declaration on the native dynamic lane: its syntactic annotation only. A JSDoc tag is a
 * comment (JavaScript callers may pass anything), so it types no parameter, result or binding there. The parameter
 * and result contracts, provenance and the implicit-flow rule all read it. (#9091, #9302) The array proven for one
 * tells the checker what it holds, not how: that takes a proof of its uses (`dynamic/source-number-buffers.ts`,
 * `dynamic/source-number-vectors.ts`).
 */
export function syntacticAnnotation(
  declaration: ts.ParameterDeclaration | ts.VariableDeclaration | ts.SignatureDeclaration,
): ts.TypeNode | undefined {
  const { type } = declaration;
  const isArray = type && (ts.isTypeReferenceNode(type) || ts.isArrayTypeNode(type));
  return isArray && isProvenAnnotation(type) ? undefined : type;
}

/** Whether no parameter and no result of `fn` has a syntactic annotation: a local function is then a dynamic value. */
export const hasNoAnnotation = (fn: ts.SignatureDeclaration): boolean =>
  syntacticAnnotation(fn) === undefined &&
  fn.parameters.every((parameter) => syntacticAnnotation(parameter) === undefined && !parameter.questionToken);

/**
 * The type node a contract `override` is checked against: the `effective` node above, except that a dynamic
 * contract wins over a JSDoc tag ({@link syntacticAnnotation}; #7106's externref-slot projection of a JSDoc
 * parameter is a case of it). A syntactic annotation is still checked against the contract.
 */
export function annotationUnder(
  override: IrType | undefined,
  declaration: ts.ParameterDeclaration | ts.SignatureDeclaration,
  effective: ts.TypeNode | undefined,
): ts.TypeNode | undefined {
  return override?.kind === "dynamic" && syntacticAnnotation(declaration) === undefined ? undefined : effective;
}
