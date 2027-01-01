// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) The export names Node gives an ES module that imports a CommonJS file. Node asks a lexer, which matches token
// shapes without scopes or evaluation; this is its grammar over the syntax tree
// (https://github.com/nodejs/cjs-module-lexer#grammar). Node 24 and 25 run `merve`: beside a getter with effects, an
// assignment still exports the name. What the lexer misses, Node misses: such a name is no named export.

import { extractRequireSpecifier } from "./cjs-rewrite.js";
import { hasLoneSurrogate } from "../../shared/contracts/string-surrogate.js";
import { ts } from "../../ts-api.js";

export interface CjsExportNames {
  readonly names: ReadonlySet<string>;
  /** Specifiers whose export names this file has too. */
  readonly reexports: ReadonlySet<string>;
}

const isNamed = (node: ts.Node, name: string): boolean => ts.isIdentifier(node) && node.text === name;

const isModuleExports = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) && isNamed(node.expression, "module") && node.name.text === "exports";

const isExportsObject = (node: ts.Node): boolean => isNamed(node, "exports") || isModuleExports(node);

const WORD = "[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*";
const WORD_HERE = new RegExp(WORD, "uy");
/** A word, or one member of it: a getter that returns more may have effects. */
const PLAIN_READ = new RegExp(`^${WORD}(\\s*\\.\\s*${WORD}|\\s*\\[\\s*(["'])[^"']*\\2\\s*\\])?$`, "u");

/** The identifier or keyword at `position`; the lexer does not tell them apart. */
function wordAt(source: string, position: number): string | undefined {
  WORD_HERE.lastIndex = position;
  return WORD_HERE.exec(source)?.[0];
}

/** The lexer looks for one `=` after an export's name, so it takes a comparison for an assignment. */
const STARTS_WITH_EQUALS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
]);

/** `exports.name` and `exports["name"]`. */
function exportMember(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isExportsObject(node.expression)) return node.name.text;
  if (!ts.isElementAccessExpression(node) || !isExportsObject(node.expression)) return undefined;
  return ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

/** The `require("x")` that `node` starts with, as in `require("x").part`. */
function leadingRequire(node: ts.Node): string | undefined {
  const start = node.getStart();
  for (let at: ts.Node | undefined = node; at?.getStart() === start; at = ts.forEachChild(at, (child) => child)) {
    const specifier = extractRequireSpecifier(at);
    if (specifier !== null) return specifier;
  }
  return undefined;
}

/** `Object.name(…)`, and what it is called with. */
function objectCall(node: ts.Node, name: string): readonly ts.Expression[] | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const { expression, name: method } = node.expression;
  return isNamed(expression, "Object") && method.text === name ? node.arguments : undefined;
}

/** The value of a getter `{ return value; }`, written as a function or a method, of no parameters. */
function returnedValue(getter: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  const fn = ts.isPropertyAssignment(getter) ? getter.initializer : getter;
  if (!ts.isFunctionExpression(fn) && !ts.isMethodDeclaration(fn)) return undefined;
  const [statement, more] = fn.body?.statements ?? [];
  return fn.parameters.length === 0 && !more && statement && ts.isReturnStatement(statement)
    ? statement.expression
    : undefined;
}

/** Whether a property descriptor holds a value or a plain getter, after an optional `enumerable: true`. */
function describesExport(descriptor: ts.Expression | undefined): boolean {
  if (!descriptor || !ts.isObjectLiteralExpression(descriptor)) return false;
  const [first, second, third] = descriptor.properties;
  const isEnumerable =
    first !== undefined &&
    ts.isPropertyAssignment(first) &&
    isNamed(first.name, "enumerable") &&
    first.initializer.kind === ts.SyntaxKind.TrueKeyword;
  const [property, rest] = isEnumerable ? [second, third] : [first, second];
  if (!property?.name) return false;
  if (isNamed(property.name, "value")) return ts.isPropertyAssignment(property);
  const value = isNamed(property.name, "get") && !rest ? returnedValue(property) : undefined;
  return value !== undefined && PLAIN_READ.test(value.getText());
}

/** `exports[key] = …` or `Object.defineProperty(exports, key, …)` as the last statement of a transpiler's copy loop. */
function copiesKey(statement: ts.Statement | undefined, key: string): boolean {
  if (!statement) return false;
  if (ts.isIfStatement(statement)) return copiesKey(statement.thenStatement, key);
  if (!ts.isExpressionStatement(statement)) return false;
  const { expression } = statement;
  const define = objectCall(expression, "defineProperty");
  if (define) return isExportsObject(define[0]!) && define[1] !== undefined && isNamed(define[1], key);
  return (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isElementAccessExpression(expression.left) &&
    isExportsObject(expression.left.expression) &&
    isNamed(expression.left.argumentExpression, key)
  );
}

