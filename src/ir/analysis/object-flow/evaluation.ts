// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The value of each expression, which `program-flow.ts` gets to know.
import { identifierValueSymbol, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import {
  add,
  arithmetic,
  BOOLEAN,
  join,
  type Known,
  logical,
  NONE,
  NUMBER,
  numeric,
  only,
  open,
  STRING,
  UNDEFINED,
} from "./known.js";
import { Cell } from "./cell.js";
import { type Access, keysOfType, spelledKey, textOfConstant } from "./keys.js";
import { useOperands } from "./operand-uses.js";
import { type AbstractObject, ANY, type Arguments, type Key } from "./objects.js";
import type { BuiltIns } from "./built-ins.js";
import { exactNumber } from "./int32-values.js";
import { Definitions } from "./definitions.js";
import { Statements } from "./statements.js";
import { Stores } from "./stores.js";
import { isTruth, shortCircuitOperator } from "./operators.js";
import type { Names } from "./names.js";
import type { Activation } from "./functions.js";
import { ProgramFlow } from "./program-flow.js";
import { type FunctionNode, isBinding, isFunction } from "./source-index.js";

/** The code being walked. */
export interface Place {
  /** The function whose `return` and `yield` these are; none at the top of the file. */
  readonly fn?: Activation;
  /** What `this` and `arguments` belong to, which an arrow function takes from around it. */
  readonly own?: Activation;
  readonly inClass?: ts.ClassLikeDeclaration;
  /** The object whose prototype `super` means. */
  readonly home?: AbstractObject;
}

/** A property access: the object, the keys it can spell, and what it gives. */
interface Reached {
  readonly self: Known;
  readonly keys: readonly Key[];
  readonly isSuper: boolean;
  readonly value: Known;
}

export class Evaluation {
  readonly flow: ProgramFlow;
  readonly names: Names;
  readonly definitions: Definitions;
  readonly statements: Statements;
  readonly stores: Stores;
  readonly #values = new Map<ts.Node, Cell>();
  /** The keys a `for … in` steps through, one at a time. */
  readonly constants = new Map<ts.Symbol, string>();
  place: Place = {};

  constructor(
    private readonly source: ts.SourceFile,
    private readonly checker: ts.TypeChecker,
    /** Narrows what flows to `node` to what the compiler proves. */
    private readonly refine: (node: ts.Node, value: Known) => Known,
    names: (flow: ProgramFlow) => Names,
    isWholeProgram: boolean,
  ) {
    const keysAt: BuiltIns["keysAt"] = (at, index, value) =>
      this.#keys((at as Partial<ts.CallExpression>).arguments?.[index], value);
    this.flow = new ProgramFlow(source, keysAt, (node) => this.valueOf(node), isWholeProgram);
    this.names = names(this.flow);
    this.definitions = new Definitions(this, checker);
    this.statements = new Statements(this, checker);
    this.stores = new Stores(this, source);
  }

  /** What the walked code gave `node`: nothing where no value reaches it. */
  valueOf(node: ts.Expression): Known {
    return this.#values.get(skipOuterExpressions(node)) ?? NONE;
  }

  /** One round over all code that is reached so far. */
  round(functions: readonly FunctionNode[]): void {
    this.place = {};
    ts.forEachChild(this.source, this.statements.statement);
    for (const fn of functions) this.definitions.body(fn);
  }

  within<T>(place: Place, walk: () => T): T {
    const outer = this.place;
    this.place = place;
    const result = walk();
    this.place = outer;
    return result;
  }

  readonly symbolOf = (node: ts.Identifier): ts.Symbol | undefined => {
    const symbol = this.#resolved(node);
    return symbol && this.isOwn(symbol) ? symbol : (this.names.atTop(node.text) ?? symbol);
  };

  readonly #resolved = (node: ts.Identifier): ts.Symbol | undefined =>
    node.parent && ts.isVariableDeclaration(node.parent)
      ? this.checker.getSymbolAtLocation(node)
      : (identifierValueSymbol(this.checker, node) ?? this.checker.getSymbolAtLocation(node));

  /** The keys an expression can spell: none while no value reaches it. */
  keysOf(node: ts.Expression): readonly Key[] {
    const value = this.expression(node);
    this.flow.uses.convert(value);
    return this.#keys(node, value);
  }

  #keys(spelled: ts.Expression | undefined, { types, open: unknown }: Known): readonly Key[] {
    const node = spelled && skipOuterExpressions(spelled);
    if (node && (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))) return [node.text];
    const symbol = node && ts.isIdentifier(node) ? this.symbolOf(node) : undefined;
    const constant = symbol && this.constants.get(symbol);
    if (constant !== undefined) return [constant];
    const text = symbol && textOfConstant(symbol);
    if (text !== undefined) return [text];
    return unknown ? [ANY] : [...new Set([...types].flatMap(keysOfType))];
  }

  nameKeys(name: ts.PropertyName): readonly Key[] {
    if (ts.isComputedPropertyName(name)) return this.keysOf(name.expression);
    return [ts.isBigIntLiteral(name) ? ANY : name.text];
  }

  expression(outer: ts.Expression): Known {
    const node = skipOuterExpressions(outer);
    this.flow.node = node;
    return this.#record(node, this.#evaluate(node));
  }

  #record(node: ts.Expression, given: Known): Known {
    const value = this.refine(node, given);
    if (!this.#values.has(node)) this.#values.set(node, this.flow.cell());
    this.#values.get(node)!.add(value);
    return value;
  }

  #evaluate(node: ts.Expression): Known {
    if (ts.isIdentifier(node)) return this.#identifier(node);
    if (isFunction(node)) return this.definitions.function(node);
    if (ts.isClassExpression(node)) return this.definitions.class(node);
    if (ts.isBinaryExpression(node)) return this.#binary(node);
    if (ts.isConditionalExpression(node)) {
      this.expression(node.condition);
      return join(this.expression(node.whenTrue), this.expression(node.whenFalse));
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return this.#unary(node);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return this.#access(node).value;
    if (ts.isCallExpression(node)) return this.#call(node);
    if (ts.isNewExpression(node)) {
      const [callee, args] = [this.expression(node.expression), this.#arguments(node.arguments)];
      return this.flow.once(node, () => this.flow.construct(callee, args, node));
    }
    if (ts.isObjectLiteralExpression(node)) return this.#objectLiteral(node);
    if (ts.isArrayLiteralExpression(node)) {
      const { listed, more } = this.#arguments(node.elements);
      return this.flow.builtIns.array(node, ...listed, more ?? NONE);
    }
    if (ts.isTemplateExpression(node)) {
      for (const { expression } of node.templateSpans) this.flow.uses.convert(this.expression(expression));
      return STRING;
    }
    if (ts.isTaggedTemplateExpression(node)) return this.#taggedTemplate(node);
    if (ts.isAwaitExpression(node)) return this.flow.settled(this.expression(node.expression), node);
    if (ts.isYieldExpression(node)) return this.#yield(node);
    if (ts.isTypeOfExpression(node)) {
      this.expression(node.expression);
      return STRING;
    }
    if (ts.isVoidExpression(node)) {
      this.expression(node.expression);
      return UNDEFINED;
    }
    if (ts.isDeleteExpression(node)) return this.#delete(node);
    if (ts.isNumericLiteral(node)) return exactNumber(node, NUMBER);
    if (ts.isBigIntLiteral(node)) return only("bigint");
    if (ts.isStringLiteralLike(node)) return STRING;
    if (ts.isRegularExpressionLiteral(node))
      return this.flow.construct(this.flow.builtIns.global("RegExp")!, { listed: [] }, node);
    switch (node.kind) {
      case ts.SyntaxKind.ThisKeyword:
        return this.self(node);
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
        return BOOLEAN;
      case ts.SyntaxKind.NullKeyword:
        return only("null");
      default:
        ts.forEachChild(node, this.statements.statement);
        return open("other expression", node);
    }
  }

  #taggedTemplate(node: ts.TaggedTemplateExpression): Known {
    const parts = this.flow.builtIns.array(node.template, STRING, UNDEFINED);
    this.flow.store(parts, "raw", parts);
    const spans = ts.isTemplateExpression(node.template) ? node.template.templateSpans : [];
    const listed = [parts, ...spans.map(({ expression }) => this.expression(expression))];
    return this.#invoke(node.tag, { listed }, node);
  }

  #yield(node: ts.YieldExpression): Known {
    const value = node.expression ? this.expression(node.expression) : UNDEFINED;
    const sent = join(this.place.fn?.sent ?? NONE, UNDEFINED);
    this.place.fn?.yielded.add(node.asteriskToken ? this.flow.iterate(value, node, { delegate: { sent } }) : value);
    return node.asteriskToken ? open("result of the generator behind yield*", node) : sent;
  }

  self(node: ts.Node): Known {
    if (this.place.own) return this.place.own.self;
    return ts.isExternalModule(this.source) ? UNDEFINED : open("the global object", node);
  }

  #identifier(node: ts.Identifier): Known {
    const symbol = this.symbolOf(node);
    if (symbol && this.isOwn(symbol)) {
      const value = exactNumber(node, this.names.read(symbol, node));
      // A default value of a parameter means the object, also where the body declares the name.
      return node.text === "arguments" && this.place.own ? join(value, only(this.place.own.all)) : value;
    }
    if (node.text === "undefined") return UNDEFINED;
    if (node.text === "arguments" && this.place.own && !this.names.isGlobalWritten(node.text))
      return only(this.place.own.all);
    const builtIn = this.flow.builtIns.global(node.text);
    const isWritten =
      this.names.isDynamic ||
      this.names.isGlobalWritten(node.text) ||
      symbol?.valueDeclaration?.getSourceFile() === this.source;
    if (isWritten) return join(builtIn ?? NONE, open("global name that the file writes", node));
    return builtIn ?? open("global or imported name", node);
  }

  /** The file declares the name; `this.name = v` counts for the checker, but declares a property. */
  isOwn({ declarations }: ts.Symbol): boolean {
    return declarations?.some((each) => each.getSourceFile() === this.source && isNameDeclaration(each)) ?? false;
  }

  #binary(node: ts.BinaryExpression): Known {
    const { left, right, operatorToken } = node;
    const { kind } = operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken) {
      const value = this.expression(right);
      this.stores.assign(left, value);
      return value;
    }
    if (ts.isPrivateIdentifier(left)) {
      this.expression(right);
      return BOOLEAN;
    }
    const [a, b] = [this.expression(left), this.expression(right)];
    useOperands(this.flow.uses, kind, a, b);
    if (kind === ts.SyntaxKind.CommaToken) return b;
    if (kind === ts.SyntaxKind.InstanceOfKeyword) this.read(b, ["prototype"], node);
    if (isTruth(node)) return BOOLEAN;
    const shortCircuit = shortCircuitOperator(node);
    const isPlus = kind === ts.SyntaxKind.PlusToken || kind === ts.SyntaxKind.PlusEqualsToken;
    const value = shortCircuit
      ? logical(shortCircuit, a, b)
      : isPlus
        ? exactNumber(node, add(a, b))
        : exactNumber(node, arithmetic(a, b));
    if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment)
      this.stores.assign(left, shortCircuit ? b : value);
    return value;
  }

  #unary(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Known {
    const value = this.expression(node.operand);
    if (node.operator === ts.SyntaxKind.ExclamationToken) return BOOLEAN;
    this.flow.uses.convert(value);
    if (node.operator === ts.SyntaxKind.PlusToken) return NUMBER;
    const result = exactNumber(node, numeric(value));
    const isStore = node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken;
    if (isStore) this.stores.assign(node.operand, result);
    return result;
  }

  #access(node: Access): Reached {
    const isSuper = node.expression.kind === ts.SyntaxKind.SuperKeyword;
    const self = isSuper ? this.self(node) : this.expression(node.expression);
    const keys = this.accessKeys(node, self);
    const value = isSuper
      ? this.read(this.place.home?.prototypes ?? NONE, keys, node, self)
      : this.read(self, keys, node);
    return { self, keys, isSuper, value: ts.isOptionalChain(node) ? join(value, UNDEFINED) : value };
  }

  /** The keys that `node` can spell of `self`. */
  accessKeys(node: Access, self: Known): readonly Key[] {
    const key = spelledKey(node);
    if (key === undefined) this.flow.uses.add(self, "computed key", node.getText());
    if (key === "__proto__") this.flow.uses.add(self, "changed prototype");
    return ts.isElementAccessExpression(node) ? this.keysOf(node.argumentExpression) : [node.name.text];
  }

  read(of: Known, keys: readonly Key[], at: ts.Node, self?: Known): Known {
    return join(...keys.map((key) => this.flow.read(of, key, at, self)));
  }

  #call(node: ts.CallExpression): Known {
    const args = this.#arguments(node.arguments);
    if (node.expression.kind === ts.SyntaxKind.SuperKeyword) {
      const { inClass, own } = this.place;
      if (!inClass || !own) return NONE;
      own.self.add(this.flow.functions.constructParent(inClass, own.self, args, node));
      return own.self;
    }
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword) return open("imported module", node);
    const result = this.#invoke(node.expression, args, node);
    return ts.isOptionalChain(node) ? join(result, UNDEFINED) : result;
  }

  #invoke(callee: ts.Expression, args: Arguments, at: ts.Node): Known {
    const node = skipOuterExpressions(callee);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) {
      const value = this.expression(node);
      return this.flow.once(at, () => this.flow.call(value, UNDEFINED, args, at));
    }
    const { self, keys, isSuper, value } = this.#access(node);
    this.#record(node, value);
    return this.flow.once(at, () =>
      isSuper
        ? this.flow.call(value, self, args, at)
        : join(...keys.map((key) => this.flow.callMethod(self, key, args, at))),
    );
  }

  #arguments(nodes: readonly ts.Expression[] = []): Arguments {
    const listed: Known[] = [];
    let more: Known | undefined;
    for (const node of nodes) {
      if (ts.isOmittedExpression(node)) listed.push(UNDEFINED);
      else if (ts.isSpreadElement(node))
        more = join(more ?? NONE, this.flow.iterate(this.expression(node.expression), node));
      else if (more) more = join(more, this.expression(node));
      else listed.push(this.expression(node));
    }
    return { listed, more };
  }

  newObject(at: ts.Node): AbstractObject {
    return this.flow.builtIns.object(at, "literal");
  }

  #objectLiteral(node: ts.ObjectLiteralExpression): Known {
    const home = this.newObject(node);
    const made = only(home);
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) this.flow.builtIns.copy(this.expression(property.expression), made, node);
      else if (isFunction(property)) {
        const keys = this.nameKeys(property.name as ts.PropertyName);
        this.within({ ...this.place, home }, () => this.definitions.member(made, keys, property));
      } else if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
        const keys = this.nameKeys(property.name);
        const value = ts.isPropertyAssignment(property)
          ? this.expression(property.initializer)
          : this.names.read(this.checker.getShorthandAssignmentValueSymbol(property), property.name);
        this.definitions.define(made, keys, value, true);
      }
    }
    return made;
  }

  #delete({ expression }: ts.DeleteExpression): Known {
    const node = skipOuterExpressions(expression);
    if (ts.isPropertyAccessExpression(node)) {
      const object = this.expression(node.expression);
      this.flow.uses.add(object, "deleted property", node.name.text);
      this.flow.remove(object, node.name.text);
    } else if (ts.isElementAccessExpression(node)) {
      const object = this.expression(node.expression);
      this.flow.uses.add(object, "deleted property");
      for (const key of this.keysOf(node.argumentExpression)) this.flow.remove(object, key);
    } else this.expression(node);
    return BOOLEAN;
  }
}

const isNameDeclaration = (node: ts.Declaration): boolean =>
  isBinding(node) ||
  ts.isFunctionLike(node) ||
  ts.isClassLike(node) ||
  ts.isImportSpecifier(node) ||
  ts.isImportClause(node) ||
  ts.isNamespaceImport(node);
