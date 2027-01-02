// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions, by precedence climbing over the tokens. */
import { PythonCompileError, type PythonPosition, invalid, invalidDeclaration, refuse } from "./diagnostics.js";
import { checkAsyncScopes } from "./async-context.js";
import { BARRY } from "./future.js";
import { privateName } from "./names.js";
import { checkAssignments } from "./named-expressions.js";
import type {
  Annotation,
  ArithmeticOperator,
  ComparisonOperator,
  ComprehensionClause,
  DictEntry,
  Expression,
  ExpressionOf,
  Node,
  Parameter,
} from "./syntax.js";
import { normalized, testText } from "./unicode.js";
import { fieldBounds } from "./string-bounds.js";
import { behind, type Token, tokenize, unescaped } from "./tokens.js";

/** The loosest first. `**` binds tighter than a sign on its left and is read by itself. */
const ARITHMETIC: readonly ReadonlySet<string>[] = ["|", "^", "&", "<< >>", "+ -", "* / // % @"].map(
  (operators) => new Set(operators.split(" ")),
);
const SIGNS = [
  ["-", "negate"],
  ["+", "plus"],
  ["~", "invert"],
] as const;
const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<>", "<", "<=", ">", ">=", "is", "in", "not"]);
export const KEYWORDS: ReadonlySet<string> = new Set(
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None".split(
    " ",
  ),
);

/** Preserve the last token without making location metadata a child of the AST.
 * PyCF_ONLY_AST and traceback positions share the same token boundaries. */
const lastTokens = new WeakMap<Node, Token>();
export function endOf(node: Node): PythonPosition | undefined {
  const token = lastTokens.get(node);
  return token && behind(token.position, token.text);
}

export class AstPositions {
  /** Execution binds imports one at a time. An AST keeps one statement and
   * the spelling of each alias, even for an explicit "as" of the same name. */
  readonly imports = new Map<Node, readonly (Node & { name: string; asname?: string })[]>();
  readonly annotations = new Map<Annotation, Expression>();
}

export class ExpressionParser {
  private index = 0;
  private needsAsyncCheck = false;

  /** Ordinary synchronous code needs no extra tree walk. PyCF_ONLY_AST skips scope validation. */
  finishScopes<T>(body: T): T {
    if (this.needsAsyncCheck && !this.ends) checkAsyncScopes(body, endOf);
    return body;
  }

  protected recordEnd(node: Node): void {
    if (!lastTokens.has(node)) lastTokens.set(node, this.last);
  }
  /** Keep deferred Python annotations separate from the type used by the typed translator. */
  protected deferredExpression(): () => Expression {
    const { index, tokens, privateClass, futureFlags } = this;
    return () => {
      const parser = new ExpressionParser(tokens, privateClass, false, undefined, futureFlags);
      parser.index = index;
      return parser.finishScopes(parser.expression());
    };
  }

  constructor(
    private readonly tokens: readonly Token[],
    protected privateClass?: string,
    protected inAsync = false,
    protected readonly ends?: AstPositions,
    protected futureFlags = 0,
    private readonly inField = false,
  ) {}

  protected get token(): Token {
    return this.tokens[this.index]!;
  }

  /** The token taken last. */
  protected get last(): Token {
    return this.tokens[this.index - 1]!;
  }

  protected get following(): Token {
    return this.tokens[this.index + 1]!;
  }

  protected atA(kind: Token["kind"]): boolean {
    return this.token.kind === kind;
  }

  protected take(): Token {
    return this.tokens[this.index++]!;
  }

  /** Whether the next token is the keyword or operator `text`. */
  protected at(text: string): boolean {
    const { token } = this;
    return (token.kind === "name" || token.kind === "operator") && token.text === text;
  }

  /** How many `yield`s were read. */
  protected yields = 0;
  protected rejectTrailingClause(): void {
    if (this.at(":=")) invalid("invalid syntax", this.token);
    if (this.startsClause()) invalid("invalid syntax", this.token, this.token.text.length);
  }

  private startsClause(): boolean {
    return this.at("for") || (this.at("async") && this.following.text === "for");
  }

  protected accept(text: string): boolean {
    const found = this.at(text);
    if (found) this.index++;
    return found;
  }

