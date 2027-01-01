// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Lists. The evaluation knows the items of most; one that a program changes at a place, or a number of times, that only
 * the run knows becomes a list of the residual program. That has values of one type: numbers, truth values or texts.
 */
import { refuse } from "../diagnostics.js";
import type { ComparisonOperator, Expression, Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { position } from "./items.js";
import { requireIndex, ssize } from "./indices.js";
import { collectionIterator, valuesOf } from "./iteration.js";
import { isItem, isKnownTrue } from "./operators.js";
import type { Residual } from "./residual.js";
import { keyOf } from "./scalars.js";
import { type MethodOf, type Signature, takes } from "./signatures.js";
import { sort } from "./sorting.js";
import { joined, reprOf } from "./text.js";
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

interface ListMethod {
  /** The argument that is an item of the list. */
  readonly item?: number;
  /** An argument, or an item, that only the run knows decides about the places of the others. */
  readonly depends?: "index" | "items";
  readonly gives?: "item" | "int" | "list";
  /** What it does and gives if the items are known. */
  readonly now: (run: Evaluator, self: ListObject, args: readonly Value[], at: Node) => Value;
}

const method = (
  count: number | readonly [number, number],
  name: string,
  { item, depends, gives, now }: ListMethod,
): Signature<MethodOf<ListObject>> =>
  takes(count, (run, self, args, at) => {
    // __index__ can mutate the receiver. Read its shape after coercion.
    if (depends === "index" && args[0]) {
      const index = args[0].kind === "int" ? args[0] : requireIndex(run, args[0], at);
      if (index.kind !== "dynamic") ssize(Number(index.value), at);
      if (index !== args[0] || index.kind === "wide") {
        const normalized = index.kind === "wide" ? int(Number(index.value)) : index;
        args = [normalized, ...args.slice(1)];
      }
    }
    const { known } = self;
    const isLater = (value: Value): boolean => value.kind === "dynamic";
    // An inserted value can be dynamic even when its position is fixed.
    const needsRun =
      depends === "index"
        ? args[0]?.kind === "dynamic"
        : depends === "items" && (args.some(isLater) || known?.some(isLater));
    if (known && !needsRun) return now(run, self, args, at);
    const { residual } = run;
    const element = item === 1 && known?.length === 0 ? commonType([args[item]!]) : undefined;
    const list = madeLater(run, self, at, element);
    const given = args.map((arg, index) => {
      if (index === item) return asItem(run, list, arg, at);
      return isScalar(arg) ? residual.of(arg) : refuse(`${name}() with a ${typeName(arg)} is not supported`, at);
    });
    const call = residual.callMethod(residual.of(list), name, given);
    // Insertion clamps a validated static index for every possible list length.
    if (name === "insert" && args[0]?.kind === "int") residual.checkedInsertions.add(call);
    if (gives === "list") return new ListObject(residual.holdList(list.element, call));
    if (gives) return residual.hold(gives === "item" ? list.element : "int", call);
    residual.emit({ kind: "expression", value: call });
    return NONE;
  });

/** The first place of `value` from `start` on, or -1. The comparison can run code that changes the list. */
function placeOf(run: Evaluator, self: Sequence, value: Value, at: Node, start = 0): number {
  for (let place = start; place < itemsOf(self, at).length; place++)
    if (isKnownTrue(run, isItem(run, itemsOf(self, at)[place]!, value, at), at)) return place;
  return -1;
}

export const INDEX: Signature<MethodOf<Sequence>> = takes(1, (run, self, [value], at) => {
  const items = knownItems(self);
  if (!items || (commonType(items) && [value!, ...items].some(({ kind }) => kind === "dynamic")))
    return indexLater(run, self, value!, at);
  const index = placeOf(run, self, value!, at);
  if (index >= 0) return int(index);
  if (self.kind === "tuple") return raise("ValueError", "tuple.index(x): x not in tuple", at);
  return run.raiseText("ValueError", joined(run, [reprOf(run, value!, at), str(" is not in list")]), at);
});

function counted(run: Evaluator, self: Sequence, value: Value, at: Node): Value {
  let count = 0;
  for (let place = placeOf(run, self, value, at); place >= 0; place = placeOf(run, self, value, at, place + 1)) count++;
  return int(count);
}

export const COUNT: Signature<MethodOf<Tuple>> = takes(1, (run, self, [value], at) => counted(run, self, value!, at));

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

function append(run: Evaluator, self: ListObject, value: Value, at: Node): void {
  const { content } = self;
  if (content.kind === "later list") appendLater(run, content, value, at);
  else run.heap.change(self, (items) => items.push(value));
}

function extendLater(run: Evaluator, self: ListObject, values: ListObject, at: Node): void {
  const element = elementOf(values);
  const list = madeLater(run, self, at, element);
  if (element !== list.element) refuse("extend() with values of another type is not supported", at);
  const { residual } = run;
  const call = residual.callMethod(residual.of(list), "extend", [readExpression(run, values, at)]);
  residual.emit({ kind: "expression", value: call });
}

export const LIST_METHODS: Readonly<Record<string, Signature<MethodOf<ListObject>>>> = {
  append: takes(1, (run, self, [value], at) => {
    append(run, self, value!, at);
    return NONE;
  }),
  extend: takes(1, (run, self, [values], at) => {
    if (values!.kind === "list" && !values!.known) extendLater(run, self, values!, at);
    // What an iterator has given before it raises stays.
    else if (values!.kind === "iterator" || values!.kind === "instance")
      for (const value of valuesOf(collectionIterator(run, values!, at), at)) append(run, self, value, at);
    else {
      const more = run.iterate(values!, at);
      if (self.known) run.heap.change(self, (items) => more.forEach((value) => items.push(value)));
      else for (const value of more) append(run, self, value, at);
    }
    return NONE;
  }),
  insert: method(2, "insert", {
    item: 1,
    depends: "index",
    now: (run, self, [index, value], at) => {
      const place =
        index!.kind === "int" ? index!.value : refuse(`insert() at a ${typeName(index!)} is not supported`, at);
      run.heap.change(self, (items) => items.splice(place, 0, value!));
      return NONE;
    },
  }),
  pop: method([0, 1], "pop", {
    depends: "index",
    gives: "item",
    now: (run, self, [index = int(-1)], at) => {
      const { length } = self.known!;
      if (!length) raise("IndexError", "pop from empty list", at);
      const place = position(index, length, "pop", at);
      const found = self.known![place]!;
      run.heap.change(self, (items) => items.splice(place, 1));
      return found;
    },
  }),
  remove: method(1, "remove", {
    item: 0,
    depends: "items",
    now: (run, self, [value], at) => {
      const place = placeOf(run, self, value!, at);
      if (place < 0) raise("ValueError", "list.remove(x): x not in list", at);
      run.heap.change(self, (items) => items.splice(place, 1));
      return NONE;
    },
  }),
  count: method(1, "count", {
    item: 0,
    depends: "items",
    gives: "int",
    now: (run, self, [value], at) => counted(run, self, value!, at),
  }),
  index: INDEX,
  clear: method(0, "clear", {
    now: (run, self) => {
      run.heap.change(self, (items) => items.splice(0));
      return NONE;
    },
  }),
  reverse: method(0, "reverse", {
    now: (run, self) => {
      run.heap.change(self, (items) => items.reverse());
      return NONE;
    },
  }),
  copy: method(0, "copy", { gives: "list", now: (_, { known }) => new ListObject([...known!]) }),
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
