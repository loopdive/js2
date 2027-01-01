// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A tuple subclass has an immutable sequence separate from its instance dictionary. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { iteratorOf } from "./iteration.js";
import { classWith } from "./objects.js";
import { comparison } from "./operators.js";
import { takes } from "./signatures.js";
import { reprOf } from "./text.js";
import { type ClassObject, Instance, int, tuple, type Tuple, type Value } from "./values.js";

function payload(self: Value | undefined, at: Node): Tuple {
  if (self?.kind === "tuple") return self;
  if (self?.kind === "instance" && self.tupleValue) return self.tupleValue;
  return refuse("a tuple method needs a tuple", at);
}

export function tupleClass(run: Evaluator): ClassObject {
  const compare = (operator: "==" | "!=" | "<" | ">" | "<=" | ">=") =>
    takes(2, (run: Evaluator, [self, other]: readonly Value[], at: Node) =>
      comparison(
        run,
        operator,
        payload(self, at),
        other?.kind === "instance" ? (other.tupleValue ?? other) : other!,
        at,
      ),
    );
  const base = classWith(
    run,
    "tuple",
    {
      __new__: takes([1, 2], (run, [type, source], at) => {
        if (type !== run.builtins.get("tuple") && !(type?.kind === "class" && type.order.includes(run.tupleBase)))
          return refuse("tuple.__new__() needs a tuple subclass", at);
        const value = tuple(source ? run.iterate(source, at) : []);
        return type?.kind === "class" ? new Instance(type, value) : value;
      }),
      count: takes(2, (run, [self, value], at) => run.callMethod(payload(self, at), "count", [value!], at)),
      index: takes(2, (run, [self, value], at) => run.callMethod(payload(self, at), "index", [value!], at)),
      __contains__: takes(2, (run, [self, value], at) => comparison(run, "in", value!, payload(self, at), at)),
      __len__: takes(1, (_, [self], at) => int(payload(self, at).items.length)),
      __iter__: takes(1, (run, [self], at) => iteratorOf(run, payload(self, at), at)),
      __getitem__: takes(2, (run, [self, index], at) => itemOf(run, payload(self, at), index!, at)),
      __repr__: takes(1, (run, [self], at) => reprOf(run, payload(self, at), at)),
      __eq__: compare("=="),
      __ne__: compare("!="),
      __lt__: compare("<"),
      __gt__: compare(">"),
      __le__: compare("<="),
      __ge__: compare(">="),
    },
    [run.object],
  );
  base.builtin = run.builtins.get("tuple");
  return base;
}
