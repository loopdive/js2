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
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions(), scriptRealmOut);
  },
  300_000,
);
