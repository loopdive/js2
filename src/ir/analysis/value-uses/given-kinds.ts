// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The kinds of value that the code itself makes and hands on, also where the analysis knows only some of them,
// and for typed arrays, which it does not follow.
import type ts from "typescript";
import { isNullish, isNumber, objectsOf, type Type } from "../object-flow/known.js";
import { isBinding, isFunction } from "../object-flow/source-index.js";
import { identifierValueSymbol } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { EITHER, GIVES_SAME, isWrapper } from "./use-evidence.js";
import { isTypedArray } from "./guessed-kinds.js";
import type { UsedProgram } from "./use-graph.js";
import type { Kind } from "./value-uses.js";

export class GivenKinds {
  readonly #ofParameter = new Map<ts.ParameterDeclaration, ReadonlySet<Kind>>();

  constructor(private readonly program: UsedProgram) {}

  /** What the calls inside pass. */
  ofParameter(parameter: ts.ParameterDeclaration): ReadonlySet<Kind> {
    const found = this.#ofParameter.get(parameter);
    if (found) return found;
    const kinds = new Set<Kind>();
    // A function that calls itself asks for its own parameter again.
    this.#ofParameter.set(parameter, kinds);
    const { known } = this.program;
    this.#addTypes(known.declared(parameter).types, kinds);
    if (parameter.initializer) this.#add(parameter.initializer, kinds);
    const position = parameter.parent.parameters.indexOf(parameter);
    for (const call of known.flow.functions.callersOf(parameter.parent)) {
      const given = api.isCallExpression(call) || api.isNewExpression(call) ? call.arguments?.[position] : undefined;
      if (given) this.#add(given, kinds);
    }
    return kinds;
  }

  of(node: ts.Expression): ReadonlySet<Kind> {
    const kinds = new Set<Kind>();
    this.#add(node, kinds);
    return kinds;
  }

  #add(node: ts.Expression, kinds: Set<Kind>): void {
    const { types, open } = this.program.known.expression(node);
    this.#addTypes(types, kinds);
    if (!open) return;
    if (isWrapper(node)) this.#add(node.expression, kinds);
    else if (api.isConditionalExpression(node)) {
      this.#add(node.whenTrue, kinds);
      this.#add(node.whenFalse, kinds);
    } else if (api.isBinaryExpression(node) && EITHER.has(node.operatorToken.kind)) {
      if (node.operatorToken.kind !== api.SyntaxKind.AmpersandAmpersandToken) this.#add(node.left, kinds);
      this.#add(node.right, kinds);
    } else if (api.isNewExpression(node)) {
      for (const { origin } of objectsOf(this.program.known.expression(node.expression)))
        if (typeof origin.at === "string" && isTypedArray(origin.at)) kinds.add(origin.at);
    } else if (api.isCallExpression(node) && api.isPropertyAccessExpression(node.expression)) {
      if (GIVES_SAME.has(node.expression.name.text)) this.#add(node.expression.expression, kinds);
    } else if (api.isIdentifier(node)) this.#addVariable(node, kinds);
  }

  #addVariable(name: ts.Identifier, kinds: Set<Kind>): void {
    const declaration = identifierValueSymbol(this.program.checker, name)?.valueDeclaration;
    if (!declaration || !isBinding(declaration)) return;
    if (api.isParameter(declaration) && isFunction(declaration.parent))
      for (const kind of this.ofParameter(declaration)) kinds.add(kind);
    else if (api.isVariableDeclaration(declaration)) {
      const only = this.program.known.onlyValue(name);
      if (only) this.#add(only, kinds);
    }
  }

  #addTypes(types: Iterable<Type>, kinds: Set<Kind>): void {
    for (const type of types) {
      const kind = kindOf(type);
      if (kind) kinds.add(kind);
    }
  }
}

function kindOf(type: Type): Kind | undefined {
  if (isNumber(type)) return "number";
  if (typeof type !== "string")
    return type.name === "Date" ? "date" : type.code ? "function" : type.isIterable ? "array" : "object";
  if (type === "Date") return "date";
  if (type === "string" || type === "boolean") return type;
  return isNullish(type) || type === "bigint" || type === "symbol" ? undefined : "object";
}
