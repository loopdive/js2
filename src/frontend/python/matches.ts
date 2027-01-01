// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `match` as the tests and assignments that it stands for, before types are known. Each case is a block that the code
 * leaves where a test fails, and the block around all of them is left behind the body of the case that fits. So each
 * case stands in the program once, and what a failed test tells about a type holds for the next one.
 */
import { refuse } from "./diagnostics.js";
import { localNames, mentions, renamed } from "./names.js";
import type {
  Expression,
  ExpressionOf,
  MatchCase,
  Node,
  Pattern,
  PatternOf,
  Statement,
  StatementOf,
} from "./syntax.js";

/** The types of a pattern with brackets or braces. No program can write these names. */
export const SEQUENCE = "<sequence>";
export const MAPPING = "<mapping>";

/** What the class pattern `C(x)` reads for its argument `index` (`ClassDefinition.matched`). */
export const ARGUMENT = (index: number): string => `<argument ${index}>`;
export const argumentIndex = (attribute: string): number | undefined => {
  const index = /^<argument (\d+)>$/.exec(attribute)?.[1];
  return index === undefined ? undefined : Number(index);
};

/** The classes whose one argument is the value itself. */
const SELVES: ReadonlySet<string> = new Set("bool bytes dict float frozenset int list set str tuple".split(" "));

/** `statements` without `match`. */
export function withoutMatches(statements: readonly Statement[]): readonly Statement[] {
  const own = localNames(statements);
  // A method stands in the class twice and has to stay one object.
  const known = new Map<object, unknown>();
  const changed = (part: unknown): unknown => {
    if (typeof part !== "object" || part === null) return part;
    if (Array.isArray(part)) return part.flatMap((each: unknown) => changed(isMatch(each) ? codeOf(each) : each));
    const found = known.get(part);
    if (found) return found;
    const scoped = (part as Statement).kind === "function" ? ownCaptures(part as Statement) : part;
    const made = Object.fromEntries(Object.entries(scoped).map(([key, value]) => [key, changed(value)]));
    known.set(part, made);
    return made;
  };
  const codeOf = (statement: StatementOf<"match">): readonly Statement[] => new MatchCode(statement, own).code();
  return hasMatch(statements) ? (changed(ownCaptures(statements)) as readonly Statement[]) : statements;
}

const isMatch = (part: unknown): part is StatementOf<"match"> =>
  typeof part === "object" && part !== null && (part as Statement).kind === "match";

const hasMatch = (part: unknown): boolean =>
  typeof part === "object" && part !== null && (isMatch(part) || Object.values(part).some(hasMatch));

/** `scope`, where a name that only cases use that capture it is another variable in each: it can have another type there. */
function ownCaptures<T extends object>(scope: T): T {
  const cases = casesIn(scope);
  const names = new Map<MatchCase, Map<string, string>>();
  for (const name of new Set(cases.flatMap((each) => each.names))) {
    const capturing = new Set<unknown>(cases.filter((each) => each.names.includes(name)));
    const isShared = capturing.size < 2 || mentions(scope, name, capturing);
    if (isShared) continue;
    for (const each of cases.filter((one) => capturing.has(one))) {
      const { line, column } = each.position;
      const own = names.get(each) ?? new Map<string, string>();
      names.set(each, own.set(name, `${name} of the case ${line}:${column}`));
    }
  }
  const changed = (part: unknown): unknown => {
    if (typeof part !== "object" || part === null) return part;
    if (Array.isArray(part)) return part.map(changed);
    const inside = Object.fromEntries(Object.entries(part).map(([key, value]) => [key, changed(value)]));
    const own = names.get(part as MatchCase);
    return own ? renamedCase(inside as unknown as MatchCase, own) : inside;
  };
  return names.size ? (changed(scope) as T) : scope;
}

function casesIn(part: unknown): readonly MatchCase[] {
  if (typeof part !== "object" || part === null) return [];
  return [...(isMatch(part) ? part.cases : []), ...Object.values(part).flatMap(casesIn)];
}

function renamedCase(given: MatchCase, names: ReadonlyMap<string, string>): MatchCase {
  const body = renamed(given.body, names);
  const guard = renamed(given.guard, names);
  // A `lambda` or an `except` has the name for itself.
  if ([...names.keys()].some((name) => mentions([body, guard], name))) return given;
  const captures = (pattern: unknown): unknown => {
    if (typeof pattern !== "object" || pattern === null) return pattern;
    if (Array.isArray(pattern)) return pattern.map(captures);
    const inside = Object.fromEntries(Object.entries(pattern).map(([key, value]) => [key, captures(value)]));
    const { form, name, rest } = pattern as { form?: Pattern["form"]; name?: string; rest?: string };
    if (form === "capture" || form === "as") return { ...inside, name: names.get(name!) ?? name };
    return form === "mapping" && rest ? { ...inside, rest: names.get(rest) ?? rest } : inside;
  };
  return { ...given, body, guard, pattern: captures(given.pattern) as Pattern };
}

