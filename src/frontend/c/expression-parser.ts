// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the expressions of C. What a type looks like is added by `declaration-parser.ts`. */
import { constantOf } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { bytesOf, characterOf, numberOf } from "./literals.js";
import { Scope } from "./scope.js";
import type { ArithmeticOperator, BinaryOperator, Expression, Node } from "./syntax.js";
import type { Token } from "./tokens.js";
import { CHAR, type CType } from "./types.js";

/** How strongly an operator binds; those with a higher number are calculated first. */
const STRENGTH: Readonly<Record<string, number>> = {
  "||": 1,
  "&&": 2,
  "|": 3,
  "^": 4,
  "&": 5,
  "==": 6,
  "!=": 6,
  "<": 7,
  "<=": 7,
  ">": 7,
  ">=": 7,
  "<<": 8,
  ">>": 8,
  "+": 9,
  "-": 9,
  "*": 10,
  "/": 10,
  "%": 10,
};
const ASSIGNMENT = /^(?:[-+*\/%&|^]|<<|>>)?=$/;
type UnaryOperator = Extract<Expression, { kind: "unary" }>["operator"];
const UNARY: ReadonlySet<string> = new Set<UnaryOperator>(["-", "+", "!", "~", "*", "&"]);

export class ExpressionParser {
  protected at = 0;
  protected scope = new Scope();
  private readonly end: Token;

  constructor(
    private readonly tokens: readonly Token[],
    before: Pick<Token, "position">,
  ) {
    const { position } = tokens.at(-1) ?? before;
    this.end = { kind: "end", text: "the end of the file", position, startsLine: true, spaced: true };
  }

  protected get next(): Token {
    return this.ahead(0);
  }

  protected ahead(count: number): Token {
    return this.tokens[this.at + count] ?? this.end;
  }

  protected is(text: string, token = this.next): boolean {
    return token.text === text && (token.kind === "sign" || token.kind === "name");
  }

  protected take(): Token {
    const { next } = this;
    this.at++;
    return next;
  }

  /** Takes the next token if it is `text`. */
  protected accept(text: string): boolean {
    if (!this.is(text)) return false;
    this.at++;
    return true;
  }

  protected expect(text: string): Token {
    if (!this.is(text)) refuse(`expected ${text}, found ${this.next.text}`, this.next);
    return this.take();
  }

  protected name(): Token {
    if (this.next.kind !== "name") refuse(`expected a name, found ${this.next.text}`, this.next);
    return this.take();
  }

  /** The items up to `close`, with commas between them. */
  protected list<T>(close: string, item: () => T): T[] {
    const items: T[] = [];
    while (!this.accept(close)) {
      items.push(item());
      if (!this.is(close)) this.expect(",");
    }
    return items;
  }

  /** A type in parentheses, such as that of a cast; undefined where an expression stands there. */
  protected typeInParentheses(): CType | undefined {
    return undefined;
  }

  protected constant(expression: Expression): number {
    const constant = constantOf(expression, ({ name }) => this.scope.constant(name));
    if (typeof constant?.value !== "bigint") refuse("this has to be a constant integer", expression);
    return Number(constant.value);
  }

  wholeExpression(): Expression {
    const value = this.expression();
    if (this.next !== this.end) refuse(`${this.next.text} is not expected here`, this.next);
    return value;
  }

  protected expression(): Expression {
    let left = this.assignment();
    while (this.is(",")) {
      const { position } = this.take();
      left = { kind: "binary", operator: ",", left, right: this.assignment(), position };
    }
    return left;
  }

  protected assignment(): Expression {
    const target = this.conditional();
    const { text, position, kind } = this.next;
    if (kind !== "sign" || !ASSIGNMENT.test(text)) return target;
    this.take();
    const operator = (text.slice(0, -1) || undefined) as ArithmeticOperator | undefined;
    return { kind: "assign", operator, target, value: this.assignment(), position };
  }

  protected conditional(): Expression {
    const condition = this.binary(1);
    if (!this.is("?")) return condition;
    const { position } = this.take();
    const then = this.expression();
    this.expect(":");
    return { kind: "conditional", condition, then, else: this.conditional(), position };
  }

  private binary(weakest: number): Expression {
    let left = this.unary();
    for (;;) {
      const { text, position, kind } = this.next;
      const strength = kind === "sign" && Object.hasOwn(STRENGTH, text) ? STRENGTH[text]! : 0;
      if (strength < weakest) return left;
      this.take();
      left = { kind: "binary", operator: text as BinaryOperator, left, right: this.binary(strength + 1), position };
    }
  }

  private unary(): Expression {
    const { text, position, kind } = this.next;
    if (this.is("sizeof")) return this.size();
    if (kind !== "sign") return this.postfix(this.primary());
    if (text === "++" || text === "--") {
      this.take();
      return { kind: "step", operator: text === "++" ? "+" : "-", before: false, target: this.unary(), position };
    }
    if (UNARY.has(text)) {
      this.take();
      return { kind: "unary", operator: text as UnaryOperator, value: this.unary(), position };
    }
    const type = this.typeInParentheses();
    return type ? { kind: "cast", type, value: this.unary(), position } : this.postfix(this.primary());
  }

  private size(): Expression {
    const { position } = this.take();
    const of = this.typeInParentheses() ?? this.unary();
    // A string is an array of characters.
    const isText = of.kind === "text";
    return { kind: "size", of: isText ? { kind: "array", of: CHAR, length: of.bytes.length } : of, position };
  }

  private postfix(value: Expression): Expression {
    for (;;) {
      const { text, position, kind } = this.next;
      const here: Node = { position };
      if (kind !== "sign") return value;
      if (this.accept("[")) {
        value = { kind: "index", base: value, index: this.expression(), ...here };
        this.expect("]");
      } else if (this.accept("(")) {
        value = { kind: "call", callee: value, arguments: this.list(")", () => this.assignment()), ...here };
      } else if (text === "." || text === "->") {
        this.take();
        value = { kind: "member", base: value, name: this.name().text, arrow: text === "->", ...here };
      } else if (text === "++" || text === "--") {
        this.take();
        value = { kind: "step", operator: text === "++" ? "+" : "-", before: true, target: value, ...here };
      } else return value;
    }
  }

  protected primary(): Expression {
    const token = this.take();
    const { position } = token;
    switch (token.kind) {
      case "number":
        return numberOf(token);
      case "character":
        return characterOf(token);
      case "text": {
        const bytes = bytesOf(token);
        while (this.next.kind === "text") bytes.push(...bytesOf(this.take()));
        return { kind: "text", bytes: Uint8Array.from([...bytes, 0]), position };
      }
      case "name": {
        const enumerator = this.scope.enumerator(token.text);
        return enumerator
          ? { kind: "number", ...enumerator, position }
          : { kind: "name", name: token.text, local: this.scope.local(token.text), position };
      }
    }
    if (token.text !== "(") refuse(`${token.text} is not expected here`, token);
    const value = this.expression();
    this.expect(")");
    return value;
  }
}

/** `before` is what the expression follows, for the place of an error. */
export const parseExpression = (tokens: readonly Token[], before: Token): Expression =>
  new ExpressionParser(tokens, before).wholeExpression();
