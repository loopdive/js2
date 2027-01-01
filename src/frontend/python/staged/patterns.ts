// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Match a single evaluated subject. Tentative captures never enter the heap until the pattern succeeds. */
import { refuse } from "../diagnostics.js";
import type { Node, Pattern, StatementOf } from "../syntax.js";
import { attributeIfAny, isInstanceOf } from "./attributes.js";
import { branched } from "./branches.js";
import { type Completion, joinCompletions } from "./completions.js";
import { enter, lookupName, keyName, missingKey } from "./dicts.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, truthOf } from "./expressions.js";
import { MAX_PASSES } from "./iteration.js";
import { itemOf } from "./items.js";
import { comparison, lengthOf, truth } from "./operators.js";
import type { Scope } from "./scope.js";
import { runStatements } from "./statements.js";
import { DictObject, int, isType, ListObject, type Scalar, type Value, typeName } from "./values.js";

type Form<K extends Pattern["form"]> = Extract<Pattern, { form: K }>;
type Captures = readonly (readonly [string, Value])[];
type Part = readonly [Pattern, Value | (() => Value)];
type Parts = readonly Part[];
type Next<T> = () => T;
type Branch<T> = (condition: Scalar, yes: Next<T>, no: Next<T>, site: Node) => T;
const add = (bindings: Captures, name: string, value: Value): Captures =>
  name === "_" ? bindings : [...bindings, [name, value]];

export function matcher<T>(run: Evaluator, scope: Scope, subject: Value, branch: Branch<T>) {
  function attempt(pattern: Pattern, value: Value, bindings: Captures, yes: (captures: Captures) => T, no: Next<T>): T {
    let parts: Parts | undefined;
    switch (pattern.form) {
      case "capture":
        return yes(add(bindings, pattern.name, value));
      case "as":
        return attempt(pattern.pattern, value, bindings, (b) => yes(add(b, pattern.name, value)), no);
      case "or": {
        const option = (i: number): T =>
          i === pattern.alternatives.length
            ? no()
            : attempt(pattern.alternatives[i]!, value, bindings, yes, () => option(i + 1));
        return option(0);
      }
      case "value": {
        const expected = evaluate(run, scope, pattern.value);
        const op = pattern.value.kind === "none" || pattern.value.kind === "bool" ? "is" : "==";
        return branch(
          truth(run, comparison(run, op, value, expected, pattern), pattern),
          () => yes(bindings),
          no,
          pattern,
        );
      }
      case "sequence":
        parts = sequence(run, value, pattern);
        break;
      case "mapping":
        parts = mapping(run, scope, value, pattern);
        break;
      case "class":
        parts = attributes(run, scope, value, pattern);
        break;
    }
    if (!parts) return no();
    const children = parts;
    function child(index: number, b: Captures): T {
      const pair = children[index];
      return pair
        ? attempt(pair[0], typeof pair[1] === "function" ? pair[1]() : pair[1], b, (more) => child(index + 1, more), no)
        : yes(b);
    }
    return child(0, bindings);
  }

  return (pattern: Pattern, yes: Next<T>, no: Next<T>) =>
    attempt(
      pattern,
      subject,
      [],
      (bindings) => {
        for (const [name, value] of bindings) scope.assign(run.heap, name, value);
        return yes();
      },
      no,
    );
}

export function runMatch(run: Evaluator, scope: Scope, at: StatementOf<"match">): Completion {
  const subject = evaluate(run, scope, at.subject);
  const branch: Branch<Completion> = (condition, yes, no, site) =>
    branched<Completion>(run, condition, yes, no, site, (joiner, left, right) =>
      joinCompletions(joiner, left, right, site),
    );
  const match = matcher(run, scope, subject, branch);
  function arm(index: number): Completion {
    const item = at.cases[index];
    if (!item) return undefined;
    const next = () => arm(index + 1);
    const body = () => runStatements(run, scope, item.body);
    const guard = item.guard;
    return match(item.pattern, guard ? () => branch(truthOf(run, scope, guard), body, next, guard) : body, next);
  }
  return arm(0);
}

/** CPython uses the first collection base in the MRO, including late ABC registration. */
function collectionKind(run: Evaluator, value: Value): "Mapping" | "Sequence" | undefined {
  if (value.kind !== "instance") return;
  const abc = run.modules.get("_collections_abc");
  const protocols = ["Mapping", "Sequence"] as const;
  for (const base of value.type.order) {
    if (base.builtin === run.builtins.get("dict")) return "Mapping";
    if (base.builtin === run.builtins.get("list") || base.builtin === run.builtins.get("tuple")) return "Sequence";
    if (abc?.kind !== "module") continue;
    for (const name of protocols) {
      const cls = abc.cells.get(name);
      if (cls?.kind !== "class") continue;
      if (base === cls) return name;
      const registry = cls.cells.get("_registered");
      if (registry?.kind === "list" && registry.known?.includes(base)) return name;
    }
  }
  return;
}

