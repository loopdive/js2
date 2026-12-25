// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) What `lockdown` freezes, and what it leaves of what a program did to the built-ins.
import "ses";
import { check, frozen, summary } from "./check.mjs";

Array.prototype.last = function () {
  return this[this.length - 1];
};
Array.prototype[0] = "zero";
class OwnSet {
  has() {
    return "own";
  }
}
globalThis.WeakSet = OwnSet;
Object.prototype.marker = 5;
Math.extra = {};
Promise.extra = 1;
Array.prototype.push.note = 1;
String.prototype.trim = function () {
  return "mine";
};
// Lockdown itself must not call these.
for (const name of ["filter", "includes", "forEach", "indexOf"]) Array.prototype[name] = () => "replaced";
Set.prototype.has = () => true;

check("lockdown", "undefined", () => lockdown({ reporting: "none" }));
check("twice", "threw TypeError", () => lockdown());
const classes = { Object, Array, Map, Set, Date, RegExp, Promise, Error, Symbol, Number, String, Uint8Array, WeakMap };
for (const name in classes)
  check(name, "ff", () => [classes[name], classes[name].prototype].every(Object.isFrozen) && "ff");
for (const space of [Math, JSON, Reflect, Proxy]) check("namespace", "true", () => Object.isFrozen(space));
check("other additions", "undefined,undefined,undefined,undefined", () =>
  [typeof [][0], typeof Math.extra, typeof Promise.extra, typeof Array.prototype.push.note].join(),
);
check("gone", "undefinedundefinedundefined", () => typeof [].last + typeof {}.marker + typeof new Map().extra);
check("replaced", "minef", () => " a ".trim() + frozen(String.prototype.trim));
check("a replaced global", "ff,own", () => [frozen(WeakSet, WeakSet.prototype), new WeakSet().has()].join());
check("add", "threw TypeError", () => {
  Array.prototype.x = 1;
});
check("change", "threw TypeError", () => {
  Math.max = null;
});
check("delete", "threw TypeError", () => {
  delete Array.prototype.map;
});
check("define", "threw TypeError", () => {
  Object.defineProperty(Object.prototype, "y", { value: 1 });
});
check("setproto", "threw TypeError", () => {
  Object.setPrototypeOf(Array.prototype, {});
});
check("fn prop", "threw TypeError", () => {
  Array.prototype.map.x = 1;
});

summary();
