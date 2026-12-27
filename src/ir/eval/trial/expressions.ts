// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The expressions of a trial run (`trial-run.ts`). */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isDirectEvalCall } from "../../../shared/body-references-own-this.js";
import { findConstructorImplementation } from "../../../shared/class-syntax.js";
import { ts } from "../../../ts-api.js";
import { CONSTRUCTOR_NAMES, type FunctionKeyword, keywordOf, keywordOfName } from "../function-kinds.js";
import {
  builtInGlobal,
  builtInName,
  callBuiltIn,
  type Caller,
  callMethod,
  callUnknown,
  joined,
  wholeList,
} from "./built-ins.js";
import { MAX_TEXT } from "./limits.js";
import { binary, computed, unary } from "./operators.js";
import type { Scope } from "./scope.js";
import {
  Bound,
  BuiltIn,
  Fn,
  isPrimitive,
  type Key,
  List,
  Obj,
  type Primitive,
  Regex,
  truth,
  typeName,
  type Unknown,
  UNKNOWN,
  type Value,
} from "./values.js";

/** What the expressions ask of the run around them. */
export interface Run {
  /** Counts steps, one if not told otherwise; throws where the run has taken all it may. */
  step(count?: number): void;
  /** `site` calls `callee`, which makes code of texts, or may (`Reach`). */
  reach(
    site: ts.CallExpression | ts.NewExpression,
    callee: BuiltIn,
    args: readonly Value[],
    caller: Caller,
    isInner: boolean,
  ): void;
  /** What the body of `fn` answers. */
  runFunction(fn: Fn, args: readonly Value[], receiver: Value): Value;
  /** The function that the constructor of `keyword` makes of `texts`. */
  functionOfTexts(keyword: FunctionKeyword, texts: readonly string[]): Value;
  /** The value of the text of an `eval`, whose code runs in `scope`, or in the global one. */
  runText(text: string, scope?: Scope): Value;
  /** Notes where a function was made, for the case that nothing calls it. */
  made(fn: Fn): Fn;
}

/** Whether `call`, `apply` and `bind` of `value` are those of functions. */
const isCallable = (value: Value): value is Fn | BuiltIn | Bound =>
  value !== GLOBAL_OBJECT && typeName(value) === "function";

const GLOBAL_OBJECT = new BuiltIn("globalThis");

/** By their paths. */
const WELL_KNOWN_SYMBOLS: ReadonlyMap<string, symbol> = new Map(
  Object.getOwnPropertyNames(Symbol).flatMap((name) => {
    const symbol: unknown = Symbol[name as "iterator"];
    return typeof symbol === "symbol" ? [[`Symbol.${name}`, symbol]] : [];
  }),
);

export class Expressions implements Caller {
  readonly joining = new Set<List>();
  /** The innermost call of the script itself that runs now. */
  private site?: ts.CallExpression | ts.NewExpression;

  constructor(
    private readonly run: Run,
    private readonly script: ts.SourceFile,
  ) {}

  step(count: number): void {
    this.run.step(count);
  }

  value(expression: ts.Expression, scope: Scope): Value {
    this.run.step();
    const node = skipOuterExpressions(expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isBigIntLiteral(node)) return BigInt(node.text.slice(0, -1));
    if (ts.isRegularExpressionLiteral(node)) return new Regex(node.text);
    if (ts.isIdentifier(node)) return this.held(node.text, scope);
    if (ts.isTemplateExpression(node)) return this.template(node, scope);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return this.functionValue(node, scope);
    if (ts.isClassExpression(node)) return this.classValue(node, scope);
    if (ts.isArrayLiteralExpression(node)) return this.sized(new List(this.listed(node.elements, scope)));
    if (ts.isObjectLiteralExpression(node)) return this.object(node, scope);
    if (ts.isPropertyAccessExpression(node))
      return this.member(this.value(node.expression, scope), node.name.text, scope);
    if (ts.isElementAccessExpression(node))
      return this.member(this.value(node.expression, scope), this.value(node.argumentExpression, scope), scope);
    if (ts.isCallExpression(node)) return this.sized(this.called(node, scope));
    if (ts.isNewExpression(node)) return this.constructed(node, scope);
    if (ts.isTaggedTemplateExpression(node)) return this.tagged(node, scope);
    if (ts.isBinaryExpression(node)) return this.binary(node, scope);
    if (ts.isConditionalExpression(node)) return this.conditional(node, scope);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return this.unary(node, scope);
    if (ts.isTypeOfExpression(node)) return typeName(this.value(node.expression, scope));
    return this.keyword(node, scope);
  }

