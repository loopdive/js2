// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) What a file itself shows about the types the compiler left open: a least fixpoint over every store into a
// binding, every call of a function whose callers are all in sight, and every returned value. It starts from the types
// the compiler proves and trusts no annotation, so a binding it gives `number | string` never holds anything else. The
// file counts as the whole program.
import type ts from "typescript";
import {
  type IdentifierWrite,
  identifierValueSymbol,
  skipOuterExpressions,
} from "../../../src/shared/binding-writes.ts";
import { isVarDeclarationList } from "../../../src/shared/var-declaration-lists.ts";
import { ts as api } from "../../../src/ts-api.ts";
import {
  add,
  AN_OBJECT,
  arithmetic,
  ARRAY,
  BOOLEAN,
  FUNCTION,
  isString,
  join,
  keep,
  type Known,
  logical,
  NONE,
  NUMBER,
  numeric,
  only,
  open,
  STRING,
  UNDEFINED,
} from "./known.mts";
import { type Observation, typeIn } from "./observe.mts";
import { isTruth, shortCircuitOperator, valueSources } from "./operators.mts";
import { type Binding, type FunctionNode, indexSource, isBinding, isFunction, type Solved } from "./source-index.mts";

export interface KnownTypes {
  expression(node: ts.Expression): Known;
  /** What a name is bound to, or what a function returns. */
  declared(node: Solved): Known;
}

/** The kinds of expression whose value the file does not show. */
function openExpression(node: ts.Expression): Known {
  if (api.isPropertyAccessExpression(node)) return open("value of a property", node);
  if (api.isElementAccessExpression(node)) return open("element of an array or object", node);
  if (api.isCallExpression(node)) {
    const isMethod = api.isPropertyAccessExpression(skipOuterExpressions(node.expression));
    return open(isMethod ? "result of a method call" : "result of a call", node);
  }
  if (node.kind === api.SyntaxKind.ThisKeyword) return open("this", node);
  return open("other expression", node);
}

/** `for (x of …)`, `for (const x of …)`: every value is an element. */
const isLoopTarget = ({ parent }: ts.Identifier): boolean =>
  api.isForOfStatement(parent) || api.isVariableDeclaration(parent);

/** The functions whose result is an object of its own, not what they return. */
function wrappedResult(fn: FunctionNode): Known | undefined {
  const isAsync = (api.getCombinedModifierFlags(fn) & api.ModifierFlags.Async) !== 0;
  if (fn.asteriskToken) return only(isAsync ? "AsyncGenerator" : "Generator");
  return isAsync ? only("Promise<any>") : undefined;
}

