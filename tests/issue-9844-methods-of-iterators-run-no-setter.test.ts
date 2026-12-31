// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Properties that the language creates itself run no setter: the object flow followed one from the methods of a
// generator's result into the generator again, without end.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

// The unseen text of `run` can put any property anywhere, so a key that is not known by name may be a setter's.
const unseen = "function run(text) { if (text) return eval(text); }\n";

it("a generator as Symbol.iterator of numbers, beside a getter for that of strings", { timeout: 60_000 }, () =>
  agreesWithNode(
    `${unseen}var strings = String.prototype[Symbol.iterator], read = 0;
Number.prototype[Symbol.iterator] = function* () { for (var i = 0; i < this; i++) yield i; };
Object.defineProperty(String.prototype, Symbol.iterator, { get() { read++; } });
var refused = "";
try { [..."ab"]; } catch (e) { refused = e.name; }
var out = [[...new Number(3)].join(), refused, read].join(";");`,
    true,
    runnerOptions(),
    freshRealmOut,
  ),
);

// Guards the behaviour: it held before, too.
it("setters on Object.prototype for the names of properties that the language creates", { timeout: 60_000 }, () =>
  agreesWithNode(
    `var ran = [];
for (const name of ["next", "done", "index", "message", "cause", "errors", "raw", "promise", "resolve", "a", "value"])
  Object.defineProperty(Object.prototype, name, { set(value) { ran.push(name); }, configurable: true });
function* two() { yield 1; yield 2; }
function raw(parts) { return parts.raw[0]; }
var found = /b/.exec("ab"), step = two().next(), error = new AggregateError([1], "m", { cause: 7 });
var out = [[...two()].join(), step.value, step.done, found.index, error.message, error.cause, error.errors[0],
  raw\`r\`, typeof Promise.withResolvers().resolve, Object.fromEntries([["a", 5]]).a,
  Object.getOwnPropertyDescriptor({ b: 6 }, "b").value, ran.length].join(";");`,
    true,
    runnerOptions(),
    freshRealmOut,
  ),
);