/** Babel's `export *`: the `source` of `Object.keys(source).forEach(function (key) { … exports[key] = source[key]; })`. */
function copiedModule(expression: ts.Expression): string | undefined {
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) return undefined;
  const { expression: keys, name } = expression.expression;
  const source = objectCall(keys, "keys")?.[0];
  const [copy] = expression.arguments;
  if (name.text !== "forEach" || !source || !ts.isIdentifier(source) || !copy || !ts.isFunctionExpression(copy))
    return undefined;
  const key = copy.parameters[0]?.name;
  return key && ts.isIdentifier(key) && copiesKey(copy.body.statements.at(-1), key.text) ? source.text : undefined;
}

/** `__exportStar(require("x"), …)` and `__export(require("x"))`, also as members of a helper library. */
function starExport(expression: ts.Expression): string | undefined {
  if (!ts.isCallExpression(expression)) return undefined;
  const { expression: callee, arguments: args } = expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  const [source] = args;
  return source && (isNamed(name, "__export") || isNamed(name, "__exportStar")) ? leadingRequire(source) : undefined;
}

/** The `require("x")` a top-level declaration holds, through Babel's `_interopRequireWildcard` or not. */
function requiredModule(initializer: ts.Expression): string | undefined {
  const [source] =
    ts.isCallExpression(initializer) && isNamed(initializer.expression, "_interopRequireWildcard")
      ? initializer.arguments
      : [initializer];
  return source && leadingRequire(source);
}

class CjsExports implements CjsExportNames {
  readonly names = new Set<string>();
  readonly reexports = new Set<string>();
  /** Top-level variables that hold a required module. */
  private readonly modules = new Map<string, string>();

  constructor(source: ts.SourceFile) {
    for (const statement of source.statements) {
      this.visitTopLevel(statement);
      this.visit(statement);
    }
  }

  private visitTopLevel(statement: ts.Statement): void {
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        const specifier = ts.isIdentifier(name) && initializer ? requiredModule(initializer) : undefined;
        if (specifier !== undefined) this.modules.set((name as ts.Identifier).text, specifier);
      }
    } else if (ts.isExpressionStatement(statement)) {
      const { expression } = statement;
      const specifier = starExport(expression) ?? this.modules.get(copiedModule(expression) ?? "");
      if (specifier !== undefined) this.reexports.add(specifier);
    }
  }

  private visit(node: ts.Node): void {
    if (ts.isBinaryExpression(node) && STARTS_WITH_EQUALS.has(node.operatorToken.kind)) this.assign(node);
    const define = objectCall(node, "defineProperty");
    if (define) this.define(define);
    ts.forEachChild(node, (child) => this.visit(child));
  }

  // Node's lexer skips unpaired surrogates in namespace names. The
  // original CommonJS object still carries the property.
  private expose(name: string | undefined) {
    if (name !== undefined && !hasLoneSurrogate(name)) this.names.add(name);
  }

  private assign({ left, right }: ts.BinaryExpression): void {
    this.expose(exportMember(left));
    if (!isModuleExports(left)) return;
    // Only the last assignment counts: a bundle assigns one per external module.
    this.reexports.clear();
    if (ts.isObjectLiteralExpression(right)) this.assignLiteral(right);
    else this.reexport(right);
  }

  /** `{ a, b: c, ...require("x") }`, up to the first property that is not that simple. */
  private assignLiteral({ properties }: ts.ObjectLiteralExpression): void {
    for (const property of properties) {
      if (ts.isSpreadAssignment(property)) {
        this.reexport(property.expression);
        if (!ts.isIdentifier(property.expression) && extractRequireSpecifier(property.expression) === null) return;
      } else if (!this.addProperty(property)) return;
    }
  }

  /** Adds the name of a literal's property; false where the lexer reads no further. */
  private addProperty(property: ts.ObjectLiteralElementLike): boolean {
    const source = property.getSourceFile().text;
    if (!ts.isPropertyAssignment(property)) {
      // Of `get a() {}` the lexer takes `get`.
      const word = wordAt(source, property.getStart());
      if (word) this.names.add(word);
      return ts.isShorthandPropertyAssignment(property);
    }
    const { name, initializer } = property;
    const value = wordAt(source, initializer.getStart());
    if (!value || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return false;
    this.expose(name.text);
    return source[initializer.getStart() + value.length] === ",";
  }

  private reexport(value: ts.Expression): void {
    const specifier = leadingRequire(value);
    if (specifier !== undefined) this.reexports.add(specifier);
  }

  private define([target, name, descriptor]: readonly ts.Expression[]): void {
    if (!target || !isExportsObject(target) || !name || !ts.isStringLiteral(name)) return;
    if (describesExport(descriptor)) this.expose(name.text);
  }
}

export function cjsExportNames(source: ts.SourceFile): CjsExportNames {
  return new CjsExports(source);
}
