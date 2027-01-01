// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) The code a CommonJS file starts with that no other module can tell from code that runs earlier or later: it
// makes values (functions, literals, classes) and puts them into the file's own variables, objects and exports. The
// modules this code requires may be loaded before the file, and a file that has no other code may run at any time.
//
// The reader follows evaluation order and stops at the first operation it does not know: a call, a read of an object
// the file did not make (a getter, a value another module may change), a loop, a name not initialized yet.

import { isWrapperName, memberName, type WrapperNames, wrapperNames } from "./cjs-wrapper-names.js";
import { stripParens } from "../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { hasModifier } from "../../resolve/module-specifiers.js";

export interface LeadingCode {
  /** The linked modules it requires, in order. */
  readonly specifiers: ReadonlySet<string>;
  /** Whether that is all of the file's top-level code. */
  readonly isWholeFile: boolean;
}

/** `object` and `function`: made by the file, with no accessor and no read-only property but those of a function. */
type Kind = "primitive" | "object" | "function" | "value";

const FUNCTION_MEMBERS = new Set(["arguments", "caller", "length", "name"]);

class LeadingCodeReader {
  readonly specifiers = new Set<string>();
  /** What the initialized variables and functions of the file hold, and `exports` and `module.exports`. */
  private readonly held = new Map<string, Kind>([
    ["exports", "object"],
    ["module.exports", "object"],
  ]);
  /** What `exports.name = …` has stored. */
  private readonly exported = new Map<string, Kind>();
  /** The functions of the file that {@link wrapsAsDefault}. */
  private readonly interops = new Set<string>();
  /** Names that `Object.defineProperty` has given some object: a store or a read may do more than that now. */
  private readonly defined = new Set<string>();
  /** In an operand that may not be evaluated, which may only make or name a value. */
  private inBranch = false;

  constructor(
    private readonly source: ts.SourceFile,
    private readonly names: WrapperNames,
    private readonly isLinked: (specifier: string, call: ts.CallExpression) => boolean,
  ) {
    for (const statement of source.statements) {
      if (!ts.isFunctionDeclaration(statement) || !statement.name) continue;
      this.held.set(statement.name.text, statement.asteriskToken || statement.modifiers ? "value" : "function");
      if (wrapsAsDefault(statement)) this.interops.add(statement.name.text);
    }
  }

  /** Whether the whole statement was read. */
  readStatement(statement: ts.Statement): boolean {
    if (ts.isFunctionDeclaration(statement) || ts.isEmptyStatement(statement)) return true;
    if (ts.isExpressionStatement(statement)) return this.read(statement.expression) !== undefined;
    if (ts.isClassDeclaration(statement)) {
      if (!statement.name || !isPlainClass(statement)) return false;
      this.held.set(statement.name.text, "value");
      return true;
    }
    return ts.isVariableStatement(statement) && statement.declarationList.declarations.every((d) => this.declare(d));
  }

  private declare({ name, initializer, parent }: ts.VariableDeclaration): boolean {
    const kind = initializer ? this.read(initializer) : "primitive";
    // A binding pattern reads members of the value.
    if (kind === undefined || !ts.isIdentifier(name)) return false;
    const isRepeated = this.held.has(name.text) && isVarDeclarationList(parent as ts.VariableDeclarationList);
    if (initializer || !isRepeated) this.hold(name.text, kind);
    if (initializer && wrapsAsDefault(helperFunction(initializer))) this.interops.add(name.text);
    return true;
  }

  /** The variable `name` holds another value now. */
  private hold(name: string, kind: Kind): void {
    this.held.set(name, kind);
    this.interops.delete(name);
    if (name === "exports") this.exported.clear();
  }

