// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython Objects/enumobject.c keeps the actual source iterator and the next index. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { raise } from "./errors.js";
import { requireIndex } from "./indices.js";
import { iterValue, nextItem, nextValue } from "./iteration.js";
import { classWith } from "./objects.js";
import { operated } from "./operators.js";
import { takes } from "./signatures.js";
import { integer } from "./wide-integers.js";
import { Cells, Instance, int, IteratorObject, NONE, str, tuple, type Value, type ClassObject } from "./values.js";

const end = tuple([]);
export function enumerateValues(
  run: Evaluator,
  args: readonly Value[],
  at: Node,
  keywords: ReadonlyMap<string, Value>,
): IteratorObject {
  const count = args.length + keywords.size;
  if (count > 2) return raise("TypeError", "enumerate() takes at most 2 arguments (" + count + " given)", at);
  for (const name of keywords.keys()) {
    if (name !== "iterable" && name !== "start")
      return raise("TypeError", "'" + name + "' is an invalid keyword argument for enumerate()", at);
    if (name === "iterable" && args.length)
      return raise("TypeError", "argument for enumerate() given by name ('iterable') and position (1)", at);
  }
  const source = args[0] ?? keywords.get("iterable");
  if (!source) return raise("TypeError", "enumerate() missing required argument 'iterable'", at);
  const arg = args[1] ?? keywords.get("start") ?? int(0);
  const start = requireIndex(run, arg, at);
  if (start.kind === "dynamic") return refuse("enumerate needs a known start", at);
  const sourceIterator = iterValue(run, source, at);
  const places = sourceIterator.kind === "iterator" ? sourceIterator.places : undefined;
  const cursor = new Cells([["index", start]]);
  const pair: Value[] = [NONE, NONE],
    scratch = tuple(pair);
  return new IteratorObject(
    "enumerate",
    (node, borrowed) => {
      const value = nextValue(run, sourceIterator, node, end);
      if (value === end) return;
      const index = cursor.get("index");
      if (index?.kind !== "int" && index?.kind !== "wide")
        return refuse("the enumerate index is known only at run time", node);
      const next =
        index.kind === "int" && index.value < Number.MAX_SAFE_INTEGER
          ? int(index.value + 1)
          : integer(BigInt(index.value) + 1n);
      run.heap.set(cursor, "index", next);
      if (!borrowed) return tuple([index, value]);
      pair[0] = index;
      pair[1] = value;
      return scratch;
    },
    places && {
      ...places,
      take: (node) => {
        if (cursor.get("index") !== start) return refuse("this iterator has given values already", node);
        run.heap.set(cursor, "index", NONE);
        places.take(node);
      },
      item: (place, node) => tuple([operated(run, "+", place, start, node), places.item(place, node)]),
    },
    undefined,
    () => sourceIterator,
    cursor,
  );
}

function payload(value: Value | undefined, at: Node): IteratorObject {
  const it = value?.kind === "instance" ? value.iteratorValue : value;
  if (it?.kind === "iterator" && it.name === "enumerate") return it;
  return raise("TypeError", "expected an enumerate object", at);
}
export function enumerateReduction(run: Evaluator, self: Value, at: Node): Value {
  const it = payload(self, at),
    index = it.cursor!.get("index")!;
  if (index.kind === "none") return refuse("this iterator is consumed at run time", at);
  const cls = self.kind === "instance" ? self.type : run.builtins.get("enumerate")!;
  return tuple([cls, tuple([it.retained!()!, index])]);
}

export function enumerateClass(run: Evaluator): ClassObject {
  const base = classWith(
    run,
    "enumerate",
    {
      __new__: takes(
        [1, Infinity],
        (run, [cls, ...args], at, kw) => {
          if (cls === base.builtin) return enumerateValues(run, args, at, kw);
          if (cls?.kind !== "class" || !cls.order.includes(base))
            return raise("TypeError", "enumerate.__new__() needs an enumerate subclass", at);
          const instance = new Instance(cls);
          instance.iteratorValue = enumerateValues(run, args, at, kw);
          return instance;
        },
        "**",
      ),
      __iter__: takes(1, (_, [self], at) => {
        payload(self, at);
        return self!;
      }),
      __next__: takes(1, (run, [self], at) => nextItem(run, payload(self, at), at)),
      __reduce__: takes(1, (run, [self], at) => enumerateReduction(run, self!, at)),
    },
    [run.object],
  );
  base.builtin = run.builtins.get("enumerate");
  base.cells.set(
    "__doc__",
    str(`Return an enumerate object.

  iterable
    an object supporting iteration

The enumerate object yields pairs containing a count (from start, which
defaults to zero) and a value yielded by the iterable argument.

enumerate is useful for obtaining an indexed list:
    (0, seq[0]), (1, seq[1]), (2, seq[2]), ...`),
  );
  return base;
}
