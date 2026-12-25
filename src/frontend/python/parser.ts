// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements. */
import { refuse } from "./diagnostics.js";
import { ExpressionParser } from "./expressions.js";
import type { ArithmeticOperator, Expression, FunctionDefinition, Parameter, Statement } from "./syntax.js";
import { tokenize } from "./tokens.js";

const AUGMENTED = /^(?:[-+*/%]|\*\*|\/\/)=$/;

class StatementParser extends ExpressionParser {
  /** What a statement that starts with this keyword goes on with. The other statements start with an expression. */
  private readonly keywords: Readonly<Record<string, (at: Pick<Statement, "position">) => Statement>> = {
    def: (at) => this.definition(at),
    if: (at) => this.conditional(at),
    while: (at) => ({
      kind: "while",
      condition: this.expression(),
      body: this.loopBody(),
      ...at,
    }),
    for: (at) => {
      const target = this.name();
      this.expect("in");
      return {
        kind: "for",
        target,
        iterable: this.expression(),
        body: this.loopBody(),
        ...at,
      };
    },
    return: (at) =>
      this.simple({
        kind: "return",
        value: this.endsLine() ? undefined : this.expression(),
        ...at,
      }),
    raise: (at) => this.simple({ kind: "raise", error: this.expression(), ...at }),
    global: (at) => {
      const names = [this.name()];
      while (this.accept(",")) names.push(this.name());
      return this.simple({ kind: "global", names, ...at });
    },
    import: (at) => this.simple({ kind: "import", module: this.name(), ...at }),
    break: (at) => this.simple({ kind: "break", ...at }),
    continue: (at) => this.simple({ kind: "continue", ...at }),
    pass: (at) => this.simple({ kind: "pass", ...at }),
  };

  program(): readonly Statement[] {
    const statements: Statement[] = [];
    while (!this.atA("end")) statements.push(this.statement());
    return statements;
  }

  private statement(): Statement {
    const { token } = this;
    const read = token.kind === "name" && Object.hasOwn(this.keywords, token.text) && this.keywords[token.text];
    if (!read) return this.simple(this.assignment());
    this.take();
    return read({ position: token.position });
  }

  private endsLine(): boolean {
    return this.atA("newline") || this.at(";");
  }

  /** `statement`, which has to be the last thing on its line or in front of a semicolon. */
  private simple(statement: Statement): Statement {
    const { token } = this;
    if (this.accept(";")) {
      if (this.atA("newline")) this.take();
    } else if (token.kind === "newline") this.take();
    else refuse(`'${token.text}' is not supported here`, token);
    return statement;
  }

  private assignment(): Statement {
    const target = this.expression();
    const { position } = target;
    const annotation = this.accept(":") ? this.expression() : undefined;
    const { token } = this;
    if (this.accept("=")) {
      const value = this.expression();
      if (this.at("=")) refuse("an assignment to several targets is not supported", this.token);
      return { kind: "assign", target, annotation, value, position };
    }
    if (annotation) refuse("a declaration without a value is not supported", target);
    if (token.kind !== "operator" || !AUGMENTED.test(token.text))
      return { kind: "expression", value: target, position };
    this.take();
    const operator = token.text.slice(0, -1) as ArithmeticOperator;
    return {
      kind: "augmented",
      target,
      operator,
      value: this.expression(),
      position,
    };
  }

  private block(): readonly Statement[] {
    this.expect(":");
    if (!this.atA("newline")) return this.line();
    this.take();
    const start = this.take();
    if (start.kind !== "indent") refuse("expected an indented block", start);
    const statements: Statement[] = [];
    while (!this.atA("dedent")) statements.push(this.statement());
    this.take();
    return statements;
  }

  /** The statements behind the colon of a block that stands on one line. */
  private line(): readonly Statement[] {
    const { line } = this.token.position;
    const statements: Statement[] = [];
    while (this.token.position.line === line && !this.atA("end") && !this.atA("dedent"))
      statements.push(this.statement());
    return statements;
  }

  private loopBody(): readonly Statement[] {
    const body = this.block();
    if (this.at("else")) refuse("'else' behind a loop is not supported", this.token);
    return body;
  }

  private conditional(at: Pick<Statement, "position">): Statement {
    const condition = this.expression();
    const then = this.block();
    const { position } = this.token;
    const otherwise = this.accept("elif") ? [this.conditional({ position })] : this.accept("else") ? this.block() : [];
    return { kind: "if", condition, then, otherwise, ...at };
  }

  private definition(at: Pick<Statement, "position">): FunctionDefinition {
    const name = this.name();
    this.expect("(");
    const parameters = this.listUntil(")", (): Parameter => {
      const { position } = this.token;
      const parameter = this.name();
      if (!this.accept(":")) refuse(`the parameter '${parameter}' needs a type`, { position });
      const annotation = this.expression();
      if (this.at("=")) refuse("default values are not supported", this.token);
      return { name: parameter, annotation, position };
    });
    const repeated = parameters.find((one, index) => parameters.findIndex((other) => other.name === one.name) < index);
    if (repeated) refuse(`duplicate argument '${repeated.name}' in function definition`, repeated);
    const returns: Expression | undefined = this.accept("->") ? this.expression() : undefined;
    return {
      kind: "function",
      name,
      parameters,
      returns,
      body: this.block(),
      ...at,
    };
  }
}

export const parsePython = (source: string): readonly Statement[] => new StatementParser(tokenize(source)).program();