  /** What the expression gives; undefined where the reading ends. */
  private read(expression: ts.Expression): Kind | undefined {
    const node = stripParens(expression);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return "primitive";
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return "primitive";
    if (node.kind === ts.SyntaxKind.NullKeyword) return "primitive";
    if (node.kind === ts.SyntaxKind.ThisKeyword) return "object";
    if (ts.isFunctionExpression(node)) return node.asteriskToken || node.modifiers ? "value" : "function";
    if (ts.isArrowFunction(node) || ts.isRegularExpressionLiteral(node)) return "value";
    if (ts.isClassExpression(node)) return isPlainClass(node) ? "value" : undefined;
    if (ts.isIdentifier(node)) return this.readName(node);
    if (ts.isObjectLiteralExpression(node)) return this.readObject(node);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every((e) => this.read(e)) ? "value" : undefined;
    if (ts.isPrefixUnaryExpression(node)) return this.readUnary(node);
    if (ts.isVoidExpression(node)) return this.read(node.expression) && "primitive";
    if (ts.isTypeOfExpression(node)) return this.read(node.expression) && "primitive";
    if (ts.isConditionalExpression(node))
      return this.read(node.condition) && this.readBranch(node.whenTrue) && this.readBranch(node.whenFalse);
    if (ts.isBinaryExpression(node)) return this.readBinary(node);
    if (ts.isCallExpression(node)) return this.readCall(node);
    return this.readMember(node);
  }

  private isExports(node: ts.Node): boolean {
    return isWrapperName(node, "exports", this.source);
  }

  private isWrapper(node: ts.Node, name: "exports" | "module" | "require"): boolean {
    return !this.names.replaced.has(name) && isWrapperName(node, name, this.source);
  }

  private readName(name: ts.Identifier): Kind | undefined {
    if (this.isWrapper(name, "module")) return "value";
    return this.held.get(name.text) ?? (name.text === "undefined" ? "primitive" : undefined);
  }

  private readObject({ properties }: ts.ObjectLiteralExpression): Kind | undefined {
    let kind: Kind = "object";
    for (const property of properties) {
      if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) return undefined;
      if (ts.isAccessor(property) || ts.isPrivateIdentifier(property.name) || property.name.text === "__proto__")
        kind = "value";
      const value = ts.isPropertyAssignment(property)
        ? this.read(property.initializer)
        : !ts.isShorthandPropertyAssignment(property) || this.readName(property.name);
      if (!value) return undefined;
    }
    return kind;
  }

  private readUnary({ operator, operand }: ts.PrefixUnaryExpression): Kind | undefined {
    if (operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken) return undefined;
    const kind = this.read(operand);
    return kind && (kind === "primitive" || operator === ts.SyntaxKind.ExclamationToken) ? "primitive" : undefined;
  }

  private readBranch(node: ts.Expression): Kind | undefined {
    const outer = this.inBranch;
    this.inBranch = true;
    const kind = this.read(node);
    this.inBranch = outer;
    return kind && "value";
  }

  private readBinary({ left, operatorToken, right }: ts.BinaryExpression): Kind | undefined {
    const operator = operatorToken.kind;
    if (operator === ts.SyntaxKind.EqualsToken) return this.assign(stripParens(left), right);
    if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) return undefined;
    const first = this.read(left);
    if (!first) return undefined;
    switch (operator) {
      case ts.SyntaxKind.CommaToken:
        return this.read(right);
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return this.readBranch(right);
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return this.read(right) && "primitive";
      case ts.SyntaxKind.InKeyword:
      case ts.SyntaxKind.InstanceOfKeyword:
        return undefined;
      default:
        return first === "primitive" && this.read(right) === "primitive" ? "primitive" : undefined;
    }
  }

  private assign(target: ts.Expression, right: ts.Expression): Kind | undefined {
    if (this.inBranch) return undefined;
    if (ts.isIdentifier(target)) {
      const kind = this.read(right);
      if (!kind || !(this.isExports(target) || isVariable(this.source, target.text))) return undefined;
      this.hold(target.text, kind);
      return kind;
    }
    const name = memberName(target);
    if (name === undefined) return undefined;
    const object = (target as ts.AccessExpression).expression;
    if (name === "exports" && this.isWrapper(object, "module")) {
      const kind = this.read(right);
      if (kind) this.held.set("module.exports", kind);
      return kind;
    }
    const owner = this.read(object);
    const kind = owner && this.read(right);
    if (!kind || !this.isPlainStore(owner, name, kind)) return undefined;
    // Another name of the same object may store the same property.
    this.exported.delete(name);
    if (this.isExports(object)) this.exported.set(name, kind);
    return kind;
  }

  private isPlainStore(owner: Kind, name: string, kind: Kind): boolean {
    if (name === "__proto__" || this.defined.has(name)) return false;
    if (owner === "function") return !FUNCTION_MEMBERS.has(name) && (name !== "prototype" || kind === "object");
    return owner === "object";
  }

  private readCall(call: ts.CallExpression): Kind | undefined {
    if (this.inBranch) return undefined;
    const required = this.names.requires.find((known) => known.call === call);
    if (required) {
      if (call.arguments.length !== 1 || !this.isLinked(required.specifier, call)) return undefined;
      this.specifiers.add(required.specifier);
      return "value";
    }
    if (memberName(call.expression) === "defineProperty") return this.define(call);
    const isRead = this.read(call.expression) && call.arguments.every((argument) => this.read(argument));
    // Any other call ends the reading, but the function and the arguments come before it.
    const isInterop = ts.isIdentifier(call.expression) && this.interops.has(call.expression.text);
    return isRead && isInterop ? "value" : undefined;
  }

  /** `Object.defineProperty(exports, "name", { … })`. */
  private define({ expression, arguments: args }: ts.CallExpression): Kind | undefined {
    const [target, name, descriptor, more] = args;
    if (!descriptor || more || !ts.isStringLiteralLike(name!)) return undefined;
    const callee = (expression as ts.AccessExpression).expression;
    if (!ts.isIdentifier(callee) || callee.text !== "Object" || this.held.has("Object")) return undefined;
    if (this.read(target!) !== "object" || !ts.isObjectLiteralExpression(descriptor)) return undefined;
    if (!this.read(descriptor) || this.defined.has(name.text)) return undefined;
    this.defined.add(name.text);
    return "object";
  }

  private readMember(node: ts.Expression): Kind | undefined {
    const name = memberName(node);
    if (name === undefined || (node as ts.AccessExpression).questionDotToken) return undefined;
    const object = (node as ts.AccessExpression).expression;
    if (name === "exports" && this.isWrapper(object, "module")) return this.held.get("module.exports");
    const owner = this.read(object);
    if (this.isExports(object) && !this.defined.has(name) && this.exported.has(name)) return this.exported.get(name);
    if (owner === "function" && name === "prototype") return "object";
    // TypeScript's helpers, `this && this.__importDefault || function …`: no name of a prototype.
    return owner === "object" && name.startsWith("__") && name !== "__proto__" && !this.defined.has(name)
      ? "value"
      : undefined;
  }
}