/** The code that tests one case or one alternative; where a test fails, it leaves the block `failed`. */
interface Case {
  readonly failed: string;
  readonly code: Statement[];
  /** What the names of the pattern get once all of it fits: the variables that hold the parts. */
  readonly captured: Map<string, string>;
}

class MatchCode {
  private count = 0;

  constructor(
    private readonly statement: StatementOf<"match">,
    /** The names that the module defines. */
    private readonly own: ReadonlySet<string>,
  ) {}

  code(): readonly Statement[] {
    const { subject, cases, position } = this.statement;
    const code: Statement[] = [];
    // What a case tells about the type of a variable holds for its name, unless a case that fails can change it.
    const isKept = subject.kind === "name" && !cases.some(({ names, guard }) => guard && names.includes(subject.name));
    const value = isKept ? subject.name : this.assigned(code, subject);
    const done = this.fresh("match");
    const body = cases.flatMap((each) => {
      const own: Case = { failed: this.fresh("case"), code: [], captured: new Map() };
      this.test(each.pattern, value, own);
      for (const [name, held] of own.captured) own.code.push(assign(name, held, each));
      if (each.guard) this.require(own, each.guard);
      return block(own.failed, [...own.code, ...each.body, leave(done, each)], each);
    });
    code.push(...block(done, body, { position }));
    return code;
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
        this.require(own, equals(subject, pattern.value));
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
      const tests = alternatives.map((each) => equals(subject, each.value));
      this.require(
        own,
        tests.reduce((left, right) => ({ kind: "or", left, right, position })),
      );
      return;
    }
    if (alternatives.every((each) => each.form === "class" && !each.args.length && !each.attributes.length)) {
      const elements = alternatives.map((each) => (each as PatternOf<"class">).type);
      this.require(own, isInstance(subject, { kind: "tuple", elements, position }));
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
    this.require(own, isInstance(subject, named(SEQUENCE, pattern)));
    const least = star === undefined ? items.length : items.length - 1;
    const length = call("len", [subject], pattern);
    if (star === undefined || least) {
      const operators = [star === undefined ? "==" : ">="] as const;
      this.require(own, { kind: "comparison", operators, operands: [length, number(least)], position });
    }
    items.forEach((item, index) => {
      if (item.form === "capture" && item.name === "_") return;
      const isBehind = star !== undefined && index > star;
      const place = number(isBehind ? index - items.length : index);
      if (index !== star) return this.part(item, { kind: "index", object: subject, index: place, position }, own);
      const stop = index === items.length - 1 ? undefined : number(index + 1 - items.length);
      const slice: Expression = { kind: "slice", start: place, stop, step: undefined, position };
      this.part(item, call("list", [{ kind: "index", object: subject, index: slice, position }], item), own);
    });
  }

  private mapping({ entries, rest, position }: PatternOf<"mapping">, subject: Expression, own: Case): void {
    this.require(own, isInstance(subject, named(MAPPING, { position })));
    const isIn = (operator: "in" | "not in", key: Expression, all: Expression): Expression => ({
      kind: "comparison",
      operators: [operator],
      operands: [key, all],
      position,
    });
    for (const { key } of entries) this.require(own, isIn("in", key, subject));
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
          conditions: entries.map((each) => ({
            kind: "comparison",
            operators: ["!="],
            operands: [key!, each.key],
            position,
          })),
        },
      ],
      position,
    };
    own.captured.set(rest, this.assigned(own.code, others));
  }

  private instance({ type, args, attributes, position }: PatternOf<"class">, value: string, own: Case): void {
    const subject = named(value, { position });
    this.require(own, isInstance(subject, type));
    const [first, ...more] = args;
    if (first && type.kind === "name" && SELVES.has(type.name) && !this.own.has(type.name)) {
      if (more.length) refuse(`${type.name}() accepts 1 positional sub-pattern (${args.length} given)`, type);
      this.test(first, value, own);
    } else args.forEach((each, index) => this.part(each, attribute(subject, ARGUMENT(index)), own));
    for (const { name, pattern } of attributes) this.part(pattern, attribute(subject, name), own);
  }
}

const named = (name: string, { position }: Node): ExpressionOf<"name"> => ({ kind: "name", name, position });
const attribute = (object: Expression, name: string): Expression => ({
  kind: "attribute",
  object,
  name,
  position: object.position,
});
const call = (name: string, args: readonly Expression[], at: Node): Expression => ({
  kind: "call",
  callee: named(name, at),
  args,
  keywords: [],
  position: at.position,
});
const isInstance = (value: Expression, type: Expression): Expression => call("isinstance", [value, type], value);

/** None only fits itself, and so do True and False, which equal numbers, too. */
function equals(left: Expression, right: Expression): Expression {
  const { position } = right;
  const operators = [right.kind === "none" ? "is" : "=="] as const;
  const test: Expression = { kind: "comparison", operators, operands: [left, right], position };
  if (right.kind !== "bool") return test;
  return { kind: "and", left: isInstance(left, named("bool", right)), right: test, position };
}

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
