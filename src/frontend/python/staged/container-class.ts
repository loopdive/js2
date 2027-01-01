// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The payload of a list or dict subclass is independent of its Python attributes. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { enterAll, lookupName } from "./dicts.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf, setItem } from "./items.js";
import { iteratorOf } from "./iteration.js";
import { classWith, newObject } from "./objects.js";
import { comparison, lengthOf } from "./operators.js";
import { takes } from "./signatures.js";
import { reprOf } from "./text.js";
import { type ClassObject, DictObject, ListObject, NONE, type Value } from "./values.js";

export function containerBase(run: Evaluator, name: "list" | "dict"): ClassObject {
  const payload = (self: Value | undefined, at: Node): DictObject | ListObject => {
    if (self?.kind === "instance" && self.container?.kind === name) return self.container;
    if (self?.kind === name) return self;
    return refuse(`expected a ${name} instance`, at);
  };
  const base = classWith(
    run,
    name,
    {
      __new__: takes(
        [1, Infinity],
        (run, [type], at) => {
          if (type === base.builtin) return name === "dict" ? new DictObject() : new ListObject([]);
          if (type?.kind !== "class" || !type.order.includes(base))
            return refuse(`${name}.__new__ needs a subclass`, at);
          const made = newObject(run, type, at);
          made.container = name === "dict" ? new DictObject() : new ListObject([]);
          return made;
        },
        "**",
      ),
      __init__: takes(
        [1, 2],
        (run, [self, ...values], at, keywords) => {
          const target = payload(self, at);
          const source = run.call(base.builtin!, { values, keywords }, at);
          if (target.kind === "dict" && source.kind === "dict") enterAll(run, target, source, at);
          else if (target.kind === "list" && source.kind === "list") {
            const items = source.known ?? refuse("a list subclass requires known items", at);
            run.heap.change(target, (prior) => {
              prior.length = 0;
              for (const item of items) prior.push(item);
            });
          } else return refuse(`expected a ${name} initializer`, at);
          return NONE;
        },
        "**",
      ),
      __len__: takes(1, (run, [self], at) => lengthOf(run, payload(self, at), at)),
      __getitem__: takes(2, (run, [self, key], at) => {
        const data = payload(self, at);
        if (data.kind === "dict" && self?.kind === "instance" && self.type.find("__missing__")) {
          if (!key || key.kind === "dynamic") return refuse("__missing__ needs a known key", at);
          return data.cells.get(lookupName(run, data, key, at)) ?? run.special(self, "__missing__", [key], at)!;
        }
        return itemOf(run, data, key!, at);
      }),
      __setitem__: takes(3, (run, [self, key, value], at) => {
        setItem(run, payload(self, at), key!, value!, at);
        return NONE;
      }),
      __iter__: takes(1, (run, [self], at) => iteratorOf(run, payload(self, at), at)),
      __contains__: takes(2, (run, [self, key], at) => comparison(run, "in", key!, payload(self, at), at)),
      __repr__: takes(1, (run, [self], at) => reprOf(run, payload(self, at), at)),
      __eq__: takes(2, (run, [self, other], at) =>
        comparison(run, "==", payload(self, at), other?.kind === "instance" ? (other.container ?? other) : other!, at),
      ),
    },
    [run.object],
  );
  base.builtin = run.builtins.get(name);
  return base;
}
