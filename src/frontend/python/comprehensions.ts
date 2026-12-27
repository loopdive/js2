// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `[element for target in iterable if condition]`, a loop that fills a new list. */
import type { PythonBody, PythonValue } from "./body.js";
import { append } from "./containers.js";
import { type DictType, isDict, newDict, setItem } from "./dictionaries.js";
import { elementOf } from "./iterators.js";
import { newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { forEach } from "./loops.js";
import { namesIn } from "./names.js";
import { factsWhere } from "./narrowing.js";
import type { ComprehensionClause, Expression, ExpressionOf } from "./syntax.js";
import { lengthened } from "./open-types.js";
import { isSet, newSet, runSet, type SetType } from "./sets.js";
import { store } from "./targets.js";
import { holdsObjects } from "./type-parts.js";
import { EXTERNREF, I32, irTypeOf, listOf, type ListType, type ValueType } from "./types.js";

type Comprehension = ExpressionOf<"comprehension">;

export const isGenerator = (value: Expression): value is Comprehension =>
  value.kind === "comprehension" && value.result === "generator";

/** `any(element for …)` and, with `isAll`, `all(…)`: they stop at the first element that decides. */
export function quantified(body: PythonBody, { element, clauses }: Comprehension, isAll: boolean): PythonValue {
  const { builder } = body;
  const slot = builder.declareSlot("$answer", { kind: "i32" });
  const answer = (value: boolean): void =>
    builder.emitSlotWrite(slot, builder.emitConst({ kind: "i32", value: value ? 1 : 0 }, I32));
  answer(isAll);
  const label = builder.freshLoopLabel();
  const loops = builder.collectBodyInstrs(() =>
    forClauses(body, clauses, () =>
      when(body, [isAll ? { ...element, kind: "not", operand: element } : element], () => {
        answer(!isAll);
        builder.emitBrLabel(label, "break");
      }),
    ),
  );
  builder.emitLabeledBlock({ label, body: loops });
  return { type: "bool", id: builder.emitSlotReadAs(slot, irTypeOf("bool")) };
}

/** Run what `visit` emits for each value of a generator, of the type `expected`, as soon as it is there. */
export function eachOf(
  body: PythonBody,
  { element, clauses }: Comprehension,
  expected: ValueType,
  visit: (value: PythonValue) => void,
): void {
  const { builder } = body;
  const loops = builder.collectBodyInstrs(() => forClauses(body, clauses, () => visit(body.value(element, expected))));
  builder.emitLabeledBlock({ label: builder.freshLoopLabel(), body: loops });
}

/** The list, the set or the dictionary that `at` makes; a list also for what takes all values of a generator before any other code runs. */
export function comprehension(body: PythonBody, at: Comprehension, expected?: ValueType): PythonValue {
  const { result, key, element, clauses } = at;
  const { builder } = body;
  /** `type` is what the elements have, unless the program says it. */
  const given = <T extends ListType | DictType | SetType>(type: T): T =>
    expected ? type : lengthened(body.module, type, at);
  // The type of the result is known once its elements are translated.
  const slot = builder.declareSlot("$result", { kind: "externref" });
  let type: ListType | DictType | SetType | undefined;
  const made = <T extends ListType | DictType | SetType>(of: T) => {
    type = of;
    return { type: of, id: body.fromStorage(of, builder.emitSlotReadAs(slot, EXTERNREF)).id };
  };
  const { module } = body;
  const loops = builder.collectBodyInstrs(() =>
    forClauses(body, clauses, () => {
      const [ofKey, ofValue] = expected && isDict(expected) ? [expected.keyType, expected.value] : [];
      const place = key && body.value(key, ofKey);
      const value = body.value(element, ofValue ?? (expected && elementOf(expected)));
      if ([place, value].some((each) => each && holdsObjects(each.type)))
        refuse("a comprehension with values of an unknown type needs objects", at);
      if (place) setItem(body, made(given(module.dictOf(place.type, value.type, at))), place, value, element);
      else if (result === "set")
        runSet(body, "add", [made(given(module.setOf("set", value.type, at))), value], element);
      else append(body, made(given(listOf(value.type))), value, element);
    }),
  );
  if (!type) return refuse("no code gets to the element", at);
  const empty = isDict(type) ? newDict(body, type) : isSet(type) ? newSet(body, type) : newList(body, type, []);
  builder.emitSlotWrite(slot, body.intoStorage(empty, EXTERNREF));
  builder.emitLabeledBlock({ label: builder.freshLoopLabel(), body: loops });
  return body.fromStorage(type, builder.emitSlotReadAs(slot, EXTERNREF));
}

export function forClauses(
  body: PythonBody,
  [clause, ...inner]: readonly ComprehensionClause[],
  lower: () => void,
): void {
  const { target, iterable, conditions } = clause!;
  const clauses = [clause!, ...inner];
  // The first iterable is evaluated outside; the names of all clauses are the comprehension's own.
  forEach(body, iterable, (value) => {
    const names = new Set(clauses.flatMap((each) => namesIn(each.target)));
    body.withOwnNames(names, target, () => {
      body.ownership.within(() => store(body, target, value, true), body.ownership.take([value]));
      when(body, conditions, () => (inner.length ? forClauses(body, inner, lower) : body.ownership.within(lower)));
    });
  });
}

function when(body: PythonBody, [condition, ...others]: readonly Expression[], lower: () => void): void {
  if (!condition) {
    lower();
    return;
  }
  const { builder } = body;
  const cond = body.ownership.within(() => body.condition(condition));
  const facts = factsWhere(body, condition, true);
  const then = builder.collectBodyInstrs(() => body.where(facts, () => when(body, others, lower)));
  builder.emitIfStmt({ cond, then, else: [] });
}
