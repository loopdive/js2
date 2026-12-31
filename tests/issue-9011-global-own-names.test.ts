// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9011 — Object.getOwnPropertyNames of the global object: the built-in names, the script's declarations and the
// properties it made. V8 puts a script's variables before its functions, which the specification does not, and node holds
// names that js2 does not, so the sub-checks ask for membership and that no name comes twice.
import { it } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const OWN = `function own(list) { return list.filter(function (n) { return /^(early|decl|made|later)$/.test(n); }).sort().join(); }
function has(list) { return ["Object", "parseInt", "undefined", "NaN", "globalThis", "Map", "nope"].map(
  function (n) { return list.indexOf(n) >= 0; }).join(); }
function once(list) { return list.every(function (n, i) { return list.indexOf(n) === i; }); }`;

it.each([
  [
    "the names of built-ins, declarations and created properties, each once",
    `${OWN}
var early = 1; function decl() {} made = 2; this.later = 3;
var names = Object.getOwnPropertyNames(globalThis), out = [own(names), has(names), once(names)].join();`,
  ],
  [
    "a deleted name is gone and a hidden one is listed",
    `${OWN}
made = 2; later = 3; delete made;
Object.defineProperty(this, "early", { value: 1, enumerable: false });
var names = Object.getOwnPropertyNames(this), out = [own(names), has(names), once(names)].join();`,
  ],
  [
    "through a value that may be the global object",
    `${OWN}
var early = 1;
function names(o) { return Object.getOwnPropertyNames(o); }
var out = [own(names(globalThis)), has(names(globalThis)), names({ a: 1, b: 2 }).join(), names([1]).join()].join();`,
  ],
  [
    "(#9394) the enumerable keys, and every key with Symbols last",
    `var early = 1; function decl() {} made = 2; this[Symbol.for("sign")] = 3;
Object.defineProperty(this, "hidden", { value: 1, configurable: true });
var pick = function (list) { return list.map(String).filter(function (n) { return /^(early|decl|made|hidden|Map|Symbol.sign.)$/.test(n); }).sort().join(); };
var out = [pick(Object.keys(this)), pick(Object.getOwnPropertyNames(this)), pick(Reflect.ownKeys(this))].join("|");`,
  ],
  [
    "(#9394) a copy, which has the enumerable properties only",
    `made = 2; this[Symbol.for("sign")] = 3; Object.defineProperty(this, "hidden", { value: 1, configurable: true });
class Shim { constructor() { Object.assign(this, globalThis, { own: 4 }); } }
var show = function (copy) { return [copy.made, copy[Symbol.for("sign")], "hidden" in copy, "Map" in copy, copy.own].join(); };
var listed = Object.entries(globalThis).filter(function (e) { return e[0] === "made"; }).join();
var out = [show(new Shim()), show({ ...globalThis }), listed].join("|");`,
  ],
  [
    "(#9394) a getter that changes the properties a copy comes to later",
    `var from = { get a() { delete from.b; Object.defineProperty(from, "c", { enumerable: false }); return 1; }, b: 2, c: 3, d: 4 };
var out = [Object.keys(Object.assign({}, from)).join(), Object.values([5, 6]).join(), JSON.stringify({ ..."xy" })].join("|");`,
  ],
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions(), scriptRealmOut);
  },
  300_000,
);
