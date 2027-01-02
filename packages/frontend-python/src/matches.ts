// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `match` as the tests and assignments that it stands for, before types are known. Each case is a block that the code
 * leaves where a test fails, and the block around all of them is left behind the body of the case that fits. So each
 * case stands in the program once, and what a failed test tells about a type holds for the next one.
 */
import { refuse } from "./diagnostics.js";
import { casesIn, isMatch, withOwnCaptures } from "./match-captures.js";
import { changedParts, declaredNames, expressionsIn, localNames } from "./names.js";
import { MAPPING, SEQUENCE } from "./syntax.js";
import type { Expression, ExpressionOf, Node, Pattern, PatternOf, Statement, StatementOf } from "./syntax.js";

/** The classes whose one argument is the value itself. */
const SELVES: ReadonlySet<string> = new Set("bool bytes dict float frozenset int list set str tuple".split(" "));

/** `statements` without `match`. */
export function withoutMatches(statements: readonly Statement[]): readonly Statement[] {
  if (!casesIn(statements).length) return statements;
  const names: OuterNames = {
    module: localNames(statements),
    declared: new Set(declaredNames(statements)),
  };
  return changedParts(withOwnCaptures(statements), (part) =>
    Array.isArray(part) ? part.flatMap((each) => (isMatch(each) ? new MatchCode(each, names).code() : each)) : part,
  );
}

/** The code that tests one case or one alternative; where a test fails, it leaves the block `failed`. */
interface Case {
  readonly failed: string;
  readonly code: Statement[];
  /** What the names of the pattern get once all of it fits: the variables that hold the parts. */
  readonly captured: Map<string, string>;
}

interface OuterNames {
  /** What the module defines. */
  readonly module: ReadonlySet<string>;
  /** What a function can change outside of itself. */
  readonly declared: ReadonlySet<string>;
}

class MatchCode {
  private count = 0;

  constructor(
    private readonly statement: StatementOf<"match">,
    private readonly names: OuterNames,
  ) {}

  code(): readonly Statement[] {
    const { subject, cases, position } = this.statement;
    const code: Statement[] = [];
    // What a case tells about the type of a variable holds for its name, unless other code can change it meanwhile.
    const value =
      subject.kind === "name" && !this.canChange(subject.name) ? subject.name : this.assigned(code, subject);
    const done = this.fresh("match");
    const body = cases.flatMap((each) => {
      const own: Case = { failed: this.fresh("case"), code: [], captured: new Map() };
      this.test(each.pattern, value, own);
      // The variable `value` can be one of the names.
      const captured = [...own.captured].sort(
        ([, left], [, right]) => Number(right === value) - Number(left === value),
      );
      for (const [name, held] of captured) own.code.push(assign(name, held, each));
      if (each.guard) this.require(own, each.guard);
      return block(own.failed, [...own.code, ...each.body, leave(done, each)], each);
    });
    code.push(...block(done, body, { position }));
    return code;
  }

  /** Whether a test, a guard or a case whose guard fails can give the variable `name` another value. */
  private canChange(name: string): boolean {
    if (this.names.declared.has(name)) return true;
    return this.statement.cases.some(
      ({ names, guard }) =>
        guard && (names.includes(name) || expressionsIn(guard, "named").some(({ target }) => target.name === name)),
    );
  }

  /** A call of the built-in function `name`. */
  private call(name: string, args: readonly Expression[], at: Node): Expression {
    if (this.names.module.has(name))
      refuse(`a pattern that needs '${name}' is not supported where the program defines that name`, at);
    return { kind: "call", callee: named(name, at), args, keywords: [], position: at.position };
  }

  private isInstance(value: Expression, type: Expression): Expression {
    return this.call("isinstance", [value, type], value);
  }

  /** None only fits itself, and so do True and False, which equal numbers, too. */
  private equals(left: Expression, right: Expression): Expression {
    const test = comparison(left, right.kind === "none" ? "is" : "==", right);
    if (right.kind !== "bool") return test;
    return { kind: "and", left: this.isInstance(left, named("bool", right)), right: test, position: right.position };
  }

  private fresh(what: string): string {
    const { line, column } = this.statement.position;
    this.count += 1;
    return `${what} ${line}:${column}:${this.count}`;
  }

  /** The name of a new variable with `value`. */
  private assigned(code: Statement[], value: Expression): string {
    const name = this.fresh("part");
    code.push({ kind: "assign", target: named(name, value), annotation: undefined, value, position: value.position });
    return name;
  }

  private require({ code, failed }: Case, condition: Expression): void {
    const { position } = condition;
    const fails: Expression = { kind: "not", operand: condition, position };
    code.push({ kind: "if", condition: fails, then: [leave(failed, condition)], otherwise: [], position });
  }

  /** Test whether the variable `value` fits `pattern`. */
  private test(pattern: Pattern, value: string, own: Case): void {
    const subject = named(value, pattern);
    switch (pattern.form) {
      case "capture":
        if (pattern.name !== "_") own.captured.set(pattern.name, value);
        return;
      case "as":
        this.test(pattern.pattern, value, own);
        own.captured.set(pattern.name, value);
        return;
      case "value":
        this.require(own, this.equals(subject, pattern.value));
        return;
      case "or":
        this.alternatives(pattern, value, own);
        return;
      case "sequence":
        this.sequence(pattern, subject, own);
        return;
      case "mapping":
        this.mapping(pattern, subject, own);
        return;
      case "class":
        this.instance(pattern, value, own);
    }
  }

  private part(pattern: Pattern, value: Expression, own: Case): void {
    this.test(pattern, this.assigned(own.code, value), own);
  }

