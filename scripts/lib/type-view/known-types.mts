// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) What a file itself shows about the types the compiler left open: a least fixpoint over every store into a
// binding, every call of a function whose callers are all in sight, and every returned value. It starts from the types
// the compiler proves and trusts no annotation, so a binding it gives `number | string` never holds anything else. The
// file counts as the whole program.
import type ts from "typescript";
import { isHoistedVar } from "../../../src/ir/functions/function-hoisting.ts";
import {
  type NamedVariableDeclaration,
  scriptVarReadsFollowInitializer,
} from "../../../src/ir/modules/module-binding-script-var.ts";
import {
  type IdentifierWrite,
  hasDynamicScope,
  identifierValueSymbol,
  identifierWritesOf,
  isBindingSiteName,
  isTypePosition,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../../src/shared/binding-writes.ts";
import { sourceMayWriteGlobalObject, sourceRunsDynamicCode } from "../../../src/shared/intrinsic-prototype-writes.ts";
import { isVarDeclarationList } from "../../../src/shared/var-declaration-lists.ts";
import { ts as api } from "../../../src/ts-api.ts";
import { isLogical, isTruth, OBJECT, type Observation, typeIn } from "./observe.mts";

/** Why nothing is known: the kind of value that is open, and the place it comes from. */
export interface Open {
  readonly reason: string;
  readonly at: ts.Node;
}

/** The types a value can have. None at all is a place no value reaches. */
export interface Known {
  readonly types: ReadonlySet<string>;
  readonly open?: Open;
}

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  api.isVariableDeclaration(node) || api.isParameter(node) || api.isBindingElement(node);

export interface KnownTypes {
  expression(node: ts.Expression): Known;
  /** What a name is bound to, or what a function returns. */
  declared(node: Solved): Known;
}

const NONE: Known = { types: new Set() };
const only = (...types: string[]): Known => ({ types: new Set(types) });
const NUMBER = only("number");
const STRING = only("string");
const BOOLEAN = only("boolean");
const UNDEFINED = only("undefined");
const NUMERIC = only("number", "bigint");
const FUNCTION = only("Function");
const AN_OBJECT = only(OBJECT);
const ARRAY = only("any[]");

const PRIMITIVES = new Set(["number", "string", "boolean", "undefined", "null", "bigint", "symbol"]);
const NULLISH = new Set(["undefined", "null"]);
const isNullish = (type: string): boolean => NULLISH.has(type);
const canBeFalsy = (type: string): boolean => PRIMITIVES.has(type) && type !== "symbol";

const open = (reason: string, at: ts.Node): Known => ({ types: NONE.types, open: { reason, at } });

/** The first operand's reason stays, so that a repeated join is stable. */
function join(...parts: readonly Known[]): Known {
  return parts.find((part) => part.open !== undefined) ?? { types: new Set(parts.flatMap((part) => [...part.types])) };
}

function keep(known: Known, holds: (type: string) => boolean): Known {
  return known.open ? known : { types: new Set([...known.types].filter(holds)) };
}

/** ToNumeric of one operand: only a bigint, or an object that converts to one, gives a bigint. */
function numeric({ types, open }: Known): Known {
  if (open) return NUMERIC;
  return join(...[...types].map((type) => (type === "bigint" ? only(type) : PRIMITIVES.has(type) ? NUMBER : NUMERIC)));
}

/** A number and a bigint do not mix: such an operation throws. */
function arithmetic(left: Known, right: Known): Known {
  const other = numeric(right);
  return keep(numeric(left), (type) => other.types.has(type));
}

const isString = ({ types, open }: Known): boolean => !open && types.size === 1 && types.has("string");

/** What `+` converts one operand to before it adds. */
function addend({ types, open }: Known): Known {
  if (open) return join(STRING, NUMERIC);
  return join(
    ...[...types].map((type) =>
      type === "string" ? STRING : PRIMITIVES.has(type) ? numeric(only(type)) : join(STRING, NUMERIC),
    ),
  );
}

function add(left: Known, right: Known): Known {
  if (isString(left) || isString(right)) return STRING;
  const [a, b] = [addend(left), addend(right)];
  const strings = a.types.has("string") || b.types.has("string") ? STRING : NONE;
  return join(
    strings,
    keep(a, (type) => type !== "string" && b.types.has(type)),
  );
}

function logical(operator: ts.SyntaxKind, left: Known, right: Known): Known {
  const { AmpersandAmpersandToken, AmpersandAmpersandEqualsToken } = api.SyntaxKind;
  const isAnd = operator === AmpersandAmpersandToken || operator === AmpersandAmpersandEqualsToken;
  return join(keep(left, isAnd ? canBeFalsy : (type) => !isNullish(type)), right);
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

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && api.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** Written as a method, or stored in a property where it is created. */
function isMethod(fn: FunctionNode): boolean {
  if (!api.isFunctionExpression(fn) && !api.isArrowFunction(fn)) return true;
  const { parent } = outermostParenthesized(fn);
  return (
    api.isPropertyAssignment(parent) ||
    (api.isBinaryExpression(parent) && api.isPropertyAccessExpression(skipOuterExpressions(parent.left)))
  );
}

/** The functions whose result is an object of its own, not what they return. */
function wrappedResult(fn: FunctionNode): Known | undefined {
  const isAsync = api.getModifiers(fn as ts.HasModifiers)?.some(({ kind }) => kind === api.SyntaxKind.AsyncKeyword);
  if (fn.asteriskToken) return only(isAsync ? "AsyncGenerator" : "Generator");
  return isAsync ? only("Promise<any>") : undefined;
}

/** The declarations of a name; the checker counts `f.member = v` in a JavaScript file as one more. */
const declarationsOf = (symbol: ts.Symbol | undefined): readonly ts.Declaration[] =>
  (symbol?.declarations ?? []).filter((node) => isBinding(node) || isFunction(node) || api.isClassLike(node));

/** Every use, store and returned value of a file, by what it belongs to. */
function indexSource(source: ts.SourceFile, checker: ts.TypeChecker) {
  const uses = new Map<ts.Symbol, ts.Identifier[]>();
  const stores = new Map<ts.Symbol, IdentifierWrite[]>();
  const returned = new Map<ts.Node, ts.Expression[]>();
  const readsArguments = new Set<ts.Node>();
  const nodes: Solved[] = [];
  const push = <K, V>(map: Map<K, V[]>, key: K | undefined, value: V): void => {
    if (key === undefined) return;
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  const symbolOf = (node: ts.Identifier): ts.Symbol | undefined =>
    api.isExportSpecifier(node.parent)
      ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
      : identifierValueSymbol(checker, node);
  const visit = (node: ts.Node, fn: ts.Node | undefined, own: ts.Node | undefined): void => {
    if (isFunction(node) || (isBinding(node) && !isTypePosition(node))) nodes.push(node);
    if (api.isIdentifier(node) && !isTypePosition(node)) {
      if (node.text === "arguments" && own) readsArguments.add(own);
      if (!isBindingSiteName(node)) push(uses, symbolOf(node), node);
    }
    if (api.isReturnStatement(node) && node.expression) push(returned, fn, node.expression);
    for (const write of identifierWritesOf(node)) push(stores, symbolOf(write.target), write);
    if (api.isFunctionLike(node)) {
      fn = node;
      if (!api.isArrowFunction(node)) own = node;
    }
    api.forEachChild(node, (child) => visit(child, fn, own));
  };
  visit(source, undefined, undefined);
  return { nodes, uses, stores, returned, readsArguments };
}

/** `proven`: what the compiler proves without TypeScript's types and without annotations. */
export function knownTypes(source: ts.SourceFile, checker: ts.TypeChecker, proven: Observation): KnownTypes {
  const { nodes, uses, stores, returned, readsArguments } = indexSource(source, checker);
  const isScript = !api.isExternalModule(source);
  const hidden =
    hasDynamicScope(source) || (isScript && (sourceRunsDynamicCode(source) || sourceMayWriteGlobalObject(source)))
      ? "name that code the file does not spell out can reach"
      : undefined;
  const solved = new Map(nodes.map((node) => [node, NONE]));
  const ask = (node: Solved): Known => solved.get(node)!;
  const held = (node: ts.Node): Known | undefined => {
    const type = typeIn(proven, node);
    return type === undefined ? undefined : only(type === "void" ? "undefined" : type);
  };
  const isExported = (declaration: ts.Declaration): boolean =>
    (api.getCombinedModifierFlags(declaration) & api.ModifierFlags.Export) !== 0;

  /** The function `node` always is: its declaration, or the initializer of a binding nothing else is stored in. */
  const functionOf = (callee: ts.Expression): FunctionNode | undefined => {
    const node = skipOuterExpressions(callee);
    if (isFunction(node)) return node;
    const symbol = api.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    const [declaration, ...others] = declarationsOf(symbol);
    if (!declaration || others.length > 0) return undefined;
    const written = stores.get(symbol!) ?? [];
    if (isFunction(declaration)) return written.length === 0 ? declaration : undefined;
    if (!api.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    const value = skipOuterExpressions(declaration.initializer);
    const isOnlyValue = written.every((write) => write.target === declaration.name);
    return isFunction(value) && isOnlyValue && !startsUndefined(declaration) ? value : undefined;
  };

  /** Every call of `fn`, or why the file does not show them all. */
  const callsOf = (fn: FunctionNode): readonly (ts.CallExpression | ts.NewExpression)[] | string => {
    if (hidden) return hidden;
    const holder =
      api.isFunctionDeclaration(fn) || !api.isVariableDeclaration(outermostParenthesized(fn as ts.Expression).parent)
        ? fn
        : (outermostParenthesized(fn as ts.Expression).parent as ts.VariableDeclaration);
    if (!api.isFunctionDeclaration(holder) && !api.isVariableDeclaration(holder))
      return isMethod(fn) ? "parameter of a method" : "parameter of a function that is used as a value";
    if (isExported(holder)) return "parameter of an exported function";
    const names = [holder.name, fn.name].filter((name) => name !== undefined && api.isIdentifier(name));
    const symbols = new Set(names.map((name) => checker.getSymbolAtLocation(name!)));
    const callers: (ts.CallExpression | ts.NewExpression)[] = [];
    for (const symbol of symbols) {
      if (!symbol || declarationsOf(symbol).length !== 1) return "parameter of a function that is declared twice";
      for (const use of uses.get(symbol) ?? []) {
        const callee = outermostParenthesized(use);
        const call = callee.parent;
        if (!(api.isCallExpression(call) || api.isNewExpression(call)) || call.expression !== callee)
          return "parameter of a function that is used as a value";
        callers.push(call);
      }
    }
    return callers;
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

  /** A `var` that code may read before its first store. */
  const startsUndefined = (declaration: ts.VariableDeclaration): boolean => {
    const list = declaration.parent;
    if (!api.isVariableDeclarationList(list)) return false;
    if (api.isForInStatement(list.parent) || api.isForOfStatement(list.parent)) return isVarDeclarationList(list);
    if (!declaration.initializer) return true;
    if (!isVarDeclarationList(list) || !api.isIdentifier(declaration.name)) return false;
    return api.findAncestor(declaration, api.isFunctionLike)
      ? isHoistedVar(declaration, checker)
      : !scriptVarReadsFollowInitializer(checker, declaration as NamedVariableDeclaration);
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
        return element(write.iterable);
      case "rest":
        return AN_OBJECT;
      case "property":
        return open("value of a property", write.target);
      case "unknown":
        return open("part of a destructured value", write.target);
    }
  };
  const element = (iterable: ts.Expression): Known =>
    isString(expression(iterable)) ? STRING : open("element of an array or object", iterable);

  const variable = (declaration: ts.VariableDeclaration): Known => {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    if (hidden) return open(hidden, declaration);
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
    const isOnly = declarationsOf(symbol).length === 1 && !stores.has(symbol) && !hidden;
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
    // The binder's flag also counts a bare `return`.
    const canEnd = (fn.flags & api.NodeFlags.HasImplicitReturn) !== 0;
    return join(canEnd ? UNDEFINED : NONE, ...values.map(expression));
  };

  const expression = (node: ts.Expression): Known => shown(skipOuterExpressions(node));

  const binary = (node: ts.BinaryExpression): Known => {
    const operator = node.operatorToken.kind;
    const right = expression(node.right);
    if (operator === api.SyntaxKind.EqualsToken || operator === api.SyntaxKind.CommaToken) return right;
    const left = expression(node.left);
    if (isLogical(node)) return logical(operator, left, right);
    if (operator === api.SyntaxKind.PlusToken || operator === api.SyntaxKind.PlusEqualsToken) return add(left, right);
    return arithmetic(left, right);
  };

  /** The type of an expression the compiler holds as a general value. */
  const shown = (node: ts.Expression): Known => {
    const own = isFunction(node) ? FUNCTION : held(node);
    if (own) return own;
    if (isTruth(node)) return BOOLEAN;
    if (api.isIdentifier(node)) return symbolValue(node);
    if (api.isBinaryExpression(node)) return binary(node);
    if (api.isConditionalExpression(node)) return join(expression(node.whenTrue), expression(node.whenFalse));
    if (api.isPrefixUnaryExpression(node) || api.isPostfixUnaryExpression(node)) {
      return node.operator === api.SyntaxKind.PlusToken ? NUMBER : numeric(expression(node.operand));
    }
    if (api.isCallExpression(node)) {
      const callee = hidden ? undefined : functionOf(node.expression);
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
