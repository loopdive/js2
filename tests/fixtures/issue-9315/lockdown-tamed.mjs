// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9315) The functions `lockdown` replaces, and what programs still can do after it.
import "ses";
import { check, frozen, summary } from "./check.mjs";

lockdown({ reporting: "none" });
check("console", "ff", () => frozen(console, console.log));
check("override toString", "mine", () => {
  const o = {};
  o.toString = () => "mine";
  return String(o);
});
check("override ctor", "5", () => {
  function A() {}
  A.prototype.constructor = 5;
  return A.prototype.constructor;
});
check("override err", "N: k", () => {
  const e = new Error("m");
  e.name = "N";
  e.message = "k";
  return String(e);
});
check("literal", "lit3", () => {
  const o = { toString: () => "lit", constructor: 3 };
  return String(o) + o.constructor;
});
check("locale", "-1,1,0,1,1", () =>
  [
    "a".localeCompare("b"),
    "b".localeCompare("a"),
    "a".localeCompare("a"),
    "ä".localeCompare("z"),
    "a".localeCompare("B"),
  ].join(),
);
check("numlocale", "1234.5 255", () => (1234.5).toLocaleString() + " " + (255).toLocaleString(16));
check("lower", "abcABC", () => "ABC".toLocaleLowerCase() + "abc".toLocaleUpperCase("tr"));
check("arrlocale", "1,2", () => [1, 2].toLocaleString());
check("same", "true", () => String.prototype.toLocaleLowerCase === String.prototype.toLowerCase);
check("compile", "undefined", () => typeof /a/.compile);
check("ctor", "threw TypeError", () => (() => {}).constructor("return 1"));
check("ctor2", "threw TypeError", () => {
  const g = (async () => {}).constructor;
  return g("return 1");
});
check("ctor3", "threw TypeError", () => {
  const g = function* () {}.constructor;
  return new g("yield 1");
});
check("ctorname", "Functiontrue", () => {
  const c = (() => {}).constructor;
  return c.name + (c.prototype === Object.getPrototypeOf(() => {}));
});
check("isfn", "true", () => (() => {}) instanceof Function);
check("global", "5function", () => {
  globalThis.zz = 5;
  return globalThis.zz + typeof globalThis.harden;
});
check("own functions", "threw TypeError", () => {
  lockdown.x = 1;
});
check("own functions are frozen", "ff", () => frozen(lockdown, harden));
check("harden desc", "true,false,true", () => {
  const d = Object.getOwnPropertyDescriptor(globalThis, "harden");
  return [d.writable, d.enumerable, d.configurable].join();
});

class Failure extends Error {
  constructor(message) {
    super(message);
    this.name = "Failure";
  }
}
check("a class of errors", "Failure: x", () => new Failure("x"));

summary();