  /** A value just made, whose size counts as steps; unknown where it is a list too long to be followed. */
  private sized(value: Value): Value {
    if (value instanceof List) this.run.step(value.elements.length >> 3);
    if (typeof value === "string") this.run.step(value.length >> 6);
    return value instanceof List && value.elements.length > MAX_TEXT ? UNKNOWN : value;
  }

  private keyword(node: ts.Expression, scope: Scope): Value {
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.ThisKeyword) return scope.binder("this")?.read("this") ?? GLOBAL_OBJECT;
    if (ts.isAwaitExpression(node)) return this.value(node.expression, scope);
    if (ts.isVoidExpression(node) || ts.isYieldExpression(node) || ts.isDeleteExpression(node))
      if (node.expression) this.value(node.expression, scope);
    return ts.isVoidExpression(node) ? undefined : UNKNOWN;
  }

  private held(name: string, scope: Scope): Value {
    const binder = scope.binder(name);
    if (binder) return binder.read(name);
    if (name === "undefined") return undefined;
    if (name === "NaN" || name === "Infinity") return Number(name);
    return name === "globalThis" ? GLOBAL_OBJECT : builtInGlobal(name);
  }

  private template({ head, templateSpans }: ts.TemplateExpression, scope: Scope): Value {
    let text: Primitive | Unknown = head.text;
    for (const { expression, literal } of templateSpans) {
      const piece = this.text(this.value(expression, scope));
      text = text === UNKNOWN || piece === UNKNOWN ? UNKNOWN : binary("+", text, piece + literal.text);
    }
    return text;
  }

  private tagged({ tag, template }: ts.TaggedTemplateExpression, scope: Scope): Value {
    const callee = this.value(tag, scope);
    const isRaw = callee instanceof BuiltIn && callee.path === "String.raw";
    if (isRaw && ts.isNoSubstitutionTemplateLiteral(template)) return template.rawText ?? UNKNOWN;
    const spans = ts.isTemplateExpression(template) ? template.templateSpans : [];
    const passed = spans.map(({ expression }) => this.value(expression, scope));
    if (!isRaw) return callee instanceof Fn ? this.call(callee, [UNKNOWN, ...passed]) : UNKNOWN;
    const texts = passed.map((value) => this.text(value));
    const raws = spans.map(({ literal }) => literal.rawText ?? "");
    const head = (template as ts.TemplateExpression).head.rawText ?? "";
    return texts.includes(UNKNOWN) ? UNKNOWN : head + texts.map((text, index) => String(text) + raws[index]).join("");
  }

  functionValue(node: ts.FunctionLikeDeclaration, scope: Scope): Fn {
    return this.run.made(new Fn(node, scope, scope.binder("this")?.read("this")));
  }

  /** Its constructor, which is what a `new` runs. */
  classValue(node: ts.ClassLikeDeclaration, scope: Scope): Value {
    for (const { types } of node.heritageClauses ?? [])
      for (const { expression } of types) this.value(expression, scope);
    const built = findConstructorImplementation(node);
    return built ? this.functionValue(built, scope) : UNKNOWN;
  }

  private listed(expressions: readonly ts.Expression[], scope: Scope): Value[] {
    return expressions.flatMap((node) => {
      if (ts.isOmittedExpression(node)) return [undefined];
      if (!ts.isSpreadElement(node)) return [this.value(node, scope)];
      const list = this.sized(wholeList(this.value(node.expression, scope), this));
      // What is not known to be in it is left out.
      return list instanceof List ? list.elements : [];
    });
  }

  private object({ properties }: ts.ObjectLiteralExpression, scope: Scope): Value {
    const object = new Obj();
    for (const property of properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = this.value(property.expression, scope);
        if (spread instanceof Obj) for (const [key, value] of spread.members) object.members.set(key, value);
        continue;
      }
      const key = this.key(property.name, scope);
      const value = this.propertyValue(property, scope);
      if (key !== UNKNOWN) object.members.set(key, value);
    }
    return object;
  }

  private propertyValue(property: Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>, scope: Scope): Value {
    if (ts.isPropertyAssignment(property)) return this.value(property.initializer, scope);
    if (ts.isShorthandPropertyAssignment(property)) return this.held(property.name.text, scope);
    const fn = this.functionValue(property, scope);
    return ts.isMethodDeclaration(property) ? fn : UNKNOWN;
  }

  key(name: ts.PropertyName, scope: Scope): Key | Unknown {
    if (ts.isComputedPropertyName(name)) return this.keyOf(this.value(name.expression, scope));
    return ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text;
  }

  /** ToPropertyKey (§7.1.19). */
  private keyOf(value: Value): Key | Unknown {
    return (value instanceof BuiltIn && WELL_KNOWN_SYMBOLS.get(value.path)) || this.text(value);
  }

  private member(object: Value, key: Value, scope: Scope): Value {
    // Code that converts a key is not run for a read: the store of `o[k] += 1` runs it.
    return isPrimitive(key) || key instanceof BuiltIn ? this.memberAt(object, this.keyOf(key), scope) : UNKNOWN;
  }

  memberAt(object: Value, name: Key | Unknown, scope: Scope): Value {
    if (object instanceof Obj && object.members.has(name)) return object.members.get(name);
    if (typeof name === "symbol") return UNKNOWN;
    if (object === GLOBAL_OBJECT) return this.held(name, scope.global());
    if (object instanceof BuiltIn && name === "name") return builtInName(object.path);
    if (object instanceof BuiltIn) return new BuiltIn(`${object.path}.${name}`);
    if (object instanceof Fn) return this.memberOfFunction(object, name);
    if (object instanceof Regex) return memberOfRegex(object, name);
    if (object instanceof Obj) return name in Object.prototype ? UNKNOWN : undefined;
    const elements = object instanceof List ? object.elements : object;
    if (typeof elements !== "string" && !Array.isArray(elements)) return UNKNOWN;
    if (name === "length") return elements.length;
    return /^\d+$/.test(name) ? (elements[Number(name)] as Value) : UNKNOWN;
  }

  private memberOfFunction({ node }: Fn, name: string): Value {
    if (name === "name") return node.name && ts.isIdentifier(node.name) ? node.name.text : UNKNOWN;
    if (name !== "constructor") return UNKNOWN;
    return new BuiltIn(CONSTRUCTOR_NAMES[keywordOf(node)]);
  }

  private called(node: ts.CallExpression, scope: Scope): Value {
    const callee = skipOuterExpressions(node.expression);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) {
      const fn = this.value(callee, scope);
      const args = this.listed(node.arguments, scope);
      return this.callAt(node, fn, args, undefined, isDirectEvalCall(node) ? scope : undefined);
    }
    const receiver = this.value(callee.expression, scope);
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : this.value(callee.argumentExpression, scope);
    const fn = this.member(receiver, name, scope);
    const args = this.listed(node.arguments, scope);
    if (isCallable(receiver)) {
      if (name === "bind") return new Bound(receiver, args[0], args.slice(1));
      if (name === "call") return this.callAt(node, receiver, args.slice(1), args[0]);
      if (name === "apply")
        return args[1] instanceof List ? this.callAt(node, receiver, args[1].elements, args[0]) : UNKNOWN;
    }
    if (isCallable(fn)) return this.callAt(node, fn, args, receiver);
    const result = typeof name === "string" ? this.within(node, () => callMethod(receiver, name, args, this)) : UNKNOWN;
    return result === UNKNOWN && !(receiver instanceof List) ? callUnknown(args, this) : result;
  }

  private callAt(
    site: ts.CallExpression | ts.NewExpression,
    callee: Value,
    args: readonly Value[],
    receiver: Value,
    scope?: Scope,
  ): Value {
    if (site.getSourceFile() !== this.script)
      // The text of a direct eval in another text has its code there.
      return scope && callee instanceof BuiltIn
        ? this.answered(callee, args, scope)
        : this.call(callee, args, receiver);
    return this.within(site, () => {
      if (callee instanceof Fn) return this.run.runFunction(callee, args, receiver);
      if (callee instanceof BuiltIn) this.run.reach(site, callee, args, this, false);
      return this.answered(callee, args, scope);
    });
  }

  /** What `answer` gives while `site` is the call that runs. */
  private within(site: ts.CallExpression | ts.NewExpression, answer: () => Value): Value {
    const before = this.site;
    this.site = site;
    try {
      return answer();
    } finally {
      this.site = before;
    }
  }

  call(callee: Value, args: readonly Value[], receiver?: Value): Value {
    if (callee instanceof Fn) return this.run.runFunction(callee, args, receiver);
    if (callee instanceof BuiltIn && this.site) this.run.reach(this.site, callee, args, this, true);
    return this.answered(callee, args);
  }

  /** `scope`: that of a direct eval. */
  private answered(callee: Value, args: readonly Value[], scope?: Scope): Value {
    if (callee instanceof Bound) return this.call(callee.target, [...callee.args, ...args], callee.receiver);
    if (!(callee instanceof BuiltIn)) return callUnknown(args, this);
    if (callee.path === "eval") return typeof args[0] === "string" ? this.run.runText(args[0], scope) : args[0];
    const keyword = keywordOfName(callee.path);
    return keyword ? this.functionOfTexts(keyword, args) : callBuiltIn(callee.path, args, this);
  }

  private functionOfTexts(keyword: FunctionKeyword, args: readonly Value[]): Value {
    const texts = args.map((value) => this.text(value));
    return texts.includes(UNKNOWN) ? UNKNOWN : this.run.functionOfTexts(keyword, texts as readonly string[]);
  }

  private constructed(node: ts.NewExpression, scope: Scope): Value {
    const callee = this.value(node.expression, scope);
    const made = new Obj(callee instanceof Fn ? callee : undefined);
    const result = this.callAt(node, callee, this.listed(node.arguments ?? [], scope), made);
    return callee instanceof Fn && (isPrimitive(result) || result === UNKNOWN) ? made : result;
  }

  private conditional({ condition, whenTrue, whenFalse }: ts.ConditionalExpression, scope: Scope): Value {
    const holds = truth(this.value(condition, scope));
    if (holds !== undefined) return this.value(holds ? whenTrue : whenFalse, scope);
    const first = this.value(whenTrue, scope);
    const second = this.value(whenFalse, scope);
    return first === UNKNOWN ? second : first;
  }

  private unary({ operand, operator }: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, scope: Scope): Value {
    const before = this.value(operand, scope);
    if (operator === ts.SyntaxKind.ExclamationToken) {
      const holds = truth(before);
      return holds === undefined ? UNKNOWN : !holds;
    }
    const primitive = this.primitive(before, false);
    const after = primitive === UNKNOWN ? UNKNOWN : unary(ts.tokenToString(operator)!, primitive);
    if (operator !== ts.SyntaxKind.PlusPlusToken && operator !== ts.SyntaxKind.MinusMinusToken) return after;
    this.store(operand, after, scope);
    return ts.isPostfixUnaryExpression(operand.parent) ? before : after;
  }

  private binary({ left, operatorToken, right }: ts.BinaryExpression, scope: Scope): Value {
    const { kind } = operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken) return this.store(left, this.value(right, scope), scope);
    const isStore = kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
    const operator = ts.tokenToString(kind)!.slice(0, isStore ? -1 : undefined);
    const first = this.value(left, scope);
    if (/^(?:&&|\|\||\?\?)$/.test(operator)) {
      const known =
        operator === "??" ? (first === UNKNOWN ? undefined : first === null || first === undefined) : truth(first);
      if (known !== undefined && known === (operator === "||")) return first;
      const second = this.value(right, scope);
      if (known === undefined) return UNKNOWN;
      return isStore ? this.store(left, second, scope) : second;
    }
    const value = this.combined(operator, first, this.value(right, scope));
    return isStore ? this.store(left, value, scope) : value;
  }

  private combined(operator: string, left: Value, right: Value): Value {
    if (operator === ",") return right;
    if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN;
    if (operator === "instanceof") return isInstance(left, right);
    if (operator === "in") return right instanceof Obj && isPrimitive(left) ? right.members.has(String(left)) : UNKNOWN;
    if (/^[!=]==?$/.test(operator) && !(isPrimitive(left) && isPrimitive(right))) {
      if (left instanceof BuiltIn || right instanceof BuiltIn) return UNKNOWN;
      if (operator.length === 3 || !(isPrimitive(left) || isPrimitive(right)))
        return (left === right) === (operator[0] === "=");
    }
    const first = this.primitive(left, false);
    const second = this.primitive(right, false);
    return first === UNKNOWN || second === UNKNOWN ? UNKNOWN : binary(operator, first, second);
  }

  /** Stores `value` into the variable or member `target`; a pattern there is not followed. */
  store(target: ts.Expression, value: Value, scope: Scope): Value {
    const node = skipOuterExpressions(target);
    if (ts.isIdentifier(node)) scope.store(node.text, value);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return value;
    const object = this.value(node.expression, scope);
    const key = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : this.keyOf(this.value(node.argumentExpression, scope));
    if (key === UNKNOWN) return value;
    if (object instanceof Obj) object.members.set(key, value);
    if (typeof key === "symbol") return value;
    if (object === GLOBAL_OBJECT) scope.global().store(key, value);
    if (object instanceof List && /^\d{1,4}$/.test(key)) object.elements[Number(key)] = value;
    return value;
  }

  text(value: Value): string | Unknown {
    const primitive = this.primitive(value, true);
    return primitive === UNKNOWN ? UNKNOWN : computed(() => String(primitive));
  }

  /** ToPrimitive (§7.1.1), with the hint `string` where it `prefersText`. */
  private primitive(value: Value, prefersText: boolean): Primitive | Unknown {
    if (value === UNKNOWN || isPrimitive(value)) return value as Primitive | Unknown;
    if (value instanceof List) return joined(value, ",", this);
    if (value instanceof Regex) return value.text;
    if (!(value instanceof Obj)) return UNKNOWN;
    const converters = prefersText ? ["toString", "valueOf"] : ["valueOf", "toString"];
    for (const name of converters) {
      const converter = value.members.get(name);
      const converted = converter instanceof Fn ? this.call(converter, [], value) : undefined;
      if (converter !== undefined && (converted === UNKNOWN || isPrimitive(converted))) return converted;
    }
    return value instanceof Fn ? value.node.getText() : "[object Object]";
  }
}

function memberOfRegex({ text }: Regex, name: string): Value {
  const end = text.lastIndexOf("/");
  if (name === "source") return text.slice(1, end);
  return name === "flags" ? [...text.slice(end + 1)].sort().join("") : UNKNOWN;
}

function isInstance(value: Value, of: Value): boolean | Unknown {
  if (of instanceof BuiltIn && of.path === "Array") return value instanceof List;
  if (!(of instanceof Fn)) return UNKNOWN;
  return isPrimitive(value) ? false : (value instanceof Obj && value.maker?.node === of.node) || UNKNOWN;
}