  protected expect(text: string): void {
    if (this.at(":=") && text !== ":=") invalid("invalid syntax", this.token);
    if (!this.accept(text)) refuse(`expected '${text}' but found '${this.token.text}'`, this.token);
  }

  /** What `first` reads, or if it cannot, what `second` reads in its place. */
  protected either<T>(first: () => T, second: (detail: string) => T): T {
    const start = this.index;
    const yields = this.yields;
    try {
      return first();
    } catch (error) {
      if (!(error instanceof PythonCompileError)) throw error;
      this.index = start;
      this.yields = yields;
      return second(error.detail);
    }
  }

  /** Spelling before lexical class name mangling, as used in keyword labels and dotted import paths. */
  protected identifier(): string {
    const token = this.take();
    if (token.kind !== "name" || KEYWORDS.has(token.text)) refuse(`expected a name but found '${token.text}'`, token);
    if (!/[\x80-\uffff]/.test(token.text)) return token.text;
    if (!testText(token.text, "isidentifier")) {
      let prefix = "";
      let column = token.position.column;
      for (const c of token.text) {
        prefix += c;
        if (!testText(prefix, "isidentifier")) {
          const code = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
          invalid("invalid character '" + c + "' (U+" + code + ")", {
            position: { line: token.position.line, column },
          });
        }
        column++;
      }
    }
    return normalized(token.text, "NFKC", false);
  }

  protected mangle(name: string): string {
    return this.ends ? name : privateName(this.privateClass, name);
  }

  protected name(): string {
    return this.mangle(this.identifier());
  }

  /** Items with commas between them, up to and with `close`. */
  protected listUntil<T>(close: string, item: () => T): T[] {
    const items: T[] = [];
    this.eachUntil(close, () => items.push(item()));
    return items;
  }

  protected eachUntil(close: string, item: () => void): void {
    while (!this.accept(close)) {
      item();
      if (!this.at(close)) this.expect(",");
    }
  }

  /** A bare print or exec followed by an argument list without parentheses.
   * Subscripts, calls and binary operators are ordinary uses of the name. */
  private legacyExpression(): void {
    const next = this.following;
    if (next.kind === "name") {
      if (next.text === "not" && this.tokens[this.index + 2]?.text === "in") return;
      if (KEYWORDS.has(next.text) && !["True", "False", "None", "not", "lambda", "await"].includes(next.text)) return;
    } else if (next.kind === "operator") {
      if (next.text !== "{" && next.text !== "..." && next.text !== "~") return;
    } else if (next.kind === "newline" || next.kind === "end" || next.kind === "dedent" || next.kind === "indent")
      return;
    const start = this.take();
    this.values();
    invalid(
      `Missing parentheses in call to '${start.text}'. Did you mean ${start.text}(...)?`,
      start,
      behind(this.last.position, this.last.text),
    );
  }

  expression(): Expression {
    if (this.token.kind === "name" && (this.token.text === "print" || this.token.text === "exec"))
      this.legacyExpression();
    const { position } = this.token;
    if (this.accept("lambda")) {
      const parameters = this.parameters(":", () => this.parameter(false));
      const outer = this.inAsync;
      const previous = this.yields;
      this.inAsync = false;
      const body = this.expression();
      this.inAsync = outer;
      this.yields = previous;
      return { kind: "lambda", parameters, body, position };
    }
    if (this.accept("yield")) {
      this.yields++;
      const isFrom = this.accept("from");
      if (isFrom && this.inAsync) invalid("'yield from' inside async function", { position });
      return { kind: "yield", value: this.endsValues() ? undefined : this.values(), isFrom, position };
    }
    const whenTrue = this.disjunction();
    if (!this.accept("if")) return whenTrue;
    const condition = this.disjunction();
    this.expect("else");
    return {
      kind: "conditional",
      condition,
      whenTrue,
      whenFalse: this.expression(),
      position,
    };
  }

  /** An expression that `name :=` can stand in front of, which gives its value to a variable, too. */
  protected named(read: () => Expression = () => this.expression()): Expression {
    const spelling = this.token.text;
    const target = read();
    if (!this.accept(":=")) return target;
    if (target.kind !== "name") invalid(`cannot use assignment expressions with ${target.kind}`, target);
    return {
      kind: "named",
      target,
      value: read(),
      position: target.position,
      ...(spelling !== target.name && { spelling }),
    };
  }

