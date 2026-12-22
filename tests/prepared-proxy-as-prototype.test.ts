// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8596) `Object.create(proxy)`: the object's own properties come first, then the proxy's traps with the object as the
// receiver.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const TRACED = `var out = "", log = [];
function add(name, v) { out += name + "=" + v + " " + log.join() + "\\n"; log = []; }
var child;
var proxy = new Proxy({ a: 1, get self() { return this === child; } }, {
  get: function (t, k, r) { log.push("g:" + String(k) + (r === child)); return Reflect.get(t, k, r); },
  has: function (t, k) { log.push("h:" + String(k)); return k === "trapped" || k in t; },
  set: function (t, k, v, r) { log.push("s:" + String(k) + (r === child)); return k !== "refused" && Reflect.set(t, k, v, r); },
  getPrototypeOf: function (t) { log.push("p"); return null; }
});
child = Object.create(proxy, { own: { value: 5, writable: false, enumerable: true, configurable: true } });
`;

it.each([
  [
    "reads, presence tests and the prototype",
    `add("own", child.own);
add("inherited", child.a);
add("getter", child.self);
add("absent", child.nothing);
add("computed", child["a" + ""] + child[1]);
add("in", ["own" in child, "a" in child, "trapped" in child, "nothing" in child]);
add("Reflect", [Reflect.has(child, "a"), Reflect.get(child, "a"), Reflect.get(child, "self", 1)]);
add("prototype", [Object.getPrototypeOf(child) === proxy, Reflect.getPrototypeOf(child) === proxy]);
add("identity", [typeof child, child === child, child == proxy, Array.isArray(child)]);`,
  ],
  [
    "writes, definitions and deletes",
    `child.b = 2;
add("write", [child.b, Object.getOwnPropertyDescriptor(child, "b").enumerable]);
child.b = 3;
add("write own", child.b);
child.own = 6;
add("write read-only", child.own);
child.refused = 1;
add("refused", child.refused);
add("Reflect.set", [Reflect.set(child, "own", 1), Reflect.set(child, "c", 1), Reflect.set(child, "refused", 1), child.c]);
Object.defineProperty(child, "d", { get: function () { return this === child; }, configurable: true });
add("define", child.d);
add("delete", [delete child.d, delete child.a, child.d, child.a]);
(function () { "use strict"; try { child.own = 1; } catch (e) { add("strict", e instanceof TypeError); } })();`,
  ],
  [
    "a grandchild, a proxy of the object, and a prototype without traps",
    `var grand = Object.create(child); grand.x = 1;
add("grandchild", [grand.x, grand.own, grand.a, "a" in grand, Object.getPrototypeOf(grand) === child]);
var outer = new Proxy(child, {});
add("proxy of it", [outer.own, outer.a, "a" in outer, Object.getPrototypeOf(outer) === proxy]);
outer.y = 1;
add("write through", [child.y]);
var plain = Object.create(new Proxy([1, 2], {}));
add("array", [plain.length, plain[1], 1 in plain, plain[7]]);
plain[1] = "own";
add("array write", [plain[1], Object.getPrototypeOf(plain)[1], Array.prototype.join.call(plain, "-")]);`,
  ],
] as const)("%s agree with node", (_label, body) => agreesWithNode(TRACED + body, true, runnerOptions()), 900_000);