function sequence(run: Evaluator, subject: Value, pattern: Form<"sequence">): Parts | undefined {
  const value = subject.kind === "instance" && subject.tupleValue ? subject.tupleValue : subject;
  if (
    value.kind !== "list" &&
    value.kind !== "tuple" &&
    value.kind !== "range" &&
    value.kind !== "memoryview" &&
    collectionKind(run, value) !== "Sequence"
  )
    return;
  const { items, star } = pattern;
  if (star === 0 && items.length === 1 && items[0]?.form === "capture" && items[0].name === "_") return [];
  const length = lengthOf(run, value, pattern);
  if (length.kind !== "int") return refuse("a sequence pattern requires a known length", pattern);
  const extra = length.value - items.length;
  if (star === undefined ? extra !== 0 : extra < -1) return;
  const get = (i: number) => itemOf(run, value, int(i), pattern);
  return items.map((item, i) => {
    if (i !== star) return [item, get(star !== undefined && i > star ? i + extra : i)];
    if (item.form === "capture" && item.name === "_") return [item, value];
    if (extra >= MAX_PASSES) return refuse("a starred sequence capture is too large to materialize", item);
    return [item, new ListObject(Array.from({ length: extra + 1 }, (_, n) => get(i + n)))];
  });
}

function mapping(run: Evaluator, scope: Scope, value: Value, pattern: Form<"mapping">): Parts | undefined {
  if (value.kind !== "dict" && collectionKind(run, value) !== "Mapping") return;
  if (pattern.entries.length) {
    const length = lengthOf(run, value, pattern);
    if (length.kind !== "int") return refuse("mapping pattern requires a known length", pattern);
    if (length.value < pattern.entries.length) return;
  }
  const missing = new DictObject();
  const used = new Set<string>();
  const parts: Part[] = [];
  const keys = pattern.entries.map((entry) => evaluate(run, scope, entry.key));
  for (const [i, { pattern: child, key }] of pattern.entries.entries()) {
    const name = keyName(keys[i]!, key);
    if (used.has(name)) return raise("ValueError", "mapping pattern checks duplicate key", key);
    used.add(name);
    const item = value.kind === "dict" ? value.cells.get(name) : run.callMethod(value, "get", [keys[i]!, missing], key);
    if (!item || item === missing) return;
    parts.push([child, item]);
  }
  if (pattern.rest) {
    // Build **rest only after all value patterns succeed. A custom get() may
    // have returned a match even though the underlying key is absent.
    parts.push([
      { form: "capture", name: pattern.rest, position: pattern.position },
      () => {
        const rest = new DictObject();
        const items = value.kind === "dict" ? value.inOrder() : run.iterate(value, pattern);
        for (const key of items) enter(rest, key, itemOf(run, value, key, pattern), pattern, run);
        for (const key of keys) {
          if (!rest.cells.delete(lookupName(run, rest, key, pattern))) missingKey(run, key, pattern);
        }
        return rest;
      },
    ]);
  }
  return parts;
}

const SELF = new Set("bool bytearray bytes dict float frozenset int list set str tuple".split(" "));

function attributes(run: Evaluator, scope: Scope, value: Value, pattern: Form<"class">): Parts | undefined {
  const type = evaluate(run, scope, pattern.type);
  if ((type.kind !== "class" && type.kind !== "builtin") || !isType(type))
    return raise("TypeError", "called match pattern must be a class", pattern);
  if (!isInstanceOf(run, value, type, pattern)) return;
  const className = type.name;
  const { args } = pattern;
  const fields = args.length && type.kind === "class" ? type.find("__match_args__") : undefined;
  const self =
    !fields &&
    (type.kind === "builtin"
      ? SELF.has(type.name)
      : type.order.some((cls) => cls.builtin?.kind === "builtin" && SELF.has(cls.builtin.name)));
  if (fields && fields.kind !== "tuple")
    return raise("TypeError", `${type.name}.__match_args__ must be a tuple (got ${typeName(fields)})`, pattern);
  const count = fields?.items.length ?? (self ? 1 : 0);
  if (args.length > count)
    return raise(
      "TypeError",
      `${type.name}() accepts ${count} positional sub-pattern${count === 1 ? "" : "s"} (${args.length} given)`,
      pattern,
    );
  const parts: [Pattern, Value][] = [];
  const seen = new Set<string>();
  function read(name: string, child: Pattern): boolean {
    if (seen.has(name))
      return raise("TypeError", `${className}() got multiple sub-patterns for attribute '${name}'`, child);
    seen.add(name);
    try {
      const found = attributeIfAny(run, value, name, child);
      if (!found) return false;
      parts.push([child, found]);
      return true;
    } catch (error) {
      if (error instanceof Raised && error.exception === "AttributeError") return false;
      throw error;
    }
  }
  for (const [index, child] of args.entries()) {
    if (self) parts.push([child, value]);
    else {
      const key = fields!.items[index]!;
      if (key.kind !== "str")
        return raise("TypeError", `__match_args__ elements must be strings (got ${typeName(key)})`, child);
      if (!read(key.value, child)) return;
    }
  }
  for (const { name, pattern: child } of pattern.attributes) if (!read(name, child)) return;
  return parts;
}