  /** eval accepts a single expression list and no following statement. */
  evaluated(): Expression {
    const value = this.values(() => this.expression());
    while (this.atA("newline")) this.take();
    this.rejectTrailingClause();
    if (!this.atA("end")) refuse("eval() expects a single expression", this.token);
    checkAssignments(value);
    return this.finishScopes(value);
  }

  /** The expression that is all there is. */
  whole(): Expression {
    const value = this.values();
    if (!this.atA("newline")) refuse(`'${this.token.text}' in an f-string is not supported`, this.token);
    return value;
  }

  /** Values with commas between them, which are a tuple without brackets. */
  protected values(item: () => Expression = () => this.element(), untilColon = false): Expression {
    const first = item();
    if (!this.at(",")) return first;
    const elements = [first];
    while (this.accept(",") && !this.endsValues() && !(untilColon && this.at(":"))) elements.push(item());
    return { kind: "tuple", elements, position: first.position };
  }

  private endsValues(): boolean {
    return this.atA("newline") || [")", "]", "}", "=", ";", "in"].some((text) => this.at(text));
  }

  /** What a loop or a comprehension assigns, up to its `in`. */
  protected targets(): Expression {
    const target = this.values(() => this.element(() => this.arithmetic(0)));
    this.checkTarget(target);
    if (this.ends) this.recordEnd(target);
    return target;
  }

  protected rejectComprehension(
    target: ExpressionOf<"comprehension">,
    use: "assign" | "first" | "augmented" | "delete",
  ): never {
    const what = target.result === "generator" ? "generator expression" : target.result + " comprehension";
    if (use === "augmented")
      invalid("'" + what + "' is an illegal expression for augmented assignment", target, target.end);
    if (use === "delete") invalid("cannot delete " + what, target, target.end);
    const hint = use === "first" && target.result !== "generator" ? " here. Maybe you meant '==' instead of '='?" : "";
    return invalid("cannot assign to " + what + hint, target, target.end);
  }

  /** UNPACK_EX has one rest target and eight bits for the preceding count. */
  protected checkTarget(target: Expression, first = false): void {
    if (target.kind === "comprehension") this.rejectComprehension(target, first ? "first" : "assign");
    if (target.kind === "none" || target.kind === "bool")
      invalid("cannot assign to " + (target.kind === "none" ? "None" : target.value ? "True" : "False"), target);
    if (target.kind === "name" && target.name === "__debug__") invalid("cannot assign to __debug__", target);
    if (target.kind === "starred") invalid("starred assignment target must be in a list or tuple", target);
    if (target.kind !== "tuple" && target.kind !== "list") return;
    let rest = false;
    target.elements.forEach((element, index) => {
      if (element.kind !== "starred") return this.checkTarget(element);
      if (rest) invalid("multiple starred expressions in assignment", element);
      if (index >= 256) invalid("too many expressions in star-unpacking assignment", element);
      rest = true;
      this.checkTarget(element.value);
    });
  }

  /** `annotated`: the parameter can have a type, as those of a lambda cannot. */
  protected parameter(annotated: boolean): Parameter {
    const { position } = this.token;
    const rest = this.accept("*") ? "*" : this.accept("**") ? "**" : undefined;
    if (this.at("(") || KEYWORDS.has(this.token.text)) invalid("invalid syntax", this.token);
    const name = this.name();
    const annotation = annotated && this.accept(":") ? this.annotation(rest === "*") : undefined;
    const standard = !rest && this.accept("=") ? this.expression() : undefined;
    return { name, annotation, standard, position, ...(rest && { rest }) };
  }

