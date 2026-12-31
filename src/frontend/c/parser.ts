// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads a C program: the statements, and the functions and variables outside of them. */
import { DeclarationParser, type Declarator, type Specifiers } from "./declaration-parser.js";
import { refuse } from "./diagnostics.js";
import { Scope } from "./scope.js";
import type { Expression, FunctionDefinition, Statement, SwitchClause, TranslationUnit, Variable } from "./syntax.js";
import type { Token } from "./tokens.js";

export function parseC(tokens: readonly Token[], file: string): TranslationUnit {
  return new Parser(tokens, { position: { file, line: 1, column: 1 } }).unit();
}

class Parser extends DeclarationParser {
  private readonly internal = new Set<string>();
  private readonly functions = new Map<string, FunctionDefinition>();
  private readonly globals = new Map<string, Variable>();

  unit(): TranslationUnit {
    while (this.next.kind !== "end") if (!this.accept(";")) this.external();
    return { internal: this.internal, functions: this.functions, variables: this.globals };
  }

  private external(): void {
    const specifiers = this.specifiers();
    if (this.accept(";")) return;
    const first = this.declarator(specifiers.type);
    if (first.type.kind === "function" && specifiers.storage !== "typedef") {
      if (specifiers.storage === "static") this.internal.add(first.name);
      if (this.is("{")) this.function(first, true);
      else this.prototypes(specifiers, first);
      return;
    }
    for (const variable of this.variables(specifiers, false, first)) {
      if (specifiers.storage === "static") this.internal.add(variable.name);
      this.global(variable);
    }
  }

  private prototypes({ type, storage }: Specifiers, first: Declarator): void {
    this.function(first, false);
    while (!this.accept(";")) {
      this.expect(",");
      const fn = this.declarator(type);
      if (storage === "static") this.internal.add(fn.name);
      this.function(fn, false);
    }
  }

  private function({ name, type, parameters, position }: Declarator, hasBody: boolean): void {
    if (type.kind !== "function") refuse("declare this apart from the function", { position });
    this.attribute();
    this.scope.define(name, "other");
    const known = this.functions.get(name);
    if (known?.body && hasBody) refuse(`${name} is defined twice`, { position });
    const body = hasBody ? this.inScope(() => this.body(parameters!)) : undefined;
    if (body || !known) this.functions.set(name, { name, type, parameters: parameters!, body, position });
  }

  private body(parameters: readonly Variable[]): Statement[] {
    for (const { name, local } of parameters) this.scope.define(name, "other", local);
    this.expect("{");
    return this.statementsUntil("}");
  }

  private global(variable: Variable): void {
    const known = this.globals.get(variable.name);
    if (known?.initializer && variable.initializer) refuse(`${variable.name} is defined twice`, variable);
    if (!known || variable.initializer || known.storage === "extern") this.globals.set(variable.name, variable);
  }

  private inScope<T>(read: () => T): T {
    const outer = this.scope;
    this.scope = new Scope(outer);
    const result = read();
    this.scope = outer;
    return result;
  }

  private statement(): Statement {
    const { position, text, kind } = this.next;
    if (kind === "sign") {
      if (this.accept("{"))
        return { kind: "block", statements: this.inScope(() => this.statementsUntil("}")), position };
      if (this.accept(";")) return { kind: "block", statements: [], position };
    }
    if (kind !== "name") return this.expressionStatement();
    switch (text) {
      case "if": {
        const condition = this.condition();
        const then = this.statement();
        return { kind: "if", condition, then, else: this.accept("else") ? this.statement() : undefined, position };
      }
      case "while":
        return { kind: "while", condition: this.condition(), body: this.statement(), position };
      case "do": {
        this.take();
        const body = this.statement();
        if (!this.is("while")) refuse(`expected while, found ${this.next.text}`, this.next);
        const condition = this.condition();
        this.expect(";");
        return { kind: "do", condition, body, position };
      }
      case "for":
        return this.inScope(() => this.forLoop());
      case "switch":
        return this.switch();
      case "return": {
        this.take();
        const value = this.is(";") ? undefined : this.expression();
        this.expect(";");
        return { kind: "return", value, position };
      }
      case "break":
      case "continue":
        this.take();
        this.expect(";");
        return { kind: text, position };
      case "goto": {
        this.take();
        const name = this.name().text;
        this.expect(";");
        return { kind: "goto", name, position };
      }
    }
    if (this.is(":", this.ahead(1))) {
      this.take();
      this.take();
      return { kind: "label", name: text, body: this.statement(), position };
    }
    if (!this.startsType()) return this.expressionStatement();
    return { kind: "declaration", variables: this.variables(this.specifiers(), true), position };
  }

  private expressionStatement(): Statement {
    const value = this.expression();
    this.expect(";");
    return { kind: "expression", value, position: value.position };
  }

  private statementsUntil(...ends: readonly string[]): Statement[] {
    const statements: Statement[] = [];
    while (!ends.some((end) => this.is(end))) {
      if (this.next.kind === "end") refuse(`${ends.at(-1)} is missing`, this.next);
      statements.push(this.statement());
    }
    if (ends.length === 1) this.take();
    return statements;
  }

  /** The word of the statement and the expression in parentheses behind it. */
  private condition(): Expression {
    this.take();
    this.expect("(");
    const value = this.expression();
    this.expect(")");
    return value;
  }

  private forLoop(): Statement {
    const { position } = this.take();
    this.expect("(");
    const first = this.accept(";") ? undefined : this.statement();
    const condition = this.is(";") ? undefined : this.expression();
    this.expect(";");
    const step = this.is(")") ? undefined : this.expression();
    this.expect(")");
    return { kind: "for", first, condition, step, body: this.statement(), position };
  }

  private switch(): Statement {
    const { position } = this.next;
    const value = this.condition();
    this.expect("{");
    const clauses: SwitchClause[] = [];
    this.inScope(() => {
      while (!this.accept("}")) {
        const isDefault = this.accept("default");
        if (!isDefault) this.expect("case");
        const test = isDefault ? undefined : this.constant(this.conditional());
        this.expect(":");
        clauses.push({ test, body: this.statementsUntil("case", "default", "}") });
      }
    });
    return { kind: "switch", value, clauses, position };
  }
}
