// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Structural pattern matching. Only the match header consumes a soft keyword speculatively. */
import { invalid } from "./diagnostics.js";
import { ExpressionParser } from "./expressions.js";
import type { Expression, MatchCase, Node, Pattern, Statement } from "./syntax.js";

export class PatternParser extends ExpressionParser {
  protected matchStatement(suite: () => readonly Statement[]): Statement | undefined {
    const { position } = this.token;
    const subject = this.either<Expression | undefined>(
      () => {
        this.expect("match");
        const value = this.values(() => this.element(() => this.named()), true);
        this.expect(":");
        if (!this.atA("newline")) invalid("expected a newline after match", this.token);
        return value;
      },
      () => undefined,
    );
    if (!subject) return;
    this.take();
    if (!this.atA("indent")) invalid("expected an indented block after match", this.token);
    this.take();
    const cases: MatchCase[] = [];
    let closed = false;
    do {
      const start = this.token;
      this.expect("case");
      if (closed) invalid("irrefutable pattern makes remaining patterns unreachable", start);
      const pattern = this.sequencePattern();
      if (!this.at("if") && !this.at(":")) invalid("invalid syntax in pattern", this.token);
      const names = new Set<string>();
      closed = bindings(pattern, names);
      const guard = this.accept("if") ? this.named() : undefined;
      closed &&= !guard;
      cases.push({ pattern, names: [...names], guard, body: suite(), position: start.position });
    } while (!this.atA("dedent"));
    this.take();
    return { kind: "match", subject, cases, position };
  }

  /** Parentheses group a single pattern. A comma or square brackets make a sequence. */
  private sequencePattern(close?: string): Pattern {
    const { position } = close ? this.last : this.token;
    const items: Pattern[] = [];
    let star: number | undefined;
    if (close && this.accept(close)) return { form: "sequence", items, position };
    for (;;) {
      if (this.accept("*")) {
        if (star !== undefined) invalid("multiple starred names in sequence pattern", this.last);
        star = items.length;
        items.push({ form: "capture", position: this.last.position, name: this.name() });
      } else items.push(this.pattern());
      if (!this.accept(",")) {
        if (close) this.expect(close);
        if (items.length === 1 && close !== "]") {
          if (star !== undefined) invalid("star pattern requires a sequence", items[0]!);
          return items[0]!;
        }
        break;
      }
      if (close ? this.accept(close) : this.at(":") || this.at("if")) break;
    }
    return { form: "sequence", items, star, position };
  }

  private pattern(): Pattern {
    const { position } = this.token;
    const alternatives = [this.closedPattern()];
    while (this.accept("|")) alternatives.push(this.closedPattern());
    const pattern: Pattern = alternatives.length === 1 ? alternatives[0]! : { form: "or", alternatives, position };
    if (!this.accept("as")) return pattern;
    return { form: "as", pattern, name: this.binding(), position };
  }

  private binding(): string {
    if (this.at("_")) invalid("cannot use '_' as a target", this.token);
    return this.name();
  }

  private closedPattern(): Pattern {
    const { position } = this.token;
    if (this.accept("(")) return this.sequencePattern(")");
    if (this.accept("[")) return this.sequencePattern("]");
    if (this.accept("{")) return this.mappingPattern({ position });
    const value = this.patternValue();
    if (value.kind === "name" || value.kind === "attribute") {
      if (this.accept("(")) return this.classPattern(value);
      if (value.kind === "name") return { form: "capture", name: value.name, position };
    }
    return { form: "value", value, position };
  }

  /** Literal, dotted value, or the bare name at the start of a class or capture pattern. */
  private patternValue(): Expression {
    const { position } = this.token;
    const negative = this.accept("-");
    if (!this.atA("name") && !this.atA("str") && !this.atA("bytes") && !this.numberToken())
      return invalid("expected a literal or value pattern", this.token);
    const operand = this.atom();
    const numeric = operand.kind === "int" || operand.kind === "float" || operand.kind === "imaginary";
    if (negative && !numeric) return invalid("expected a number after '-'", operand);
    let value: Expression = negative ? { kind: "negate", operand, position } : operand;
    if (operand.kind === "name") {
      while (this.accept(".")) value = { kind: "attribute", object: value, name: this.name(), position };
    } else if (numeric && (this.at("+") || this.at("-"))) {
      const operator = this.take().text as "+" | "-";
      if (operand.kind === "imaginary" || !this.atA("imaginary"))
        return invalid("expected a real and imaginary literal", this.token);
      value = { kind: "arithmetic", operator, left: value, right: this.atom(), position };
    }
    return value;
  }