  /** Those up to `close`, with the marks `*` and `/` between them. */
  protected parameters(close: string, item: () => Parameter): readonly Parameter[] {
    const parameters: Parameter[] = [];
    let only: Parameter["only"];
    this.eachUntil(close, () => {
      const { token } = this;
      if (parameters.at(-1)?.rest === "**") refuse("arguments cannot follow var-keyword argument", token);
      if (this.accept("/")) {
        if (!parameters.length || only || parameters.some((each) => each.only))
          refuse("'/' is not possible here", token);
        for (const [index, parameter] of parameters.entries()) parameters[index] = { ...parameter, only: "position" };
      } else if (this.at("*") && [",", close].includes(this.following.text)) {
        this.take();
        if (only || this.at(close) || this.following.text === close || this.following.text === "**")
          invalid("named arguments must follow bare *", token);
        only = "keyword";
      } else {
        const parameter = item();
        if (only && parameter.rest === "*") refuse("* argument may appear only once", token);
        parameters.push(only && !parameter.rest ? { ...parameter, only } : parameter);
        if (parameter.rest === "*") only = "keyword";
      }
    });
    const repeated = parameters.find((one, index) => parameters.findIndex(({ name }) => name === one.name) < index);
    if (repeated)
      invalidDeclaration(
        `duplicate argument '${repeated.name}' in function definition`,
        repeated,
        behind(repeated.position, repeated.name),
      );
    const required = parameters.find(
      ({ standard, rest, only }, index) => !standard && !rest && only !== "keyword" && parameters[index - 1]?.standard,
    );
    if (required) invalid("a parameter without a default follows one with a default", required);
    return parameters;
  }

  protected annotation(_variadic = false): Annotation {
    return refuse("a type is not supported here", this.token);
  }

  /** A value, or `*values` where several can stand. */
  protected element(single: () => Expression = () => this.expression()): Expression {
    const { position } = this.token;
    return this.accept("*") ? { kind: "starred", value: this.arithmetic(0), position } : single();
  }

  /** One inside of brackets. */
  private enclosedElement(): Expression {
    return this.element(() => this.named());
  }

  private disjunction(): Expression {
    return this.logical("or", () => this.logical("and", () => this.negation()));
  }

  private logical(kind: "and" | "or", operand: () => Expression): Expression {
    let left = operand();
    while (this.accept(kind)) left = { kind, left, right: operand(), position: left.position };
    return left;
  }

  private negation(): Expression {
    const { position } = this.token;
    return this.accept("not") ? { kind: "not", operand: this.negation(), position } : this.comparison();
  }

  private comparison(): Expression {
    const operands = [this.arithmetic(0)];
    const operators: ComparisonOperator[] = [];
    while (COMPARISONS.has(this.token.text) && (this.atA("operator") || this.atA("name"))) {
      const op = this.take();
      const { text } = op;
      if (text === "<>" && !(this.futureFlags & BARRY))
        invalid(this.inField ? "f-string: expecting '=', or '!', or ':', or '}'" : "invalid syntax", op, 2);
      if (text === "!=" && this.futureFlags & BARRY) invalid("with Barry as BDFL, use '<>' instead of '!='", op, 2);
      if (text === "not") this.expect("in");
      if (text === "<" && this.at(">")) invalid("invalid syntax", this.token);
      operators.push(
        (text === "<>"
          ? "!="
          : text === "not"
            ? "not in"
            : text === "is" && this.accept("not")
              ? "is not"
              : text) as ComparisonOperator,
      );
      operands.push(this.arithmetic(0));
    }
    const { position } = operands[0]!;
    return operators.length ? { kind: "comparison", operands, operators, position } : operands[0]!;
  }

  protected arithmetic(level: number): Expression {
    const operators = ARITHMETIC[level];
    if (!operators) return this.sign();
    let left = this.arithmetic(level + 1);
    while (this.token.kind === "operator" && operators.has(this.token.text)) {
      const operator = this.take().text as ArithmeticOperator;
      left = {
        kind: "arithmetic",
        operator,
        left,
        right: this.arithmetic(level + 1),
        position: left.position,
      };
      this.recordEnd(left);
    }
    return left;
  }

  private sign(): Expression {
    const { position } = this.token;
    for (const [sign, kind] of SIGNS) if (this.accept(sign)) return { kind, operand: this.sign(), position };
    const awaiting = this.accept("await");
    const base: Expression = awaiting ? { kind: "await", operand: this.postfix(), position } : this.postfix();
    if (awaiting) {
      this.recordEnd(base);
      if (!this.inAsync) this.needsAsyncCheck = true;
    }
    // The exponent takes a sign of its own, and `**` groups to the right.
    return this.accept("**")
      ? {
          kind: "arithmetic",
          operator: "**",
          left: base,
          right: this.sign(),
          position,
        }
      : base;
  }

