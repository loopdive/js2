// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `[element for target in iterable if condition]`, a loop that fills a new list. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { append } from "./containers.js";
import { type DictType, isDict, newDict, setItem } from "./dictionaries.js";
import { newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { forEach } from "./loops.js";
import { namesIn } from "./names.js";
import { factsWhere } from "./narrowing.js";
import type { ComprehensionClause, Expression, ExpressionOf } from "./syntax.js";
import { store } from "./targets.js";
import { EXTERNREF, I32, irTypeOf, listOf, type ListType } from "./types.js";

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

/** Append each value of a generator to `list` as soon as it is there. */
export function appendAll(body: PythonBody, list: ListValue, { element, clauses }: Comprehension): void {
  const { builder } = body;
  const loops = builder.collectBodyInstrs(() =>
    forClauses(body, clauses, () => append(body, list, body.value(element, list.type.element), element)),
  );
  builder.emitLabeledBlock({ label: builder.freshLoopLabel(), body: loops });
}

/** The list or the dictionary that `at` makes; a list also for what takes all values of a generator before any other code runs. */
export function comprehension(body: PythonBody, at: Comprehension): PythonValue {
  const { result, key, element, clauses } = at;
  if (result === "set") refuse("a set is not supported", at);
  const { builder } = body;
  // The type of the result is known once its elements are translated.
  const slot = builder.declareSlot("$result", { kind: "externref" });
  let type: ListType | DictType | undefined;
  const loops = builder.collectBodyInstrs(() =>
    forClauses(body, clauses, () => {
      const place = key && body.value(key);
      const value = body.value(element);
      if (place) {
        type = body.module.dictOf(place.type, value.type, at);
        setItem(
          body,
          { type, id: body.fromStorage(type, builder.emitSlotReadAs(slot, EXTERNREF)).id },
          place,
          value,
          element,
        );
      } else {
        type = listOf(value.type);
        append(body, { type, id: body.readSlot(type, slot).id }, value, element);
      }
    }),
  );
  if (!type) return refuse("no code gets to the element", at);
  const empty = isDict(type) ? newDict(body, type) : newList(body, type, []);
  builder.emitSlotWrite(slot, body.intoStorage(empty, EXTERNREF));
  builder.emitLabeledBlock({ label: builder.freshLoopLabel(), body: loops });
  return body.fromStorage(type, builder.emitSlotReadAs(slot, EXTERNREF));
}

function forClauses(body: PythonBody, [clause, ...inner]: readonly ComprehensionClause[], lower: () => void): void {
  const { target, iterable, conditions } = clause!;
  const clauses = [clause!, ...inner];
  // The first iterable is evaluated outside; the names of all clauses are the comprehension's own.
  forEach(body, iterable, (value) => {
    const names = new Set(clauses.flatMap((each) => namesIn(each.target)));
    body.withOwnNames(names, () => {
      store(body, target, value, true);
      when(body, conditions, () => (inner.length ? forClauses(body, inner, lower) : lower()));
    });
  });
}

function when(body: PythonBody, [condition, ...others]: readonly Expression[], lower: () => void): void {
  if (!condition) {
    lower();
    return;
  }
  const { builder } = body;
  const cond = body.condition(condition);
  const facts = factsWhere(body, condition, true);
  const then = builder.collectBodyInstrs(() => body.where(facts, () => when(body, others, lower)));
  builder.emitIfStmt({ cond, then, else: [] });
}