  private numberToken(): boolean {
    return this.atA("int") || this.atA("float") || this.atA("imaginary");
  }

  private classPattern(type: Expression): Pattern {
    const args: Pattern[] = [];
    const attributes: { name: string; pattern: Pattern }[] = [];
    this.eachUntil(")", () => {
      if (this.atA("name") && this.following.text === "=") {
        const name = this.identifier();
        this.expect("=");
        if (attributes.some((a) => a.name === name))
          invalid(`attribute name repeated in class pattern: ${name}`, this.last);
        attributes.push({ name, pattern: this.pattern() });
      } else {
        if (attributes.length) invalid("positional patterns follow keyword patterns", this.token);
        args.push(this.pattern());
      }
    });
    return { form: "class", type, args, attributes, position: type.position };
  }

  private mappingPattern(at: Node): Pattern {
    const entries: { key: Expression; pattern: Pattern }[] = [];
    const literals = new Set<string>();
    let rest: string | undefined;
    this.eachUntil("}", () => {
      if (rest) invalid("mapping rest must be last", this.token);
      if (this.accept("**")) rest = this.binding();
      else {
        const key = this.patternValue();
        if (key.kind === "name") invalid("mapping pattern requires a literal or dotted key", key);
        const literal = literalKey(key);
        if (literal !== undefined) {
          if (literals.has(literal)) invalid("mapping pattern checks duplicate key", key);
          literals.add(literal);
        }
        if (!this.at(":")) invalid("expected a colon after a mapping key", this.token);
        this.expect(":");
        entries.push({ key, pattern: this.pattern() });
      }
    });
    return { form: "mapping", entries, rest, ...at };
  }
}

/** Literal keys share Python numeric equality, including zero imaginary components and signed zeros. */
function literalKey(expr: Expression): string | undefined {
  const number = (node: Expression): string => {
    const term = node.kind === "negate" ? node.operand : node;
    if (term.kind === "int" && term.text) return String(BigInt(term.text) * (node.kind === "negate" ? -1n : 1n));
    if (term.kind !== "imaginary" && term.kind !== "float" && term.kind !== "int" && term.kind !== "bool")
      return invalid("expected a numeric literal", term);
    const n = Number(term.value) * (node.kind === "negate" ? -1 : 1);
    return Number.isInteger(n) ? String(BigInt(n)) : String(n);
  };
  if (expr.kind === "attribute") return;
  if (expr.kind === "none") return "none";
  if (expr.kind === "str" || expr.kind === "bytes") return expr.kind + ":" + expr.value;
  if (expr.kind === "arithmetic") {
    const right = number(expr.right);
    return number(expr.left) + "," + (expr.operator === "-" && right !== "0" ? "-" : "") + right;
  }
  return (expr.kind === "negate" ? expr.operand : expr).kind === "imaginary"
    ? "0," + number(expr)
    : number(expr) + ",0";
}

/** Collect the names for the surrounding scope and reject an unreachable alternative before execution. */
function bindings(pattern: Pattern, names: Set<string>): boolean {
  const bind = (name: string) => {
    if (name === "_") return;
    if (names.has(name)) invalid(`multiple assignments to name '${name}' in pattern`, pattern);
    names.add(name);
  };
  const visit = (child: Pattern) => bindings(child, names);
  switch (pattern.form) {
    case "capture":
      bind(pattern.name);
      return true;
    case "as": {
      const all = visit(pattern.pattern);
      bind(pattern.name);
      return all;
    }
    case "or": {
      let first: Set<string> | undefined;
      let all = false;
      for (const alt of pattern.alternatives) {
        if (all) invalid("irrefutable pattern makes remaining alternatives unreachable", alt);
        const here = new Set(names);
        all = bindings(alt, here);
        if (first && (first.size !== here.size || [...first].some((name) => !here.has(name))))
          invalid("alternative patterns bind different names", alt);
        first ??= here;
      }
      for (const name of first!) names.add(name);
      return all;
    }
    case "sequence":
      pattern.items.forEach(visit);
      break;
    case "mapping":
      pattern.entries.forEach((e) => visit(e.pattern));
      if (pattern.rest) bind(pattern.rest);
      break;
    case "class":
      pattern.args.forEach(visit);
      pattern.attributes.forEach((e) => visit(e.pattern));
      break;
  }
  return false;
}