  private postfix(): Expression {
    let object = this.atom();
    for (;;) {
      // Parentheses can leave the inner expression unchanged. Its own end is before the closing parenthesis.
      this.recordEnd(object);
      const { position } = object;
      if (this.accept(".")) object = { kind: "attribute", object, name: this.name(), position };
      else if (this.accept("(")) object = this.call(object);
      else if (this.accept("[")) {
        const sub = this.values(() => this.element(() => this.subscript()));
        const index: Expression =
          sub.kind === "starred" ? { kind: "tuple", elements: [sub], position: sub.position } : sub;
        this.expect("]");
        object = { kind: "index", object, index, position };
      } else return object;
    }
  }

  private subscript(): Expression {
    const { position } = this.token;
    const bound = (): Expression | undefined =>
      this.at(":") || this.at("]") || this.at(",") ? undefined : this.expression();
    const start = this.at(":") ? undefined : this.named();
    if (!this.accept(":")) return start ?? refuse(`'${this.token.text}' is not supported here`, this.token);
    const stop = bound();
    return { kind: "slice", start, stop, step: this.accept(":") ? bound() : undefined, position };
  }

  private call(callee: Expression): Expression {
    return { kind: "call", callee, ...this.argumentList(), position: callee.position };
  }

  /** A sole generator argument shares the parentheses of its call. */
  private generatorArgument(element: Expression, opening: Token, first: boolean): Expression {
    const generator = this.comprehension("generator", element, opening.position);
    if (!first || this.at(","))
      invalid("Generator expression must be parenthesized", element, behind(this.last.position, this.last.text));
    return generator;
  }

  private keywordArgument(first: Token, previous: ExpressionOf<"call">["keywords"]) {
    const equals = this.last;
    const value = this.expression();
    if (this.startsClause())
      invalid(
        "invalid syntax. Maybe you meant '==' or ':=' instead of '='?",
        first,
        behind(equals.position, equals.text),
      );
    if (!this.ends && previous.some(({ name }) => name === first.text))
      invalidDeclaration(`keyword argument repeated: ${first.text}`, first, behind(this.last.position, this.last.text));
    return { name: first.text, value };
  }

  /** Calls and class headers use the same positional and keyword grammar. */
  protected argumentList() {
    const opening = this.last;
    let unpacked = false;
    let misplaced: string | undefined;
    const args: Expression[] = [];
    const keywords: { name: string | undefined; value: Expression }[] = [];
    this.eachUntil(")", () => {
      if (this.accept("**")) {
        unpacked = true;
        keywords.push({ name: undefined, value: this.expression() });
        if (this.startsClause()) invalid("invalid syntax", this.token);
        return;
      }
      const comma = this.last;
      const first = this.token;
      const value: Expression = this.accept("*")
        ? { kind: "starred", value: this.expression(), position: first.position }
        : this.named();
      if (this.startsClause()) {
        args.push(this.generatorArgument(value, opening, !args.length && !keywords.length));
      } else if (value.kind === "name" && first.kind === "name" && this.accept("=")) {
        keywords.push(this.keywordArgument(first, keywords));
      } else if (value.kind === "starred") {
        if (unpacked)
          invalid(
            "iterable argument unpacking follows keyword argument unpacking",
            comma,
            behind(this.last.position, this.last.text),
          );
        // Python evaluates the positional group first, including *args written after a named argument.
        args.push(value);
      } else if (keywords.length)
        misplaced ??= "positional argument follows keyword argument" + (unpacked ? " unpacking" : "");
      else args.push(value);
    });
    // CPython points at the closing delimiter of the complete argument list.
    if (misplaced) invalid(misplaced, this.last);
    return { args, keywords };
  }

  protected atom(): Expression {
    const token = this.take();
    const { position } = token;
    switch (token.kind) {
      case "int":
        return { kind: "int", value: token.value, text: token.text.replaceAll("_", ""), position };
      case "imaginary":
        return { kind: "imaginary", value: token.value, position };
      case "float":
        return { kind: "float", value: token.value, position };
      case "bytes":
      case "str":
      case "format":
        return this.text(token);
      case "name":
        if (token.text === "True" || token.text === "False")
          return { kind: "bool", value: token.text === "True", position };
        if (token.text === "None") return { kind: "none", position };
        if (KEYWORDS.has(token.text)) invalid("invalid syntax", token, token.text.length);
        this.index--;
        return { kind: "name", name: this.name(), position };
      case "operator":
        if (token.text === "[") return this.collection("list", "]", position);
        if (token.text === "(") return this.enclosed(position);
        if (token.text === "{") return this.braces(position);
        if (token.text === "...") return { kind: "ellipsis", position };
    }
    return refuse(`'${token.text}' is not supported here`, token);
  }

