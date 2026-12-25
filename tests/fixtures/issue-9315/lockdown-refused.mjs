// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) What a program can do to the built-ins so that `lockdown` throws. A failed `lockdown` of js2 can be called
// again, one of ses cannot: there each of these cases was a program of its own.
import "ses";
import { check, frozen, summary } from "./check.mjs";

/** `lockdown` after `change`, which `undo` takes back. */
const refuses = (name, change, undo) =>
  check(name, "threw TypeError", () => {
    change();
    try {
      lockdown({ reporting: "none" });
    } finally {
      undo();
    }
  });
/** `object[key]` with the attributes `changed` for one `lockdown`. */
function refusesProperty(name, object, key, changed) {
  const original = Object.getOwnPropertyDescriptor(object, key);
  refuses(
    name,
    () => Object.defineProperty(object, key, changed),
    () => Object.defineProperty(object, key, original),
  );
}

const refusesPrototype = (name, object) => {
  const original = Object.getPrototypeOf(object);
  refuses(
    `prototype of ${name}`,
    () => Object.setPrototypeOf(object, { x: 1 }),
    () => Object.setPrototypeOf(object, original),
  );
};
refusesPrototype("a namespace", Math);
refusesPrototype("a prototype", Array.prototype);
refusesProperty("constructor", Array.prototype, "constructor", { value: function Fake() {} });
refusesProperty("method by a number", Math, "max", { value: 5 });
refusesProperty("method by an object", Math, "max", { value: { a: {} } });
refusesProperty("method by a function with another prototype", Math, "max", { value: async () => {} });
refusesProperty("method by an accessor", Array.prototype, "map", { get: () => 1 });
refusesProperty("accessor by a value", Map.prototype, "size", { value: 1 });

refusesProperty("a global by a subclass", globalThis, "Promise", { value: class extends Promise {} });
refusesProperty("a global by an accessor", globalThis, "Map", { get: () => 1 });

const { max } = Math;
Object.defineProperty(Math, Symbol.toStringTag, { value: "Mathematics" });
Math.max = () => 7;
delete Math.min;
check("allowed", "undefined", () => lockdown({ reporting: "none" }));
check("allowed changes stay", "ff,7,undefined", () => [frozen(Math, Math.max), Math.max(), typeof Math.min].join());
check("the original is no built-in any more", "4", () => max(3, 4));
summary();
