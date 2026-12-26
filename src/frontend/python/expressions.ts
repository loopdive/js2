// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions, by precedence climbing over the tokens. */
import { type PythonPosition, refuse } from "./diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Expression } from "./syntax.js";
import { type Token, tokenize, unescaped } from "./tokens.js";

/** The loosest first. `**` binds tighter than a sign on its left and is read by itself. */
const ARITHMETIC: readonly ReadonlySet<string>[] = [new Set(["+", "-"]), new Set(["*", "/", "//", "%"])];
const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">=", "is"]);
/** What engines let one instruction take off the stack. */
const MAX_ELEMENTS = 10_000;
const KEYWORDS: ReadonlySet<string> = new Set(
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None".split(
    " ",
  ),
);

export class ExpressionParser {
  private index = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  protected get token(): Token {
    return this.tokens[this.index]!;
  }

  /** The token taken last. */
  protected get last(): Token {
    return this.tokens[this.index - 1]!;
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

  protected accept(text: string): boolean {
    const found = this.at(text);
    if (found) this.index++;
    return found;
  }

  protected expect(text: string): void {
    if (!this.accept(text)) refuse(`expected '${text}' but found '${this.token.text}'`, this.token);
  }

  protected name(): string {
    const token = this.take();
    if (token.kind !== "name" || KEYWORDS.has(token.text)) refuse(`expected a name but found '${token.text}'`, token);
    // Inside of a class such a name stands for another one.
    if (/^__.*(?<!__)$/.test(token.text)) refuse("names with two underscores in front are not supported", token);
    return token.text;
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

  /** The expression that is all there is. */
  whole(): Expression {
    const value = this.expression();
    if (!this.atA("newline")) refuse(`'${this.token.text}' in an f-string is not supported`, this.token);
    return value;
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
      operators.push((text === "is" && this.accept("not") ? "is not" : text) as ComparisonOperator);
      operands.push(this.arithmetic(0));
    }
    const { position } = operands[0]!;
    if (this.at("in") || this.at("not")) refuse(`the operator '${this.token.text}' is not supported`, this.token);
    return operators.length ? { kind: "comparison", operands, operators, position } : operands[0]!;
  }

  private arithmetic(level: number): Expression {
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
    if (this.accept("-")) return { kind: "negate", operand: this.sign(), position };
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
        const index = this.expression();
        if (this.at(":")) refuse("slices are not supported", this.token);
        this.expect("]");
        object = { kind: "index", object, index, position };
      } else return object;
    }
  }

  private call(callee: Expression): Expression {
    const args: Expression[] = [];
    const keywords: { name: string; value: Expression }[] = [];
    this.listUntil(")", () => {
      const value = this.expression();
      if (value.kind === "name" && this.accept("=")) {
        if (keywords.some(({ name }) => name === value.name)) refuse(`keyword argument repeated: ${value.name}`, value);
        keywords.push({ name: value.name, value: this.expression() });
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
      case "float":
        return { kind: token.kind, value: token.value, position };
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
        if (token.text === "[") {
          const elements = this.listUntil("]", () => this.expression());
          if (elements.length > MAX_ELEMENTS)
            refuse(`a list of more than ${MAX_ELEMENTS} elements is not supported`, { position });
          return { kind: "list", elements, position };
        }
        if (token.text === "(") {
          const inner = this.expression();
          if (this.at(",")) refuse("tuples are not supported", this.token);
          this.expect(")");
          return inner;
        }
    }
    return refuse(`'${token.text}' is not supported here`, token);
  }

  /** A string literal with those that follow it directly. */
  private text(first: Extract<Token, { kind: "str" | "format" }>): Expression {
    const { position } = first;
    const parts: Expression[] = partsOf(first);
    for (let { token } = this; token.kind === "str" || token.kind === "format"; { token } = this) {
      parts.push(...partsOf(token));
      this.take();
    }
    return parts.every((part) => part.kind === "str")
      ? {
          kind: "str",
          value: parts.map((part) => part.value).join(""),
          position,
        }
      : { kind: "format", parts, position };
  }
}

function partsOf(token: Extract<Token, { kind: "str" | "format" }>): Expression[] {
  const { position } = token;
  if (token.kind === "str") return [{ kind: "str", value: token.value, position }];
  // Without a conversion, a format or a text with braces inside, a value ends at the first brace.
  return [...token.source.matchAll(/\{\{|\}\}|\{([^{}]*)\}|[{}]|[^{}]+/g)].map(([text, value]): Expression => {
    if (value !== undefined) return formatted(value, position);
    if (text === "{" || text === "}") refuse("this f-string is not supported", token);
    const literal = text === "{{" || text === "}}" ? text[0]! : text;
    return {
      kind: "str",
      value: token.raw ? literal : unescaped(literal, position),
      position,
    };
  });
}

/** The value between the braces of an f-string, at the position of the string. */
function formatted(source: string, position: PythonPosition): Expression {
  return new ExpressionParser(tokenize(source.trim()).map((token) => ({ ...token, position }))).whole();
}