  private enclosed(position: PythonPosition): Expression {
    if (this.accept(")")) return { kind: "tuple", elements: [], position };
    const inner = this.values(() => this.enclosedElement());
    if (inner.kind === "starred" && !this.startsClause()) invalid("cannot use starred expression here", inner);
    const value = this.startsClause() ? this.comprehension("generator", inner, position) : inner;
    this.expect(")");
    if (this.ends && value.kind === "tuple" && !endOf(value)) return { ...value, position };
    return value;
  }

  private collection(kind: "list" | "set", close: string, position: PythonPosition): Expression {
    if (this.accept(close)) return { kind, elements: [], position };
    const first = this.enclosedElement();
    if (this.startsClause()) {
      const all = this.comprehension(kind, first, position);
      this.expect(close);
      return all;
    }
    if (!this.at(close)) this.expect(",");
    return {
      kind,
      elements: [
        first,
        ...this.listUntil(close, () => {
          const item = this.enclosedElement();
          if (this.startsClause()) invalid("did you forget parentheses around the comprehension target?", item);
          return item;
        }),
      ],
      position,
    };
  }

  /** A dict or a set, behind the brace. */
  private braces(position: PythonPosition): Expression {
    const entries: DictEntry[] = [];
    while (!this.accept("}")) {
      const isSpread = this.accept("**");
      const key = isSpread ? this.expression() : this.enclosedElement();
      if (isSpread) entries.push({ key: undefined, value: key });
      else if (this.accept(":")) {
        if (key.kind === "starred") invalid("cannot use a starred expression in a dictionary value", key);
        entries.push({ key, value: this.expression() });
      } else {
        if (entries.length) refuse("':' expected after dictionary key", key);
        const more = this.accept(",") ? this.listUntil("}", () => this.enclosedElement()) : undefined;
        const set: Expression = more
          ? { kind: "set", elements: [key, ...more], position }
          : this.startsClause()
            ? this.comprehension("set", key, position)
            : { kind: "set", elements: [key], position };
        if (!more) this.expect("}");
        return set;
      }
      if (this.startsClause()) {
        if (isSpread) invalid("dict unpacking cannot be used in dict comprehension", key);
        if (entries.length !== 1) invalid("invalid syntax", key);
        const all = this.comprehension("dict", entries[0]!.value, position, key);
        this.expect("}");
        return all;
      }
      if (!this.at("}")) this.expect(",");
    }
    return { kind: "dict", entries, position };
  }

  private comprehension(
    result: ExpressionOf<"comprehension">["result"],
    element: Expression,
    position = element.position,
    key?: Expression,
  ): ExpressionOf<"comprehension"> {
    if (element.kind === "starred") invalid("iterable unpacking cannot be used in comprehension", element);
    const clauses: ComprehensionClause[] = [];
    const outer = this.inAsync;

    while (this.startsClause()) {
      const isAsync = this.accept("async");
      if (isAsync && !outer && result !== "generator") this.needsAsyncCheck = true;
      this.expect("for");
      const target = this.targets();
      this.expect("in");
      const iterable = this.disjunction();
      if (result === "generator") this.inAsync = true;
      const conditions: Expression[] = [];
      while (this.accept("if")) conditions.push(this.named(() => this.disjunction()));
      clauses.push({ target, iterable, conditions, ...(isAsync && { isAsync }) });
    }
    this.inAsync = outer;
    return {
      kind: "comprehension",
      result,
      key,
      element,
      clauses,
      position,
      end: behind(this.token.position, this.token.text),
    };
  }

