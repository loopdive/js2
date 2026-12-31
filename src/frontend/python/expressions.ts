// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions, by precedence climbing over the tokens. */
import { PythonCompileError, type PythonPosition, refuse } from "./diagnostics.js";
import type {
  Annotation,
  ArithmeticOperator,
  ComparisonOperator,
  ComprehensionClause,
  DictEntry,
  Expression,
  ExpressionOf,
  Parameter,
} from "./syntax.js";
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
const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">=", "is", "in", "not"]);
const KEYWORDS: ReadonlySet<string> = new Set(
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None".split(
    " ",
  ),
);

export class ExpressionParser {
  private index = 0;

  constructor(
    private readonly tokens: readonly Token[],
    protected privateClass?: string,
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

  protected accept(text: string): boolean {
    const found = this.at(text);
    if (found) this.index++;
    return found;
  }

  protected expect(text: string): void {
    if (!this.accept(text)) refuse(`expected '${text}' but found '${this.token.text}'`, this.token);
  }

  /** What `first` reads, or if it cannot, what `second` reads in its place. */
  protected either<T>(first: () => T, second: (detail: string) => T): T {
    const start = this.index;
    try {
      return first();
    } catch (error) {
      if (!(error instanceof PythonCompileError)) throw error;
      this.index = start;
      return second(error.detail);
    }
  }

  /** Spelling before lexical class name mangling, as used in keyword labels and dotted import paths. */
  protected identifier(): string {
    const token = this.take();
    if (token.kind !== "name" || KEYWORDS.has(token.text)) refuse(`expected a name but found '${token.text}'`, token);
    return token.text;
  }

  protected mangle(name: string): string {
    if (!this.privateClass || !name.startsWith("__") || name.endsWith("__") || name.includes(".")) return name;
    const owner = this.privateClass.replace(/^_+/, "");
    return owner ? `_${owner}${name}` : name;
  }

  protected name(): string {
    return this.mangle(this.identifier());
  }

  /** Items with commas between them, up to and with `close`. */
  protected listUntil<T>(close: string, item: () => T): T[] {
    const items: T[] = [];
    while (!this.accept(close)) {
      items.push(item());
      if (!this.at(close)) this.expect(",");
    }
    return items;
  }

  expression(): Expression {
    const { position } = this.token;
    if (this.accept("lambda")) {
      const parameters = this.parameters(":", () => this.parameter(false));
      return { kind: "lambda", parameters, body: this.expression(), position };
    }
    if (this.accept("yield")) {
      this.yields++;
      const isFrom = this.accept("from");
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
    const target = read();
    if (target.kind !== "name" || !this.accept(":=")) return target;
    return { kind: "named", target, value: read(), position: target.position };
  }

  /** The expression that is all there is. */
  whole(): Expression {
    const value = this.expression();
    if (!this.atA("newline")) refuse(`'${this.token.text}' in an f-string is not supported`, this.token);
    return value;
  }

  /** Values with commas between them, which are a tuple without brackets. */
  protected values(item: () => Expression = () => this.element()): Expression {
    const first = item();
    if (!this.at(",")) return first;
    const elements = [first];
    while (this.accept(",") && !this.endsValues()) elements.push(item());
    return { kind: "tuple", elements, position: first.position };
  }

  private endsValues(): boolean {
    return this.atA("newline") || [")", "]", "}", "=", ";", "in"].some((text) => this.at(text));
  }

  /** What a loop or a comprehension assigns, up to its `in`. */
  protected targets(): Expression {
    return this.values(() => this.arithmetic(0));
  }

  /** `annotated`: the parameter can have a type, as those of a lambda cannot. */
  protected parameter(annotated: boolean): Parameter {
    const { position } = this.token;
    const rest = this.accept("*") ? "*" : this.accept("**") ? "**" : undefined;
    const name = this.name();
    const annotation = annotated && this.accept(":") ? this.annotation() : undefined;
    const standard = !rest && this.accept("=") ? this.expression() : undefined;
    return { name, annotation, standard, position, ...(rest && { rest }) };
  }

  /** Those up to `close`, with the marks `*` and `/` between them. */
  protected parameters(close: string, item: () => Parameter): readonly Parameter[] {
    const parameters: Parameter[] = [];
    let only: Parameter["only"];
    this.listUntil(close, () => {
      const { token } = this;
      if (parameters.at(-1)?.rest === "**") refuse("arguments cannot follow var-keyword argument", token);
      if (this.accept("/")) {
        if (!parameters.length || only || parameters.some((each) => each.only))
          refuse("'/' is not possible here", token);
        for (const [index, parameter] of parameters.entries()) parameters[index] = { ...parameter, only: "position" };
      } else if (this.at("*") && [",", close].includes(this.following.text)) {
        this.take();
        if (only || this.at(close) || this.following.text === close)
          refuse("named arguments must follow bare *", token);
        only = "keyword";
      } else {
        const parameter = item();
        if (only && parameter.rest === "*") refuse("* argument may appear only once", token);
        parameters.push(only && !parameter.rest ? { ...parameter, only } : parameter);
        if (parameter.rest === "*") only = "keyword";
      }
    });
    const repeated = parameters.find((one, index) => parameters.findIndex(({ name }) => name === one.name) < index);
    if (repeated) refuse(`duplicate argument '${repeated.name}' in function definition`, repeated);
    const required = parameters.find(
      ({ standard, rest, only }, index) => !standard && !rest && only !== "keyword" && parameters[index - 1]?.standard,
    );
    if (required) refuse("a parameter without a default follows one with a default", required);
    return parameters;
  }

  protected annotation(): Annotation {
    return refuse("a type is not supported here", this.token);
  }

  /** A value, or `*values` where several can stand. */
  private element(single: () => Expression = () => this.expression()): Expression {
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
      const { text } = this.take();
      if (text === "not") this.expect("in");
      operators.push(
        (text === "not" ? "not in" : text === "is" && this.accept("not") ? "is not" : text) as ComparisonOperator,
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
    }
    return left;
  }

  private sign(): Expression {
    const { position } = this.token;
    for (const [sign, kind] of SIGNS) if (this.accept(sign)) return { kind, operand: this.sign(), position };
    const base = this.postfix();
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
      const { position } = object;
      if (this.accept(".")) object = { kind: "attribute", object, name: this.name(), position };
      else if (this.accept("(")) object = this.call(object);
      else if (this.accept("[")) {
        const index = this.values(() => this.subscript());
        this.expect("]");
        object = { kind: "index", object, index, position };
      } else return object;
    }
  }

  private subscript(): Expression {
    const { position } = this.token;
    const bound = (): Expression | undefined =>
      this.at(":") || this.at("]") || this.at(",") ? undefined : this.expression();
    const start = bound();
    if (!this.accept(":")) return start ?? refuse(`'${this.token.text}' is not supported here`, this.token);
    const stop = bound();
    return { kind: "slice", start, stop, step: this.accept(":") ? bound() : undefined, position };
  }

  private call(callee: Expression): Expression {
    const args: Expression[] = [];
    const keywords: { name: string | undefined; value: Expression }[] = [];
    this.listUntil(")", () => {
      if (this.accept("**")) {
        keywords.push({ name: undefined, value: this.expression() });
        return;
      }
      const first = this.token;
      const value = this.enclosedElement();
      if (this.at("for")) args.push(this.comprehension("generator", value));
      else if (value.kind === "name" && first.kind === "name" && this.accept("=")) {
        if (keywords.some(({ name }) => name === first.text)) refuse(`keyword argument repeated: ${first.text}`, value);
        keywords.push({ name: first.text, value: this.expression() });
      } else if (keywords.length) refuse("positional argument follows keyword argument", value);
      else args.push(value);
    });
    return { kind: "call", callee, args, keywords, position: callee.position };
  }

  private atom(): Expression {
    const token = this.take();
    const { position } = token;
    switch (token.kind) {
      case "int":
        return { kind: "int", value: token.value, text: token.text.replaceAll("_", ""), position };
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
        if (!KEYWORDS.has(token.text)) {
          this.index--;
          return { kind: "name", name: this.name(), position };
        }
        break;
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
    const value = this.at("for") ? this.comprehension("generator", inner) : inner;
    this.expect(")");
    return value;
  }

  private collection(kind: "list" | "set", close: string, position: PythonPosition): Expression {
    if (this.accept(close)) return { kind, elements: [], position };
    const first = this.enclosedElement();
    if (this.at("for")) {
      const all = this.comprehension(kind, first);
      this.expect(close);
      return { ...all, position };
    }
    if (!this.at(close)) this.expect(",");
    return { kind, elements: [first, ...this.listUntil(close, () => this.enclosedElement())], position };
  }

  /** A dict or a set, behind the brace. */
  private braces(position: PythonPosition): Expression {
    const entries: DictEntry[] = [];
    while (!this.accept("}")) {
      const isSpread = this.accept("**");
      const key = this.expression();
      if (isSpread) entries.push({ key: undefined, value: key });
      else if (this.accept(":")) entries.push({ key, value: this.expression() });
      else {
        const more = this.accept(",") ? this.listUntil("}", () => this.expression()) : undefined;
        const set: Expression = more
          ? { kind: "set", elements: [key, ...more], position }
          : this.at("for")
            ? this.comprehension("set", key)
            : { kind: "set", elements: [key], position };
        if (!more) this.expect("}");
        return set;
      }
      if (this.at("for")) {
        const all = this.comprehension("dict", entries[0]!.value, key);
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
    key?: Expression,
  ): ExpressionOf<"comprehension"> {
    const clauses: ComprehensionClause[] = [];
    while (this.accept("for")) {
      const target = this.targets();
      this.expect("in");
      const iterable = this.disjunction();
      const conditions: Expression[] = [];
      while (this.accept("if")) conditions.push(this.named(() => this.disjunction()));
      clauses.push({ target, iterable, conditions });
    }
    return { kind: "comprehension", result, key, element, clauses, position: element.position };
  }

  /** A string literal with those that follow it directly. */
  private text(first: Extract<Token, { kind: "bytes" | "str" | "format" }>): Expression {
    const { position } = first;
    const mixed = "cannot mix bytes and nonbytes literals";
    if (first.kind === "bytes") {
      let { value } = first;
      while (this.token.kind === "bytes") {
        value += this.token.value;
        this.take();
      }
      if (this.atA("str") || this.atA("format")) refuse(mixed, this.token);
      return { kind: "bytes", value, position };
    }
    const parts: Expression[] = partsOf(first, this.privateClass);
    for (let { token } = this; token.kind === "str" || token.kind === "format"; { token } = this) {
      parts.push(...partsOf(token, this.privateClass));
      this.take();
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
}

function partsOf(token: Extract<Token, { kind: "str" | "format" }>, privateClass?: string): Expression[] {
  const { position } = token;
  return token.kind === "str"
    ? [{ kind: "str", value: token.value, position }]
    : formatParts(token.source, token.raw, token.inside, (field, at) => parsed(field, at, privateClass));
}

/** The texts and values of an f-string or of a format inside of one; `valueIn`: what the text between braces stands for. */
export function formatParts(
  source: string,
  raw: boolean,
  position: PythonPosition,
  valueIn: (field: string, position: PythonPosition) => Expression = parsed,
): Expression[] {
  const parts: Expression[] = [];
  const text = (value: string): unknown =>
    value && parts.push({ kind: "str", value: raw ? value : unescaped(value, position), position });
  const positionOf = (at: number): PythonPosition => behind(position, source.slice(0, at));
  let start = 0;
  for (let at = 0; at < source.length; at++) {
    const char = source[at]!;
    if (char !== "{" && char !== "}") continue;
    if (source[at + 1] === char) {
      text(source.slice(start, ++at));
      start = at + 1;
      continue;
    }
    if (char === "}") refuse("f-string: single '}' is not allowed", { position });
    text(source.slice(start, at));
    const value = endOf(source, at + 1, position, "!:}");
    const colon = source[value] === "!" ? endOf(source, value + 1, position, ":}") : value;
    const end = source[colon] === ":" ? endOf(source, colon + 1, position, "}") : colon;
    const spec = source.slice(colon + 1, end);
    // `{x=}` writes the code of the value too.
    const [, shown, code] = /^((.*[^=!<>])=\s*)$/s.exec(source.slice(at + 1, value)) ?? [];
    if (shown) text(shown);
    const conversion = colon > value ? source.slice(value + 1, colon) : shown && !spec ? "r" : undefined;
    const inside = valueIn(code ?? source.slice(at + 1, value), positionOf(at + 1));
    parts.push(
      conversion || spec
        ? {
            kind: "formatted",
            value: inside,
            conversion,
            spec: { kind: "format", parts: formatParts(spec, raw, positionOf(colon + 1), valueIn), position },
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

/** Where the first of `ends` stands outside of brackets and strings. */
function endOf(source: string, from: number, position: PythonPosition, ends: string): number {
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    const char = source[at]!;
    if (!depth && ends.includes(char) && source.slice(at, at + 2) !== "!=") return at;
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    else if (char === "'" || char === '"') {
      at = source.indexOf(char, at + 1);
      if (at < 0) break;
    }
  }
  return refuse("f-string: expecting '}'", { position });
}

/** The value between the braces of an f-string, whose text starts at `position`. */
function parsed(source: string, position: PythonPosition, privateClass?: string): Expression {
  const start = behind(position, /^\s*/.exec(source)![0]);
  const moved = ({ line, column }: PythonPosition): PythonPosition =>
    line > 1 ? { line: start.line + line - 1, column } : { line: start.line, column: start.column + column - 1 };
  const tokens = tokenize(source.trim()).map((token) => ({ ...token, position: moved(token.position) }));
  return new ExpressionParser(tokens, privateClass).whole();
}
