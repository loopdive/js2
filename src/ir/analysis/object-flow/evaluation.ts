// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The value of each expression, which `program-flow.ts` gets to know.
import type ts from "typescript";
import { importedSymbol, outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { type ImportCall, importPhase, isImportExpression } from "../../../shared/import-calls.js";
import { isOperandUse } from "../../../shared/intrinsic-prototype-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isImportBinding } from "../../modules/module-export-resolution.js";
import { literalFieldName } from "../../objects/literal-field-name.js";
import { isGlobalObject } from "./built-ins.js";
import {
  add,
  arithmetic,
  fraction,
  BOOLEAN,
  From,
  isNothing,
  isText,
  join,
  type Known,
  leadingOf,
  logical,
  NONE,
  INT32,
  map,
  isNumber,
  keep,
  numeric,
  only,
  onlyHolds,
  objectsOf,
  open,
  ownObjects,
  STRING,
  textOf,
  type Type,
  UNDEFINED,
  Reason,
} from "./known.js";
import {
  type AbstractObject,
  ANY,
  argument,
  type Arguments,
  Cell,
  type Key,
  NUMBERED,
  ordinaryKey,
  SYMBOL,
} from "./objects.js";
import { spelledBuiltIn } from "./only-built-in.js";
import { decided } from "./conditions.js";
import { Definitions } from "./definitions.js";
import { Statements } from "./statements.js";
import { SingleRuns } from "./single-runs.js";
import { Stores } from "./stores.js";
import { keysOfType, spelledKeys, textsOfKey } from "./keys.js";
import { nameInList } from "./listed-names.js";
import { isBitOperation, isNegativeInt32, isOnlyInt32, leavesWhole, limitOfStep, literal, toInt32 } from "./numbers.js";
import { convertsOperands, isTruth, shortCircuitOperator } from "./operators.js";
import { type Audit, isGlobalObjectName } from "./audit.js";
import type { CallLimit } from "./call-limit.js";
import { symbolNamed } from "./name-symbols.js";
import type { Names } from "./names.js";
import { placedArgument } from "./passed-names.js";
import { Walk } from "./facts.js";
import { type ProgramModules } from "./program-modules.js";
import type { Activation } from "./functions.js";
import { ProgramFlow } from "./program-flow.js";
import { type Access, isAccess, isBinding, isFunction } from "./source-index.js";
import { TestedValues } from "./tested-values.js";
import { leadingsOf, MOST_TEXTS } from "./texts.js";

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
  /** (#10885) The texts that each key of the source has been, in all contexts. */
  readonly #textsAt = new Map<ts.Expression, Set<string>>();
  readonly flow: ProgramFlow;
  readonly names: Names;
  readonly definitions: Definitions;
  readonly statements: Statements;
  readonly stores: Stores;
  /** By expression, over all contexts, and by its copy in each. */
  readonly #values = new Map<object, Cell>();
  readonly #walks = new Map<ts.Statement, Walk>();
  /** What the checker answers for a name does not change from round to round. */
  readonly #symbols = new Map<ts.Identifier, ts.Symbol | undefined>();
  readonly tested: TestedValues;
  place: Place = {};

  constructor(
    /** The file that the host gets the exports of. */
    readonly entry: ts.SourceFile,
    private readonly modules: ProgramModules,
    private readonly checker: ts.TypeChecker,
    /** Narrows what flows to `node` to what the compiler proves. */
    private readonly refine: (node: ts.Node, value: Known) => Known,
    names: (flow: ProgramFlow) => Names,
    private readonly isScript: boolean,
    /** A key counts as known only where the source spells it. */
    readonly guardsKeys: boolean,
    limit: CallLimit,
    audit?: Audit,
  ) {
    const keysAt = (at: ts.Node | undefined, index: number, value: Known) =>
      this.#keys(at && placedArgument(at, index), value);
    const singleRuns = new SingleRuns(this);
    this.flow = new ProgramFlow(
      entry,
      modules,
      this.valueOf,
      keysAt,
      refine,
      (code) => singleRuns.has(code),
      isScript,
      guardsKeys && !audit,
      limit,
      audit,
    );
    this.names = names(this.flow);
    this.tested = new TestedValues(
      this.names.prior,
      (name) => this.names.onlyDeclarationOf(this.symbolOf(name), name),
      this.valueOf,
    );
    this.definitions = new Definitions(this, checker);
    this.statements = new Statements(this, checker);
    this.stores = new Stores(this, entry);
  }

  /** What the walked code gave `node`: nothing where no value reaches it. */
  readonly valueOf = (node: ts.Expression): Known => this.#valueAt(skipOuterExpressions(node));

  /** The same in the current context alone, where the code belongs to it. */
  readonly valueHere = (outer: ts.Expression): Known => {
    const node = skipOuterExpressions(outer);
    return this.#values.get(this.flow.contexts.copy(node, node)) ?? NONE;
  };

  #valueAt(key: object): Cell {
    if (!this.#values.has(key)) this.#values.set(key, this.flow.cell());
    return this.#values.get(key)!;
  }

  /** One round over the code that is reached so far: over all of it, or where something it has read has changed. */
  round(functions: readonly ts.Node[], isFull: boolean): void {
    const { contexts, functions: reached, growth, limit } = this.flow;
    const walkIfDue = (walk: Walk, run: () => void): void => {
      // An exhausted round contributes no facts. Finish the current walk, but start no further ones.
      if (limit.left > 0 && (isFull || walk.isDue)) growth.during(walk, run);
    };
    this.place = {};
    for (const { statements } of this.modules.sources)
      for (const statement of statements) {
        if (!this.#walks.has(statement)) this.#walks.set(statement, new Walk());
        walkIfDue(this.#walks.get(statement)!, () => {
          this.flow.at = statement;
          this.statements.atTop(statement);
        });
      }
    for (const fn of functions)
      if (isFunction(fn))
        contexts.each(fn, () =>
          reached.whenReached(fn, (walk) =>
            walkIfDue(walk, () => {
              this.flow.at = fn;
              this.definitions.body(fn);
            }),
          ),
        );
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

  #resolved(node: ts.Identifier): ts.Symbol | undefined {
    const isDeclared = node.parent && api.isVariableDeclaration(node.parent) && node.parent.name === node;
    if (!this.#symbols.has(node))
      this.#symbols.set(
        node,
        (isDeclared ? undefined : symbolNamed(this.checker, node)) ?? this.checker.getSymbolAtLocation(node),
      );
    const symbol = this.#symbols.get(node);
    return isDeclared ? symbol : this.imported(symbol);
  }

  /** (#9165) What an imported name means in the module that declares it. Other names mean themselves. */
  imported(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
    const binding = symbol?.declarations?.find(isImportBinding);
    const declaration = binding && this.modules.bindingOf(binding);
    if (!declaration) return symbol;
    if (api.isExportAssignment(declaration)) return this.#defaultName(declaration) ?? symbol;
    const name = isNameDeclaration(declaration) ? api.getNameOfDeclaration(declaration) : undefined;
    return name ? this.checker.getSymbolAtLocation(name) : symbol;
  }

  /** The name whose value `export default` always gives. Another may have a new one by the time of the import. */
  #defaultName({ expression }: ts.ExportAssignment): ts.Symbol | undefined {
    const symbol = api.isIdentifier(expression) ? this.symbolOf(expression) : undefined;
    return symbol && this.names.isFixed(symbol) ? symbol : undefined;
  }

  /** Code gets the value of `export default` that no import names. */
  exportDefault(node: ts.ExportAssignment): void {
    const value = this.expression(node.expression);
    const isNamed = node.getSourceFile() !== this.entry && !this.modules.isHandedOut(node);
    if (!isNamed || !this.#defaultName(node)) this.flow.outside.handOut(value);
  }

  /** The keys an expression can spell: none while no value reaches it. */
  keysOf(node: ts.Expression): readonly Key[] {
    const value = this.expression(node);
    this.flow.conversions.addOperands(value);
    return this.#keys(node, value);
  }

  /** The same once the analysis has ended. */
  keysHere = (node: ts.Expression): readonly Key[] => this.#keys(node, this.valueHere(node));

  #keys(spelled: ts.Expression | undefined, value: Known): readonly Key[] {
    return this.#anyKeys(spelled, value).map(ordinaryKey);
  }

  #anyKeys(spelled: ts.Expression | undefined, { types, open: unknown }: Known): readonly Key[] {
    const node = spelled && skipOuterExpressions(spelled);
    if (node && api.isNumericLiteral(node)) return [node.text];
    const symbol = node && api.isIdentifier(node) ? this.symbolOf(node) : undefined;
    const constant = symbol && this.flow.contexts.keyOf(symbol, node!);
    if (constant !== undefined) return [constant];
    // (#10719) The guard of a build with `guardKeys` tells what the source spells from what it passes on.
    const textsAt = this.guardsKeys ? spelledKeys : textsOfKey;
    const spelledTexts = node ? textsAt(node, (name) => importedSymbol(this.checker, this.symbolOf(name))) : [];
    if (spelledTexts.length > 0) return spelledTexts;
    // (#9943) `modules[names(modules)[0]]`, as esbuild calls a CommonJS module.
    const names = !unknown && node ? nameInList(node, this) : undefined;
    const texts: readonly Key[] = names ? [...names] : node && this.#endsInDigit(node) ? [NUMBERED] : [ANY];
    const { leadingKeys } = this.flow;
    // What the analysis knows nothing of, and the text of an object, can be any that the program has.
    const ofUnknown = (): readonly Key[] => [ANY, ...leadingKeys.apart()];
    const ofType = (type: Type): readonly Key[] => {
      if (typeof type !== "string") return ofUnknown();
      // Whoever goes through the names of the object gets the text, which nothing tells from others there.
      if (leadingsOf(type).some(({ share }) => share === "around")) leadingKeys.lose(only(type));
      const text = textOf(type);
      if (text !== undefined) this.flow.builtIns.madeKeys.add(text);
      if (text !== undefined) return node && this.#isOneOfMany(node, text) ? ofUnknown() : [text];
      const { key, share } = leadingOf(type) ?? {};
      if (key && share === "all" && !names) return [...texts, ...leadingKeys.apart([key])];
      return isText(type) ? texts : keysOfType(type);
    };
    return unknown ? ofUnknown() : [...new Set([...types].flatMap(ofType))];
  }

  /** Whether `text` is one of more than an access tells apart, over all calls that are followed on their own. */
  #isOneOfMany(key: ts.Expression, text: string): boolean {
    const texts = this.#textsAt.get(key) ?? new Set();
    this.#textsAt.set(key, texts.add(text));
    return texts.size > MOST_TEXTS;
  }

  /** (#10154) `x + i`, where `i` is an int32: a number, or a text to which the digits of `i` are added. */
  #endsInDigit(node: ts.Expression): boolean {
    if (!api.isBinaryExpression(node) || node.operatorToken.kind !== api.SyntaxKind.PlusToken) return false;
    return isOnlyInt32(this.valueHere(node.right));
  }

  nameKeys(name: ts.PropertyName): readonly Key[] {
    if (api.isBigIntLiteral(name)) return [ANY];
    if (api.isPrivateIdentifier(name)) return [name.text];
    const keys: readonly Key[] = api.isComputedPropertyName(name)
      ? this.keysOf(name.expression)
      : [ordinaryKey(name.text)];
    // Only `{ __proto__: x }` and a pattern mean the prototype.
    const isOwn =
      api.isComputedPropertyName(name) || !(api.isPropertyAssignment(name.parent) || isBinding(name.parent));
    return isOwn ? keys.map((key) => this.flow.ownKey(key)) : keys;
  }

  expression(outer: ts.Expression): Known {
    const node = skipOuterExpressions(outer);
    const around = this.flow.at;
    this.flow.at = node;
    this.flow.work?.evaluates(node);
    const value = this.#record(node, this.#evaluate(node));
    this.flow.at = around;
    return value;
  }

  #record(node: ts.Expression, given: Known): Known {
    const value = this.refine(node, given);
    for (const key of this.flow.contexts.copies(node, node)) this.#valueAt(key).add(value);
    return value;
  }

  #evaluate(node: ts.Expression): Known {
    if (api.isIdentifier(node)) return this.#identifier(node);
    if (isFunction(node)) return this.definitions.function(node);
    if (api.isClassExpression(node)) return this.definitions.class(node);
    if (api.isBinaryExpression(node)) return this.#binary(node);
    if (api.isConditionalExpression(node)) {
      this.expression(node.condition);
      const holds = this.decided(node.condition);
      return join(
        holds === false ? NONE : this.expression(node.whenTrue),
        holds === true ? NONE : this.expression(node.whenFalse),
      );
    }
    if (api.isPrefixUnaryExpression(node) || api.isPostfixUnaryExpression(node)) return this.#unary(node);
    if (isAccess(node)) return this.#access(node).value;
    if (api.isCallExpression(node)) return this.#call(node);
    if (api.isNewExpression(node))
      return this.flow.construct(this.expression(node.expression), this.#arguments(node.arguments), node);
    if (api.isObjectLiteralExpression(node)) return this.#objectLiteral(node);
    if (api.isArrayLiteralExpression(node)) {
      const { listed, more } = this.#arguments(node.elements);
      return this.flow.builtIns.array(node, ...listed, more ?? NONE);
    }
    if (api.isTemplateExpression(node)) {
      const parts = node.templateSpans.map(({ expression }) => this.expression(expression));
      this.flow.conversions.addOperands(join(...parts));
      return this.flow.leadingKeys.ofTemplate(parts, node);
    }
    if (api.isTaggedTemplateExpression(node)) return this.#taggedTemplate(node);
    if (api.isAwaitExpression(node)) return this.flow.settled(this.expression(node.expression), node);
    if (api.isYieldExpression(node)) return this.#yield(node);
    if (api.isTypeOfExpression(node)) {
      this.expression(node.expression);
      return STRING;
    }
    if (api.isVoidExpression(node)) {
      this.expression(node.expression);
      return UNDEFINED;
    }
    if (api.isDeleteExpression(node)) return this.#delete(node);
    if (api.isNumericLiteral(node)) return literal(node);
    if (api.isBigIntLiteral(node)) return only("bigint");
    if (api.isStringLiteralLike(node)) return this.flow.leadingKeys.ofLiteral(node);
    if (api.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf("/");
      const listed = [node.text.slice(1, end), node.text.slice(end + 1)].map((text) =>
        this.flow.leadingKeys.ofText(text),
      );
      return this.flow.construct(this.flow.builtIns.global("RegExp")!, { listed }, node);
    }
    if (api.isMetaProperty(node)) {
      const isTarget = node.keywordToken === api.SyntaxKind.NewKeyword;
      return join(
        open("new.target or import.meta", node),
        isTarget ? this.flow.functions.targetOf(this.self(node)) : NONE,
      );
    }
    switch (node.kind) {
      case api.SyntaxKind.ThisKeyword:
        return this.self(node);
      case api.SyntaxKind.TrueKeyword:
      case api.SyntaxKind.FalseKeyword:
        return BOOLEAN;
      case api.SyntaxKind.NullKeyword:
        return only("null");
      default:
        api.forEachChild(node, this.statements.statement);
        return open("other expression", node);
    }
  }

  /** Nothing declares the name, as `process` in `typeof process`, or the value is never anything but undefined. */
  #isAbsent(node: ts.Expression): boolean {
    const value = this.valueOf(node);
    if (!isNothing(value)) return onlyHolds(value, (type) => type === "undefined");
    return api.isIdentifier(node) && this.names.isMissing(this.symbolOf(node), node.text);
  }

  /**
   * (#9999) What decides in a compiled program. Without an audit, a value can also be undefined where the analysis does
   * not say so, as all symbols are one key. So only what is nothing but undefined decides, and (#10051) an object or a
   * function of the language, as in `if (!Object.assign)`.
   */
  readonly #certain = (node: ts.Expression): Known =>
    this.#isAbsent(node)
      ? UNDEFINED
      : this.flow.audit || this.#isOfLanguage(node)
        ? this.valueOf(node)
        : open("value of a condition", node);

  /** Nothing can have replaced it, not even through an object that a key gave which the program does not spell. */
  #isOfLanguage(node: ts.Expression): boolean {
    const isDeclaredSomewhere = (name: string): boolean => this.names.isDeclaredSomewhere(name);
    const path = spelledBuiltIn(node, { expression: this.valueOf, isDeclaredSomewhere });
    return path !== undefined && !this.flow.builtIns.isFoundUnspelled(path);
  }

  /** Whether a condition that was walked always holds, or never does. */
  decided(condition: ts.Expression): boolean | undefined {
    return decided(condition, this.#certain, this.valueOf);
  }

  #taggedTemplate(node: ts.TaggedTemplateExpression): Known {
    const { template } = node;
    const spans = api.isTemplateExpression(template) ? template.templateSpans : [];
    const texts = api.isTemplateExpression(template)
      ? [template.head, ...spans.map(({ literal }) => literal)].map(({ text }) => this.flow.leadingKeys.ofText(text))
      : [this.expression(template)];
    const parts = this.flow.builtIns.array(template, ...texts, UNDEFINED);
    this.flow.define(parts, "raw", parts);
    const listed = [parts, ...spans.map(({ expression }) => this.expression(expression))];
    return this.#invoke(node.tag, { listed }, node);
  }

  #yield(node: ts.YieldExpression): Known {
    const value = node.expression ? this.expression(node.expression) : UNDEFINED;
    const sent = join(this.place.fn?.sent ?? NONE, UNDEFINED);
    if (!node.asteriskToken) {
      this.place.fn?.yielded.add(value);
      return sent;
    }
    // The value of the last step is the result, and no step tells whether it is the last.
    const given = this.flow.iterate(value, node, { delegate: { sent } });
    this.place.fn?.yielded.add(given);
    return join(given, UNDEFINED);
  }

  self(node: ts.Node): Known {
    const atTop = this.isScript ? this.flow.builtIns.globalObject : UNDEFINED;
    const self = this.place.own?.self ?? atTop;
    if (self.open || objectsOf(self).some(isGlobalObject)) this.#reachGlobals(node);
    return self;
  }

  /** `node` may be the global object, which has the `var`s and the functions of a script as properties. */
  #reachGlobals(node: ts.Node): void {
    const { parent } = outermostParenthesized(node as ts.Expression);
    const key = isAccess(parent) ? literalFieldName(parent) : undefined;
    if (key !== undefined && !isGlobalObjectName(key)) this.names.reachAsProperty(key, node);
    else if (!isOperandUse(parent) && !this.names.isNeverRead(parent)) this.names.reachAsProperty(undefined, node);
  }

  #identifier(node: ts.Identifier): Known {
    const symbol = this.symbolOf(node);
    if (symbol && this.isOwn(symbol)) {
      const value = this.tested.at(node, this.names.read(symbol, node), this.names.testsOn(symbol, node));
      // A default value of a parameter means the object, also where the body declares the name.
      return node.text === "arguments" && this.place.own ? join(value, only(this.place.own.all)) : value;
    }
    if (node.text === "undefined") return UNDEFINED;
    if (node.text === "arguments" && this.place.own && !this.names.isGlobalWritten(node.text))
      return only(this.place.own.all);
    this.flow.audit?.use(node.text, node);
    const builtIn = this.flow.builtIns.global(node.text);
    if (isGlobalObjectName(node.text)) this.#reachGlobals(node);
    const declaration = symbol?.valueDeclaration;
    // For the checker, `Object.extend = f` declares `Object` too where it has no library, and `{ g }` a property `g`.
    const isOther = declaration && (api.isIdentifier(declaration) || api.isShorthandPropertyAssignment(declaration));
    const isDeclared = declaration !== undefined && this.#isHere(declaration) && !isOther;
    const created = builtIn || isDeclared ? undefined : this.names.created(node);
    if (created) return created;
    const isWritten = isDeclared || this.names.isDynamic || this.names.isGlobalWritten(node.text);
    if (isWritten) return join(builtIn ?? NONE, open(Reason.writtenGlobal, node), this.names.inherited(node));
    return builtIn ?? this.names.undeclared(symbol, node);
  }

  /** The file declares the name; `this.name = v` counts for the checker, but declares a property. */
  isOwn({ declarations }: ts.Symbol): boolean {
    return declarations?.some((each) => this.#isHere(each) && isNameDeclaration(each)) ?? false;
  }

  #isHere(declaration: ts.Declaration): boolean {
    return this.modules.sources.has(declaration.getSourceFile());
  }

  #binary(node: ts.BinaryExpression): Known {
    const { left, right, operatorToken } = node;
    const { kind } = operatorToken;
    if (kind === api.SyntaxKind.EqualsToken) {
      const value = this.expression(right);
      this.stores.assign(left, value);
      return value;
    }
    if (api.isPrivateIdentifier(left)) {
      this.expression(right);
      return BOOLEAN;
    }
    const a = this.expression(left);
    const isAnd = kind === api.SyntaxKind.AmpersandAmpersandToken;
    const holds = isAnd || kind === api.SyntaxKind.BarBarToken ? this.decided(left) : undefined;
    if (holds !== undefined && holds !== isAnd) return a;
    const b = this.expression(right);
    if (holds !== undefined) return b;
    if (kind === api.SyntaxKind.CommaToken) return b;
    if (convertsOperands(node, a, b)) this.flow.conversions.addOperands(join(a, b));
    if (kind === api.SyntaxKind.InKeyword) this.flow.list(b, "`in`", node);
    if (kind === api.SyntaxKind.InstanceOfKeyword) {
      this.read(b, ["prototype"], node);
      // `Symbol.hasInstance`.
      this.flow.call(only(...ownObjects(this.flow.stored(b, SYMBOL, node))), b, { listed: [a] }, node);
    }
    if (isTruth(node)) return BOOLEAN;
    const shortCircuit = shortCircuitOperator(node);
    const isPlus = kind === api.SyntaxKind.PlusToken || kind === api.SyntaxKind.PlusEqualsToken;
    const value = shortCircuit
      ? logical(shortCircuit, a, b)
      : isPlus
        ? this.#sum(a, b, node)
        : isBitOperation(node)
          ? toInt32(arithmetic(a, b))
          : leavesWhole(node)
            ? fraction(arithmetic(a, b))
            : arithmetic(a, b);
    if (kind >= api.SyntaxKind.FirstAssignment && kind <= api.SyntaxKind.LastAssignment)
      this.stores.assign(left, shortCircuit ? b : value);
    return value;
  }

  #sum(a: Known, b: Known, node: ts.BinaryExpression): Known {
    const sum = add(a, b);
    return sum.types.has("string")
      ? join(
          keep(sum, (type) => type !== "string"),
          this.flow.leadingKeys.ofSum([a, b], node),
        )
      : sum;
  }

  #unary(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Known {
    const value = this.expression(node.operand);
    if (node.operator === api.SyntaxKind.ExclamationToken) return BOOLEAN;
    this.flow.conversions.addOperands(value);
    if (node.operator === api.SyntaxKind.PlusToken) return isOnlyInt32(value) ? value : keep(numeric(value), isNumber);
    if (node.operator === api.SyntaxKind.TildeToken) return toInt32(value);
    if (isNegativeInt32(node)) return INT32;
    const result = this.#stepped(node, value);
    const isStore = node.operator === api.SyntaxKind.PlusPlusToken || node.operator === api.SyntaxKind.MinusMinusToken;
    if (isStore) this.stores.assign(node.operand, result);
    return result;
  }

  /** A step of a counter leaves an int32 where nothing else in the loop changes it. */
  #stepped(step: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, value: Known): Known {
    const limit = limitOfStep(step);
    const symbol = limit && this.symbolOf(step.operand as ts.Identifier);
    if (!symbol || !isOnlyInt32(value) || !this.names.isWrittenOnlyBy(symbol, step)) return numeric(value);
    const below = this.expression(limit);
    return below.open ? numeric(value) : map(below, (type) => (type === "int32" ? type : "whole"));
  }

  #access(node: Access): Reached {
    const isSuper = node.expression.kind === api.SyntaxKind.SuperKeyword;
    const self = isSuper ? this.self(node) : this.expression(node.expression);
    const keys = this.#accessKeys(node);
    const value = isSuper
      ? this.read(this.place.home?.prototypes ?? NONE, keys, node, self)
      : this.read(self, keys, node);
    return { self, keys, isSuper, value: api.isOptionalChain(node) ? join(value, UNDEFINED) : value };
  }

  readonly #accessKeys = (node: Access): readonly Key[] =>
    api.isPropertyAccessExpression(node) ? [node.name.text] : this.keysOf(node.argumentExpression);

  read(of: Known, keys: readonly Key[], at: ts.Node, self?: Known): Known {
    // All symbols are one key, so that another can be there than the one that is read.
    const absent = keys.includes(SYMBOL) ? UNDEFINED : NONE;
    return join(absent, ...keys.map((key) => this.flow.accessed(of, key, at, self)));
  }

  #call(node: ts.CallExpression): Known {
    const args = this.#arguments(node.arguments);
    if (node.expression.kind === api.SyntaxKind.SuperKeyword) {
      const { inClass, own } = this.place;
      if (!inClass || !own) return NONE;
      own.self.add(this.flow.functions.constructParent(inClass, own.self, args, node));
      return own.self;
    }
    if (isImportExpression(node)) return this.#import(node, args);
    const result = this.#invoke(node.expression, args, node);
    return api.isOptionalChain(node) ? join(result, UNDEFINED) : result;
  }

  #import(node: ImportCall, args: Arguments): Known {
    this.flow.conversions.add(argument(args, 0));
    // The options, whose properties it reads.
    this.flow.outside.handOut(argument(args, 1));
    const { audit, builtIns } = this.flow;
    if (this.modules.loadsNothing(node)) return builtIns.promise(node, NONE);
    if (!audit) return open("imported module", node);
    if (importPhase(node) === "evaluate") return open("imported module", node, From.host);
    audit.importing(node);
    return builtIns.promise(node, open("imported module", node, From.host));
  }

  #invoke(callee: ts.Expression, args: Arguments, at: ts.Node): Known {
    const node = skipOuterExpressions(callee);
    if (!api.isPropertyAccessExpression(node) && !api.isElementAccessExpression(node))
      return this.flow.call(this.expression(node), UNDEFINED, args, at);
    const { self, keys, isSuper, value } = this.#access(node);
    this.#record(node, value);
    if (isSuper) return this.flow.call(value, self, args, at);
    return join(...keys.map((key) => this.flow.callMethod(self, key, args, at)));
  }

  #arguments(nodes: readonly ts.Expression[] = []): Arguments {
    const listed: Known[] = [];
    let more: Known | undefined;
    for (const node of nodes) {
      if (api.isOmittedExpression(node)) listed.push(UNDEFINED);
      else if (api.isSpreadElement(node))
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
      if (api.isSpreadAssignment(property)) this.flow.builtIns.copy(this.expression(property.expression), made, node);
      else if (isFunction(property)) {
        const keys = this.nameKeys(property.name as ts.PropertyName);
        this.within({ ...this.place, home }, () => this.definitions.member(made, keys, property));
      } else if (api.isPropertyAssignment(property) || api.isShorthandPropertyAssignment(property)) {
        const keys = this.nameKeys(property.name);
        const value = api.isPropertyAssignment(property)
          ? this.expression(property.initializer)
          : this.#identifier(property.name);
        this.definitions.define(made, keys, value, true);
      }
    }
    return made;
  }

  #delete({ expression }: ts.DeleteExpression): Known {
    const node = skipOuterExpressions(expression);
    if (api.isPropertyAccessExpression(node)) this.flow.remove(this.expression(node.expression), node.name.text);
    else if (api.isElementAccessExpression(node)) {
      const object = this.expression(node.expression);
      for (const key of this.keysOf(node.argumentExpression)) this.flow.remove(object, key);
    } else {
      this.expression(node);
      if (api.isIdentifier(node)) this.names.deleteGlobal(node.text);
    }
    return BOOLEAN;
  }
}

const isNameDeclaration = (node: ts.Declaration): boolean =>
  isBinding(node) ||
  api.isFunctionLike(node) ||
  api.isClassLike(node) ||
  api.isImportSpecifier(node) ||
  api.isImportClause(node) ||
  api.isNamespaceImport(node);