  /** A string literal with those that follow it directly. */
  private text(first: Extract<Token, { kind: "bytes" | "str" | "format" }>): Expression {
    const { position } = first;
    const mixed = "cannot mix bytes and nonbytes literals";
    const template = first.kind === "format" && !!first.template;
    const mixedTemplate = "cannot mix t-string literals with string or bytes literals";
    if (first.kind === "bytes") {
      let { value } = first;
      while (this.token.kind === "bytes") {
        value += this.token.value;
        this.take();
      }
      if (this.token.kind === "format" && this.token.template) invalid(mixedTemplate, this.token);
      if (this.atA("str") || this.atA("format")) refuse(mixed, this.token);
      return { kind: "bytes", value, position };
    }
    const parts = this.partsOf(first);
    for (let { token } = this; token.kind === "str" || token.kind === "format"; { token } = this) {
      if (template !== (token.kind === "format" && !!token.template)) invalid(mixedTemplate, token);
      parts.push(...this.partsOf(token));
      this.take();
    }
    if (template) {
      if (this.atA("bytes")) invalid(mixedTemplate, this.token);
      return { kind: "format", template: true, parts, position };
    }
    if (this.atA("bytes")) refuse(mixed, this.token);
    return parts.every((part) => part.kind === "str")
      ? {
          kind: "str",
          value: parts.map((part) => part.value).join(""),
          position,
        }
      : { kind: "format", parts, position };
  }

  private partsOf(token: Extract<Token, { kind: "str" | "format" }>): Expression[] {
    if (token.kind === "str") return [{ kind: "str", value: token.value, position: token.position }];
    const field = (source: string, at: PythonPosition) => {
      const parser = new ExpressionParser(
        fieldTokens(source, at),
        this.privateClass,
        this.inAsync,
        this.ends,
        this.futureFlags,
        true,
      );
      const value = parser.whole();
      this.needsAsyncCheck ||= parser.needsAsyncCheck;
      return value;
    };
    return formatParts(token.source, token.raw, token.inside, field, true, token.template);
  }
}

function parsed(source: string, at: PythonPosition): Expression {
  const parser = new ExpressionParser(fieldTokens(source, at), undefined, false, undefined, 0, true);
  return parser.finishScopes(parser.whole());
}

/** The texts and values of an f-string or of a format inside of one. */
export function formatParts(
  source: string,
  raw: boolean,
  position: PythonPosition,
  valueIn: (field: string, position: PythonPosition) => Expression = parsed,
  python = false,
  template = false,
): Expression[] {
  const parts: Expression[] = [];
  const text = (value: string): unknown =>
    value && parts.push({ kind: "str", value: raw ? value : unescaped(value, position), position });
  const positionOf = (at: number): PythonPosition => behind(position, source.slice(0, at));
  let start = 0;
  for (let at = 0; at < source.length; at++) {
    const char = source[at]!;
    if (!raw && char === "\\") {
      if (source[at + 1] === "\\") at++;
      else if (source.startsWith("\\N{", at)) {
        at = source.indexOf("}", at + 3);
        if (at < 0) refuse("malformed named Unicode escape", { position });
      }
      continue;
    }
    if (char !== "{" && char !== "}") continue;
    if (source[at + 1] === char) {
      text(source.slice(start, ++at));
      start = at + 1;
      continue;
    }
    if (char === "}" && template) invalid("t-string: single '}' is not allowed", { position });
    if (char === "}") refuse("f-string: single '}' is not allowed", { position });
    text(source.slice(start, at));
    const { value, colon, end, display } = fieldBounds(source, at + 1, position, python, template);
    const spec = source.slice(colon + 1, end);
    // `{x=}` writes the code of the value too.
    const [, shown, code] = /^((.*[^=!<>])=\s*)$/s.exec(display) ?? [];
    if (shown) parts.push({ kind: "str", value: shown, position });
    const conversion = colon > value ? source[value + 1] : shown && colon === end ? "r" : undefined;
    const inside = valueIn(code ?? source.slice(at + 1, value), positionOf(at + 1));
    parts.push(
      template || conversion || spec
        ? {
            ...(template && { expressionText: (code ?? display).trimEnd() }),
            kind: "formatted",
            value: inside,
            conversion,
            spec: { kind: "format", parts: formatParts(spec, raw, positionOf(colon + 1), valueIn, python), position },
            position,
          }
        : inside,
    );
    at = end;
    start = end + 1;
  }
  text(source.slice(start));
  return parts;
}

/** The value between the braces of an f-string, whose text starts at `position`. */
function fieldTokens(source: string, position: PythonPosition): Token[] {
  const start = behind(position, /^\s*/.exec(source)![0]);
  const moved = ({ line, column }: PythonPosition): PythonPosition =>
    line > 1 ? { line: start.line + line - 1, column } : { line: start.line, column: start.column + column - 1 };
  return tokenize(source.trim(), true).map((token) => ({ ...token, position: moved(token.position) }));
}