/** Whether the file has a `var` of that name; a `const` cannot be assigned, a function's name is not worth it. */
function isVariable(source: ts.SourceFile, name: string): boolean {
  return source.statements.some(
    (statement) =>
      ts.isVariableStatement(statement) &&
      isVarDeclarationList(statement.declarationList) &&
      statement.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name),
  );
}

/** The function in TypeScript's `(this && this.__helper) || function …`, or the expression itself. */
function helperFunction(initializer: ts.Expression): ts.Node {
  return ts.isBinaryExpression(initializer) && initializer.operatorToken.kind === ts.SyntaxKind.BarBarToken
    ? stripParens(initializer.right)
    : initializer;
}

/**
 * Babel's `_interopRequireDefault` and TypeScript's `__importDefault`. A module sets its `__esModule` before anything
 * else, if at all, so the call gives the same at any later time.
 */
function wrapsAsDefault(node: ts.Node): boolean {
  if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node)) return false;
  const [parameter, more] = node.parameters;
  if (!parameter || more || !ts.isIdentifier(parameter.name)) return false;
  const name = parameter.name.text;
  const body = node.body!.getText().replace(/[\s()"';{}]/g, "");
  return body === `return${name}&&${name}.__esModule?${name}:default:${name}`;
}

/** A class whose definition evaluates nothing of its own. */
function isPlainClass({ heritageClauses, members }: ts.ClassLikeDeclaration): boolean {
  return (
    !heritageClauses &&
    members.every(
      (member) =>
        !ts.isClassStaticBlockDeclaration(member) &&
        !(member.name && ts.isComputedPropertyName(member.name)) &&
        !(ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword)),
    )
  );
}

/** Reads the code `source` starts with; `isLinked` tells the specifiers the graph has a module for. */
export function leadingCode(
  source: ts.SourceFile,
  isLinked: (specifier: string, call: ts.CallExpression) => boolean,
): LeadingCode {
  const reader = new LeadingCodeReader(source, wrapperNames(source), isLinked);
  const isWholeFile = source.statements.every((statement) => reader.readStatement(statement));
  return { specifiers: reader.specifiers, isWholeFile };
}