  private alternatives(pattern: PatternOf<"or">, value: string, own: Case): void {
    const { alternatives, position } = pattern;
    const subject = named(value, pattern);
    if (alternatives.every((each) => each.form === "value")) {
      const tests = alternatives.map((each) => this.equals(subject, each.value));
      this.require(
        own,
        tests.reduce((left, right) => ({ kind: "or", left, right, position })),
      );
      return;
    }
    if (alternatives.every((each) => each.form === "class" && !each.args.length && !each.attributes.length)) {
      const elements = alternatives.map((each) => (each as PatternOf<"class">).type);
      this.require(own, this.isInstance(subject, { kind: "tuple", elements, position }));
      return;
    }
    const fits = this.fresh("fits");
    const held = new Map<string, string>();
    const code = alternatives.flatMap((each, index) => {
      const isLast = index === alternatives.length - 1;
      const inner: Case = { failed: isLast ? own.failed : this.fresh("or"), code: [], captured: new Map() };
      this.test(each, value, inner);
      for (const [name, part] of inner.captured) {
        if (!held.has(name)) held.set(name, this.fresh("part"));
        inner.code.push(assign(held.get(name)!, part, each));
      }
      return isLast ? inner.code : block(inner.failed, [...inner.code, leave(fits, each)], each);
    });
    own.code.push(...block(fits, code, pattern));
    for (const [name, part] of held) own.captured.set(name, part);
  }

  private sequence(pattern: PatternOf<"sequence">, subject: Expression, own: Case): void {
    const { items, star, position } = pattern;
    const number = (value: number): Expression => {
      const operand: Expression = { kind: "int", value: Math.abs(value), position };
      return value < 0 ? { kind: "negate", operand, position } : operand;
    };
    this.require(own, this.isInstance(subject, named(SEQUENCE, pattern)));
    const least = star === undefined ? items.length : items.length - 1;
    const length = this.call("len", [subject], pattern);
    if (star === undefined || least) {
      this.require(own, comparison(length, star === undefined ? "==" : ">=", number(least)));
    }
    items.forEach((item, index) => {
      if (item.form === "capture" && item.name === "_") return;
      const isBehind = star !== undefined && index > star;
      const place = number(isBehind ? index - items.length : index);
      if (index !== star) return this.part(item, { kind: "index", object: subject, index: place, position }, own);
      const stop = index === items.length - 1 ? undefined : number(index + 1 - items.length);
      const slice: Expression = { kind: "slice", start: place, stop, step: undefined, position };
      this.part(item, this.call("list", [{ kind: "index", object: subject, index: slice, position }], item), own);
    });
  }

  private mapping({ entries, rest, position }: PatternOf<"mapping">, subject: Expression, own: Case): void {
    this.require(own, this.isInstance(subject, named(MAPPING, { position })));
    for (const { key } of entries) this.require(own, comparison(key, "in", subject));
    for (const { key, pattern } of entries)
      this.part(pattern, { kind: "index", object: subject, index: key, position }, own);
    if (!rest) return;
    const [key, value] = [this.fresh("key"), this.fresh("value")].map((name) => named(name, { position }));
    const items: Expression = { kind: "attribute", object: subject, name: "items", position };
    const others: Expression = {
      kind: "comprehension",
      result: "dict",
      key: key!,
      element: value!,
      clauses: [
        {
          target: { kind: "tuple", elements: [key!, value!], position },
          iterable: { kind: "call", callee: items, args: [], keywords: [], position },
          conditions: entries.map((each) => comparison(key!, "!=", each.key)),
        },
      ],
      position,
    };
    own.captured.set(rest, this.assigned(own.code, others));
  }

  private instance({ type, args, attributes, position }: PatternOf<"class">, value: string, own: Case): void {
    const subject = named(value, { position });
    this.require(own, this.isInstance(subject, type));
    const [first, ...more] = args;
    const parts: (readonly [Pattern, string])[] = [];
    if (first && type.kind === "name" && SELVES.has(type.name) && !this.names.module.has(type.name)) {
      if (more.length) refuse(`${type.name}() accepts 1 positional sub-pattern (${args.length} given)`, type);
      parts.push([first, value]);
    } else args.forEach((each, index) => parts.push([each, this.assigned(own.code, argument(subject, index))]));
    for (const { name, pattern } of attributes)
      parts.push([pattern, this.assigned(own.code, attribute(subject, name))]);
    // Python reads all attributes before it looks at their values.
    for (const [pattern, part] of parts) this.test(pattern, part, own);
  }
}

const named = (name: string, { position }: Node): ExpressionOf<"name"> => ({ kind: "name", name, position });
const attribute = (object: Expression, name: string): Expression => ({
  kind: "attribute",
  object,
  name,
  position: object.position,
});
/** The field that the argument `index` of a class pattern stands for. */
const argument = (object: Expression, index: number): Expression => ({
  kind: "attribute",
  object,
  name: `argument ${index}`,
  argument: index,
  position: object.position,
});
const comparison = (left: Expression, operator: "==" | "!=" | ">=" | "is" | "in", right: Expression): Expression => ({
  kind: "comparison",
  operators: [operator],
  operands: [left, right],
  position: right.position,
});

const assign = (target: string, value: string, at: Node): Statement => ({
  kind: "assign",
  target: named(target, at),
  annotation: undefined,
  value: named(value, at),
  position: at.position,
});
const leave = (name: string, { position }: Node): Statement => ({ kind: "leave", name, position });

/** `body`, which `leave` can leave at any place. */
function block(name: string, body: readonly Statement[], { position }: Node): readonly Statement[] {
  const last = body.at(-1);
  // Its end is where a `leave` goes that stands there.
  const code = last?.kind === "leave" && last.name === name ? body.slice(0, -1) : body;
  return [{ kind: "block", name, body: code, position }];
}
