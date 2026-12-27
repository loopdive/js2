// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Lists. The evaluation knows the items of most; one that a program changes at a place, or a number of times, that only
 * the run knows becomes a list of the residual program. That has values of one type: numbers, truth values or texts.
 */
import { refuse } from "../diagnostics.js";
import type { ComparisonOperator, Expression, Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { comparison, isKnownTrue } from "./operators.js";
import type { Residual } from "./residual.js";
import { keyOf } from "./scalars.js";
import { type MethodOf, type Signature, takes } from "./signatures.js";
import { sort } from "./sorting.js";
import {
  bool,
  type Dynamic,
  int,
  isConstant,
  isScalar,
  type LaterList,
  ListObject,
  NONE,
  type Scalar,
  type ScalarType,
  str,
  tuple,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

export type Sequence = ListObject | Tuple;

export const isSequence = (value: Value): value is Sequence => value.kind === "list" || value.kind === "tuple";

/** The items of `sequence`, if it is known how many there are. */
export const knownItems = (sequence: Sequence): readonly Value[] | undefined =>
  sequence.kind === "tuple" ? sequence.items : sequence.known;

/** The items of `sequence` for a use that has no code for a list of the residual program. */
export const itemsOf = (sequence: Sequence, at: Node): readonly Value[] =>
  knownItems(sequence) ?? refuse("this use of a list with items known only at run time is not supported", at);

/** The type of all of `items`; undefined if they have several, or one that no list of the residual program can have. */
export function commonType(items: readonly Value[]): ScalarType | undefined {
  const [first] = items;
  if (!first || !isScalar(first)) return undefined;
  const type = typeName(first) as ScalarType;
  return items.every((item) => isScalar(item) && typeName(item) === type) ? type : undefined;
}

/** A new list of the residual program with these items. */
export const listWith = (residual: Residual, items: readonly Value[]): Expression =>
  residual.make({ kind: "list", elements: items.map((item) => residual.of(item as Scalar)) });

/** `list` as one of the residual program from now on. */
export function madeLater(run: Evaluator, list: ListObject, at: Node, element?: ScalarType): LaterList {
  const { content } = list;
  if (content.kind === "later list") return content;
  const type = commonType(content.items) ?? (content.items.length ? undefined : element);
  if (!type) return refuse("a list that changes at run time needs items of one type: numbers or texts", at);
  const { residual } = run;
  const made = residual.holdList(type, listWith(residual, content.items));
  run.heap.set(list.cells, "items", made);
  return made;
}

/** `sequence` for code that only reads it. */
export function readLater(run: Evaluator, sequence: Sequence, at: Node): LaterList | Expression {
  const { residual } = run;
  const items = knownItems(sequence);
  if (!items) return (sequence as ListObject).content as LaterList;
  if (!commonType(items)) return refuse("a place known only at run time needs items of one type: numbers or texts", at);
  if (items.every(isConstant))
    return residual.table(items.map(keyOf).join(), () => items.map((item) => residual.of(item)));
  return sequence.kind === "list" ? madeLater(run, sequence, at) : listWith(residual, items);
}

export const readExpression = (run: Evaluator, sequence: Sequence, at: Node): Expression => {
  const list = readLater(run, sequence, at);
  return list.kind === "later list" ? run.residual.of(list) : list;
};

/** The type of the items of `sequence` for the residual program. */
export const elementOf = (sequence: Sequence): ScalarType | undefined => {
  const items = knownItems(sequence);
  return items ? commonType(items) : ((sequence as ListObject).content as LaterList).element;
};

/** `value` as an item of `list`. */
export function asItem(
  { residual }: Evaluator,
  { element }: Pick<LaterList, "element">,
  value: Value,
  at: Node,
): Expression {
  if (isScalar(value) && typeName(value) === element) return residual.of(value);
  return refuse(`a ${typeName(value)} in a list of ${element} that changes at run time is not supported`, at);
}

export function appendLater(run: Evaluator, list: LaterList, value: Value, at: Node): void {
  const { residual } = run;
  const call = residual.callMethod(residual.of(list), "append", [asItem(run, list, value, at)]);
  residual.emit({ kind: "expression", value: call });
}

/** What a method makes of the items that are known. */
interface Changed {
  readonly items?: readonly Value[];
  readonly result?: Value;
}

interface ListMethod {
  /** The argument that is an item of the list. */
  readonly item?: number;
  /** An argument, or an item, that only the run knows decides about the places of the others. */
  readonly depends?: "arguments" | "items";
  readonly gives?: "item" | "int" | "list";
  readonly now: (run: Evaluator, items: readonly Value[], args: readonly Value[], at: Node) => Changed;
}

const method = (
  count: number | readonly [number, number],
  name: string,
  { item, depends, gives, now }: ListMethod,
): Signature<MethodOf<ListObject>> =>
  takes(count, (run, self, args, at) => {
    const { known } = self;
    const isLater = (value: Value): boolean => value.kind === "dynamic";
    const needsRun = depends && (args.some(isLater) || (depends === "items" && known?.some(isLater)));
    if (known && !needsRun) {
      const { items, result = NONE } = now(run, known, args, at);
      if (items) run.heap.set(self.cells, "items", tuple(items));
      return result;
    }
    const { residual } = run;
    const list = madeLater(run, self, at);
    const given = args.map((arg, index) => {
      if (index === item) return asItem(run, list, arg, at);
      return isScalar(arg) ? residual.of(arg) : refuse(`${name}() with a ${typeName(arg)} is not supported`, at);
    });
    const call = residual.callMethod(residual.of(list), name, given);
    if (gives === "list") return new ListObject(residual.holdList(list.element, call));
    if (gives) return residual.hold(gives === "item" ? list.element : "int", call);
    residual.emit({ kind: "expression", value: call });
    return NONE;
  });

/** The place of the item that `index` names, or -1. */
const placeIn = (items: readonly Value[], index: Value, at: Node): number => {
  if (index.kind !== "int") return refuse(`a ${typeName(index)} as a place in a list is not supported`, at);
  const place = index.value < 0 ? index.value + items.length : index.value;
  return place < items.length ? Math.max(place, -1) : -1;
};

const isEqual = (run: Evaluator, one: Value, two: Value, at: Node): boolean =>
  isKnownTrue(run, comparison(run, "==", one, two, at), at);

const without = (items: readonly Value[], place: number): readonly Value[] =>
  items.filter((_, index) => index !== place);

export const INDEX: Signature<MethodOf<Sequence>> = takes(1, (run, self, [value], at) => {
  const items = knownItems(self);
  if (!items || (commonType(items) && [value!, ...items].some(({ kind }) => kind === "dynamic")))
    return indexLater(run, self, value!, at);
  const index = items.findIndex((item) => isEqual(run, item, value!, at));
  return index < 0 ? raise("ValueError", `${self.kind}.index(x): x not in ${self.kind}`, at) : int(index);
});

function indexLater(run: Evaluator, self: Sequence, value: Value, at: Node): Value {
  if (self.kind === "tuple") {
    const isThere = comparedLater(run, "in", value, self, at);
    run.assert(isThere, "ValueError", str("tuple.index(x): x not in tuple"), at);
  }
  return placeLater(run, self, value, at);
}

/** The first place of `value` in `sequence`, for the run. */
export function placeLater(run: Evaluator, sequence: Sequence, value: Value, at: Node): Dynamic {
  const { residual } = run;
  const args = [asItem(run, { element: elementOf(sequence)! }, value, at)];
  return residual.hold("int", residual.callMethod(readExpression(run, sequence, at), "index", args));
}

export const LIST_METHODS: Readonly<Record<string, Signature<MethodOf<ListObject>>>> = {
  append: takes(1, (run, self, [value], at) => {
    const { content } = self;
    if (content.kind === "later list") appendLater(run, content, value!, at);
    else run.heap.set(self.cells, "items", tuple([...content.items, value!]));
    return NONE;
  }),
  extend: takes(1, (run, self, [values], at) => {
    const { content } = self;
    const more = isSequence(values!) ? knownItems(values) : run.iterate(values!, at);
    if (content.kind === "tuple" && more) {
      run.heap.set(self.cells, "items", tuple([...content.items, ...more]));
      return NONE;
    }
    const element = more ? undefined : elementOf(values as ListObject);
    const list = madeLater(run, self, at, element);
    if (more) for (const value of more) appendLater(run, list, value, at);
    else if (element !== list.element) refuse("extend() with values of another type is not supported", at);
    else {
      const { residual } = run;
      const more = readExpression(run, values as ListObject, at);
      residual.emit({ kind: "expression", value: residual.callMethod(residual.of(list), "extend", [more]) });
    }
    return NONE;
  }),
  insert: method(2, "insert", {
    item: 1,
    depends: "arguments",
    now: (_, items, [index, value], at) => {
      if (index!.kind !== "int") return refuse(`insert() at a ${typeName(index!)} is not supported`, at);
      const place = index!.value < 0 ? Math.max(0, index!.value + items.length) : index!.value;
      return { items: [...items.slice(0, place), value!, ...items.slice(place)] };
    },
  }),
  pop: method([0, 1], "pop", {
    depends: "arguments",
    gives: "item",
    now: (_, items, [index = int(-1)], at) => {
      if (!items.length) raise("IndexError", "pop from empty list", at);
      const place = placeIn(items, index, at);
      if (place < 0) raise("IndexError", "pop index out of range", at);
      return { items: without(items, place), result: items[place]! };
    },
  }),
  remove: method(1, "remove", {
    item: 0,
    depends: "items",
    now: (run, items, [value], at) => {
      const place = items.findIndex((item) => isEqual(run, item, value!, at));
      return place < 0 ? raise("ValueError", "list.remove(x): x not in list", at) : { items: without(items, place) };
    },
  }),
  count: method(1, "count", {
    item: 0,
    depends: "items",
    gives: "int",
    now: (run, items, [value], at) => ({
      result: int(items.filter((item) => isEqual(run, item, value!, at)).length),
    }),
  }),
  clear: method(0, "clear", { now: () => ({ items: [] }) }),
  reverse: method(0, "reverse", { now: (_, items) => ({ items: [...items].reverse() }) }),
  copy: method(0, "copy", { gives: "list", now: (_, items) => ({ result: new ListObject(items) }) }),
  sort: takes(0, (run, self, _, at, keywords) => sort(run, self, keywords, at), "key", "reverse"),
};

/** `name(sequence)` for a function of Python that gives one of the items, or their sum. */
export function reducedLater(run: Evaluator, name: string, sequence: Sequence, at: Node): Dynamic {
  const element = elementOf(sequence);
  const { residual } = run;
  return residual.hold(element!, residual.call(name, [readExpression(run, sequence, at)]));
}

/** `left operator right`, where the residual program has one of them. */
export function comparedLater(
  run: Evaluator,
  operator: ComparisonOperator,
  left: Value,
  right: Sequence,
  at: Node,
): Scalar {
  const { residual } = run;
  const one = isSequence(left) ? readExpression(run, left, at) : residual.of(left as Scalar);
  const operands = [one, readExpression(run, right, at)];
  return residual.hold("bool", residual.make({ kind: "comparison", operands, operators: [operator] }));
}
