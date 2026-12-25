// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The setters of %IteratorPrototype%'s `constructor` and @@toStringTag (SetterThatIgnoresPrototypeProperties) on the
// Prepared path.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const program = (
  key: string,
) => `var P = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())), key = ${key};
function kind(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var set = Object.getOwnPropertyDescriptor(Iterator.prototype, key).set, sentinel = {};
var refused = [undefined, null, true, P].map(function (o) { return kind(function () { return set.call(o, ""); }); });
var assigned = kind(function () { "use strict"; P[key] = ""; });
var heir = Object.create(P); Object.freeze(P); heir[key] = sentinel;
var own = Object.getOwnPropertyDescriptor(heir, key), o = {}; o[key] = "a"; set.call(o, sentinel);
`;
const OUT = `var out = [refused, assigned, own.value === sentinel, own.writable, own.enumerable, own.configurable,
  o[key] === sentinel, Iterator.prototype.constructor === Iterator, Iterator.prototype[Symbol.toStringTag]].join();`;

it.each(["'constructor'", "Symbol.toStringTag"])(
  "%s: a TypeError at home and for a primitive, else a property of the receiver's own",
  { timeout: 60_000 },
  (key) => agreesWithNode(program(key) + OUT, false, runnerOptions()),
);