/** `proven`: what the compiler proves without TypeScript's types and without annotations. */
export function knownTypes(source: ts.SourceFile, checker: ts.TypeChecker, proven: Observation): KnownTypes {
  const { nodes, stores, returned, readsArguments, onlyDeclaration, hiddenName, startsUndefined, functionOf, callsOf } =
    indexSource(source, checker);
  const solved = new Map(nodes.map((node) => [node, NONE]));
  const ask = (node: Solved): Known => solved.get(node)!;
  const held = (node: ts.Node): Known | undefined => {
    const type = typeIn(proven, node);
    return type === undefined ? undefined : only(type === "void" ? "undefined" : type);
  };
  const parameter = (declaration: ts.ParameterDeclaration): Known => {
    const fn = declaration.parent as FunctionNode;
    if (declaration.dotDotDotToken) return ARRAY;
    const calls = callsOf(fn);
    if (typeof calls === "string") return open(calls, declaration);
    if (readsArguments.has(fn)) return open("parameter of a function that reads arguments", declaration);
    const index = fn.parameters.indexOf(declaration);
    const passed = calls.map((call): Known => {
      const args = call.arguments ?? [];
      if (args.slice(0, index + 1).some(api.isSpreadElement)) return open("argument of a spread call", call);
      return args[index] ? expression(args[index]) : UNDEFINED;
    });
    if (!declaration.initializer) return join(...passed);
    const { open: unknown, types } = join(...passed);
    const given = keep(join(...passed), (type) => type !== "undefined");
    return unknown || !types.has("undefined") ? given : join(given, expression(declaration.initializer));
  };

  const stored = (write: IdentifierWrite): Known => {
    switch (write.kind) {
      case "value":
        return expression(write.expr);
      case "numeric":
        return numeric(symbolValue(write.target));
      case "key":
        return STRING;
      case "element":
        // An array pattern may ask for more elements than there are.
        return isLoopTarget(write.target) ? element(write.iterable) : join(element(write.iterable), UNDEFINED);
      case "rest":
        return AN_OBJECT;
      case "property":
        return open("value of a property", write.target);
      case "unknown":
        return open("part of a destructured value", write.target);
    }
  };
  const element = (iterable: ts.Expression): Known => {
    const known = expression(iterable);
    if (!known.open && known.types.size === 0) return NONE;
    return isString(known) ? STRING : open("element of an array or object", iterable);
  };

  const variable = (declaration: ts.VariableDeclaration): Known => {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (api.isCatchClause(declaration.parent)) return open("caught value", declaration);
    const written = (symbol && stores.get(symbol)) ?? [];
    const declarations = (symbol?.declarations ?? [declaration]).filter(api.isVariableDeclaration);
    return join(
      ...declarations.flatMap((each): Known[] => {
        const isLet = api.isVariableDeclarationList(each.parent) && !isVarDeclarationList(each.parent);
        return [
          startsUndefined(each) ? UNDEFINED : NONE,
          // `identifierWritesOf` counts the initializer of a `var` only.
          isLet && each.initializer ? expression(each.initializer) : NONE,
        ];
      }),
      ...(symbol?.declarations?.some(api.isParameter) ? [ask(symbol.declarations.find(api.isParameter)!)] : []),
      ...written.map(stored),
    );
  };

  const symbolValue = (node: ts.Identifier): Known => {
    const symbol = identifierValueSymbol(checker, node);
    const declaration = symbol?.valueDeclaration;
    if (node.text === "undefined" && declaration?.getSourceFile() !== source) return UNDEFINED;
    if (!declaration || declaration.getSourceFile() !== source) return open("global or imported name", node);
    if (isBinding(declaration)) return ask(declaration);
    const isOnly = onlyDeclaration(symbol) && !stores.has(symbol) && !hiddenName(declaration);
    return isOnly && (isFunction(declaration) || api.isClassLike(declaration))
      ? FUNCTION
      : open("function name that something else is stored in", node);
  };

  const result = (fn: FunctionNode): Known => {
    const own = wrappedResult(fn) ?? held(fn);
    if (own) return own;
    if (fn.body && !api.isBlock(fn.body)) return expression(fn.body);
    const values = returned.get(fn) ?? [];
    if (values.length === 0) return UNDEFINED;
    const canEnd = (fn.flags & api.NodeFlags.HasImplicitReturn) !== 0;
    return join(canEnd ? UNDEFINED : NONE, ...values.map((value) => (value ? expression(value) : UNDEFINED)));
  };

  const expression = (node: ts.Expression): Known => shown(skipOuterExpressions(node));

  const binary = (node: ts.BinaryExpression): Known => {
    const [left, right] = [expression(node.left), expression(node.right)];
    const shortCircuit = shortCircuitOperator(node);
    if (shortCircuit) return logical(shortCircuit, left, right);
    const { kind } = node.operatorToken;
    return kind === api.SyntaxKind.PlusToken || kind === api.SyntaxKind.PlusEqualsToken
      ? add(left, right)
      : arithmetic(left, right);
  };

  /** The type of an expression the compiler holds as a general value. */
  const shown = (node: ts.Expression): Known => {
    const own = isFunction(node) ? FUNCTION : held(node);
    if (own) return own;
    if (isTruth(node)) return BOOLEAN;
    if (api.isIdentifier(node)) return symbolValue(node);
    const sources = valueSources(node);
    if (sources && !(api.isBinaryExpression(node) && shortCircuitOperator(node)))
      return join(...sources.map(expression));
    if (api.isBinaryExpression(node)) return binary(node);
    if (api.isPrefixUnaryExpression(node) || api.isPostfixUnaryExpression(node)) {
      return node.operator === api.SyntaxKind.PlusToken ? NUMBER : numeric(expression(node.operand));
    }
    if (api.isCallExpression(node)) {
      const callee = functionOf(node.expression);
      return callee && !node.questionDotToken ? ask(callee) : openExpression(node);
    }
    if (api.isNumericLiteral(node)) return NUMBER;
    if (api.isBigIntLiteral(node)) return only("bigint");
    if (api.isStringLiteralLike(node) || api.isTemplateExpression(node) || api.isTypeOfExpression(node)) return STRING;
    if (api.isVoidExpression(node)) return UNDEFINED;
    if (api.isObjectLiteralExpression(node) || api.isNewExpression(node)) return AN_OBJECT;
    if (api.isArrayLiteralExpression(node)) return ARRAY;
    if (api.isRegularExpressionLiteral(node)) return only("RegExp");
    if (api.isClassLike(node)) return FUNCTION;
    switch (node.kind) {
      case api.SyntaxKind.TrueKeyword:
      case api.SyntaxKind.FalseKeyword:
      case api.SyntaxKind.DeleteExpression:
        return BOOLEAN;
      case api.SyntaxKind.NullKeyword:
        return only("null");
      default:
        return openExpression(node);
    }
  };

  const bindingOf = (declaration: Binding): Known => {
    const own = held(declaration);
    if (own) return own;
    const hidden = hiddenName(declaration);
    if (hidden) return open(hidden, declaration);
    if (api.isBindingElement(declaration)) return open("part of a destructured value", declaration);
    if (!api.isParameter(declaration)) return variable(declaration);
    const symbol = checker.getSymbolAtLocation(declaration.name);
    return join(parameter(declaration), ...((symbol && stores.get(symbol)) ?? []).map(stored));
  };

  for (let changed = true; changed; ) {
    changed = false;
    for (const node of nodes) {
      const before = ask(node);
      if (before.open) continue;
      const now = join(before, isFunction(node) ? result(node) : bindingOf(node));
      if (!now.open && now.types.size === before.types.size) continue;
      solved.set(node, now);
      changed = true;
    }
  }
  return { expression, declared: ask };
}
