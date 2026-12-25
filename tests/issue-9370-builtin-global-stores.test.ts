// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9370 — a bare write of a built-in global's name on the Prepared path (`Object = 12`): the store replaces the global
// object's property, later reads and `typeof` of the name see it, and the built-ins keep their intrinsics.
import { it } from "vitest";

import { printsAsNode } from "./helpers/prepared-print-agreement.js";

it.each([
  [
    "stored and restored, as test262's 10.2.1.1.3-4-22 does",
    `var bak = Object; try { Object = 12; print(Object); print(typeof Object); } finally { Object = bak; }
print(Object === bak); print(Object.keys({ a: 1 })[0]); print(this.Object === bak);
Number = "n"; print(Number + (5).toFixed(1)); Number = 1; Number += 2; Number++; print(Number);`,
  ],
  [
    "the built-ins keep their intrinsics",
    `var old = Array; Array = function () { throw new Error("no"); };
print(Object.getOwnPropertyNames({}).length); print([1, 2].concat([3]).length); Array = old;
var E = Error; Error = function (m) { this.m = m; }; print(new Error("x").m);
try { null.x; } catch (e) { print(e instanceof TypeError); } Error = E;
var r = RegExp; RegExp = null; print(/a/.test("a") + " " + r("b").test("b")); Function = 3; print(typeof function () {});`,
  ],
  [
    "in a function, a closure and strict code",
    `var get = function () { return typeof Boolean; }; print(get()); function f() { Boolean = 9; } f(); print(get());
function s() { "use strict"; JSON = 2; } s(); print(JSON); print(globalThis.JSON);`,
  ],
  [
    "through a for-in head and a pattern; a parameter of the name stays local",
    `for (String in { a: 1 }) print(String); [Math] = [3]; print(Math);
function g(Date) { Date = 1; return Date; } print(g(0)); print(typeof Date);`,
  ],
  [
    "delete after the store",
    `Number = 1; print(delete Number); try { Number; } catch (e) { print(e.name); } print(typeof Number);`,
  ],
  [
    "a compound write after delete reads the missing property",
    `print(delete Math); try { Math += 1; print("no"); } catch (e) { print(e.name); } print(typeof Math);
function d() { return delete JSON; } d(); function s() { "use strict"; try { JSON += 1; print("no"); } catch (e) { print(e.name); } }
s(); print(typeof JSON);`,
  ],
  [
    "a strict write after delete is unresolvable; a sloppy one creates the property",
    `function d() { return delete Number; } print(d());
(function () { "use strict"; try { Number = 1; print("no"); } catch (e) { print(e.name); } })(); print(typeof Number);
Number = 4; print(Number); print(Object.getOwnPropertyDescriptor(globalThis, "Number").enumerable);`,
  ],
])("agrees with node: %s", async (_name, program) => printsAsNode(program), 600_000);
