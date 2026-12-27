// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10009) Whether a member that nothing resolves may be a field of a fixed-width type: a store to it that is not
 * converted would keep a number that the field cannot hold.
 */
import { aliasedSymbolAt } from "../shared/aliased-symbol.js";
import { someReturnedValue } from "../shared/function-returns.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";
import type { OpenMembers } from "./own-checker.js";

type Named = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
type IsFixedWidth = (field: ts.PropertyDeclaration) => boolean;

/**
 * The flow has to leave open what the receiver is, and what declares the receiver has to lead to a class with such a
 * field, or nowhere. `any` leads to none: the source asks for no conversion.
 */
export function fixedWidthReceivers(
  checker: ts.TypeChecker & Partial<OpenMembers>,
  isFixedWidth: IsFixedWidth,
): (place: ts.AccessExpression, key: string) => boolean {
  const traces = new Map<string, ReceiverTrace>();
  const traceOf = (key: string): ReceiverTrace => {
    const trace = traces.get(key) ?? new ReceiverTrace(checker, key, isFixedWidth);
    traces.set(key, trace);
    return trace;
  };
  return (place, key) => checker.leavesMemberOpen?.(place, key) === true && traceOf(key).mayHoldField(place.expression);
}

/** Follows values back to where the source says what they are. */
class ReceiverTrace {
  /** The nodes that lead to no such field. A walk that finds one leaves its nodes here: the store it is for ends the compile. */
  private readonly passed = new Set<ts.Node>();

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly key: string,
    private readonly isFixedWidth: IsFixedWidth,
  ) {}

  readonly mayHoldField = (node: ts.Node): boolean => {
    // A value that leads back to itself says nothing new.
    if (this.passed.has(node)) return false;
    this.passed.add(node);
    const parts = this.partsOf(node);
    return parts === undefined || parts.some(this.mayHoldField);
  };

  /** What says which values `node` has; undefined where nothing does, or where it is the field. */
  private partsOf(node: ts.Node): readonly ts.Node[] | undefined {
    if (ts.isPropertyDeclaration(node) && node.name.getText() === this.key && this.isFixedWidth(node)) return undefined;
    if (ts.isClassLike(node))
      return [...(node.heritageClauses ?? []), ...node.members.filter((member) => ts.isPropertyDeclaration(member))];
    if (ts.isFunctionLike(node)) return this.resultOf(node);
    if (isNamed(node)) return this.sourceOf(node);
    if (ts.isIdentifier(node)) return this.declarationsOf(node);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return thisOf(node);
    // What is written says what the author takes the value for, whatever it starts with.
    const { type } = node as Partial<ts.AsExpression>;
    if (type) return [type];
    const parts: ts.Node[] = [];
    ts.forEachChild(node, (part) => void parts.push(part));
    return parts;
  }

  private declarationsOf(name: ts.Identifier): readonly ts.Node[] {
    const declarations = aliasedSymbolAt(this.checker, name)?.declarations ?? [];
    return declarations.filter((declaration) => !declaration.getSourceFile().isDeclarationFile);
  }

  private resultOf(fn: ts.SignatureDeclaration): readonly ts.Node[] {
    const { type, body, asteriskToken } = fn as ts.FunctionLikeDeclaration;
    if (type) return [type];
    if (!body) return [];
    // What a generator gives stands anywhere in it.
    if (asteriskToken || !ts.isBlock(body)) return [body];
    const values: ts.Expression[] = [];
    someReturnedValue(body, (value) => {
      values.push(value);
      return false;
    });
    return values;
  }

  private sourceOf(node: Named): readonly ts.Node[] | undefined {
    const { initializer } = node;
    if (ts.isBindingElement(node)) return [node.parent.parent, ...(initializer ? [initializer] : [])];
    if (node.type ?? initializer) return [(node.type ?? initializer)!];
    // A parameter without a type is `any` in JavaScript.
    if (ts.isParameter(node)) {
      const fn = node.parent;
      return isInJavaScriptFile(fn) ? [] : this.givenTo(fn);
    }
    const loop = node.parent.parent;
    return ts.isForOfStatement(loop) ? [loop.expression] : [];
  }

  /** What a method of a built-in object, as `list.forEach`, passes to its callback; undefined for any other function. */
  private givenTo(callback: ts.Node): readonly ts.Node[] | undefined {
    const call = callback.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
    if (this.declarationsOf(call.expression.name as ts.Identifier).length > 0) return undefined;
    return [call.expression.expression, ...call.arguments.filter((argument) => argument !== callback)];
  }
}

const isNamed = (node: ts.Node): node is Named =>
  ts.isBindingElement(node) || ts.isVariableDeclaration(node) || ts.isParameter(node);

/** A `this` that is not of a class: the parameter of that name, or the object that has the method. */
function thisOf(node: ts.Node): readonly ts.Node[] {
  const fn = ts.findAncestor(node, (at) => ts.isFunctionLike(at) && !ts.isArrowFunction(at));
  const [first] = (fn as ts.SignatureDeclaration | undefined)?.parameters ?? [];
  if (first && ts.isIdentifier(first.name) && first.name.text === "this") return [first];
  return fn && ts.isObjectLiteralExpression(fn.parent) ? [fn.parent] : [];
}
