// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8686 — Error.prototype's `stack` accessor (the error-stack-accessor proposal) on the Prepared path. The expected
// answers are written out from the proposal, since node gives each error an own `stack` with frames instead.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, gapText, refusal, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { OTHER, PRELUDE } from "./helpers/two-realms.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";

/** `body`'s `out` is `expected`, and a program asserting another `out` throws. */
async function answers(body: string, expected: string): Promise<void> {
  const asserting = (answer: string) => `${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await runPrepared(asserting(expected), runnerOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), runnerOptions())).toBe("threw");
}

const PAIR = `var d = Object.getOwnPropertyDescriptor(Error.prototype, "stack"), get = d.get, set = d.set;
function t(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }\n`;

it.each([
  [
    "is the header line, read when asked for",
    `var e = new TypeError("m"), empty = new Error();
var out = e.stack + "|" + empty.stack; e.message = "later"; out += "|" + e.stack;`,
    "TypeError: m|Error|TypeError: later",
  ],
  ["of a caught realm error", "var out; try { null.x; } catch (e) { out = typeof e.stack; }", "string"],
  [
    "through a computed key the source spells",
    `function read(r, k) { return r[k]; } var out = read(new RangeError("m"), "stack");`,
    "RangeError: m",
  ],
  [
    "through a destructuring pattern",
    `var { stack } = new Error("a"); var other; ({ stack: other } = new Error("b")); var out = stack + other;`,
    "Error: aError: b",
  ],
  [
    "is the program's own property of an object that is no error",
    `var o = { stack: 1 }; o.stack += 1; var bare = {}; var out = "" + o.stack + bare.stack + Error.prototype.stack;`,
    "2undefinedundefined",
  ],
])("the text %s", async (_label, body, expected) => answers(body, expected), SLOW);

it(
  "is one accessor pair on Error.prototype, not enumerable, and no error's own property",
  async () =>
    answers(
      `${PAIR}var out = [typeof get, typeof set, get.name, set.name, get.length, set.length, d.enumerable, d.configurable,
  new Error("m").hasOwnProperty("stack"), TypeError.prototype.hasOwnProperty("stack"), Object.keys(new Error("m")).length,
  t(function () { return new get(); }), t(function () { return new set("a"); })].join();`,
      "function,function,get stack,set stack,0,1,false,true,false,false,0,TypeError,TypeError",
    ),
  SLOW,
);

it(
  "the getter answers only an object with an [[ErrorData]], and throws for no object",
  async () =>
    answers(
      `${PAIR}var trapped = 0, proxy = new Proxy(new Error("m"), { get: function () { trapped++; } });
var out = [get.call(new Error("m")), get.call({}), get.call(function () {}), get.call(Object.create(Error.prototype)),
  get.call(proxy), trapped, t(function () { return get.call(undefined); }), t(function () { return get.call("s"); })].join();`,
      "Error: m,,,,,0,TypeError,TypeError",
    ),
  SLOW,
);

it(
  "the setter gives its receiver an own data property, then assigns it",
  async () =>
    answers(
      `${PAIR}var e = new Error("m"); e.stack = "mine"; var o = Object.create(e); set.call(o, "a"); set.call(o, "b");
var own = Object.getOwnPropertyDescriptor(o, "stack");
var out = [e.stack, get.call(e), o.stack, own.writable, own.enumerable, own.configurable, delete e.stack, e.stack].join();`,
      "mine,Error: m,b,true,true,true,true,Error: m",
    ),
  SLOW,
);

it(
  "the setter throws for no object, no string, the home object and a receiver that refuses",
  async () =>
    answers(
      `${PAIR}var calls = [
  function () { set.call(1, "a"); }, function () { set.call(null, "a"); },
  function () { set.call(new Error(), 1); }, function () { set.call({}); },
  function () { Error.prototype.stack = "a"; },
  function () { set.call(Object.freeze({}), "a"); }, function () { set.call(Object.freeze({ stack: "a" }), "b"); },
];
var out = calls.map(t).join() + "," + t(function () { return set.call({}, "a"); });`,
      `${"TypeError,".repeat(7)}undefined`,
    ),
  SLOW,
);

it(
  "the setter asks a proxy for its own property, then defines or sets it",
  async () =>
    answers(
      `${PAIR}var log = [];
var handler = {
  getOwnPropertyDescriptor: function (o, k) { log.push("own"); return Object.getOwnPropertyDescriptor(o, k); },
  defineProperty: function (o, k, a) { log.push("define " + a.value + a.writable + a.enumerable + a.configurable); return Reflect.defineProperty(o, k, a); },
  set: function (o, k, v) { log.push("set " + v); o[k] = v; return true; },
};
var target = {}, p = new Proxy(target, handler); set.call(p, "a"); set.call(p, "b");
var refusing = new Proxy({ stack: "a" }, { set: function () { return false; } });
var out = log.join() + "|" + target.stack + "|" + t(function () { set.call(refusing, "b"); });`,
      "own,define atruetruetrue,own,set b|b|TypeError",
    ),
  SLOW,
);

it(
  "of a rejected promise's reason, in a program that names no Error constructor and reads no catch binding",
  () =>
    printsAsNode(`Promise.any([]).catch(function (x) { print(typeof x.stack); });
Promise.resolve().then(function () { null.x; }).then(null, function (x) { print(x.name + typeof x.stack); });`),
  SLOW,
);

it.each([
  ["a computed key the source never spells", `var k = ["st", "ack"].join(""); var e = new Error("m"); var s = e[k];`],
  ["a folded key", `var e = new Error("m"); var s = e["st" + "ack"];`],
])(
  "ends at the named abort for %s",
  async (_label, body) => {
    await abortsAtRunTime(body, runnerOptions(), UNPINNED_KEY);
  },
  SLOW,
);

it.each([
  [
    "presence where no value is an error",
    `var o = { stack: 1 }; delete o.stack; var out = "" + ("stack" in { a: 1 }) + Reflect.has({}, "stack") + ("stack" in globalThis) + ("stack" in o);`,
    "falsefalsefalsefalse",
  ],
  [
    "presence on an error, until the program deletes the accessor",
    `var e = new Error("m"), out = "" + ("stack" in e) + ("stack" in {}); delete Error.prototype.stack; out += "stack" in e;`,
    "truefalsefalse",
  ],
  ["a variable in a `with`", `var stack = [1, 2], out; with ({ a: 1 }) { out = "" + stack.length; }`, "2"],
  [
    "an error's in a `with`",
    `var e = new Error("m"), out; with (e) { out = stack; stack = "x"; } out += e.stack;`,
    "Error: mx",
  ],
  [
    "the own keys of a prototype whose accessor the program never names",
    `var out = Object.getOwnPropertyNames(Error.prototype).sort().join() + Reflect.ownKeys(TypeError.prototype).length + new Error("m").message;`,
    "constructor,message,name,toString3m",
  ],
  [
    "the own keys of a prototype whose accessor the program names",
    `var u = { "stack": 1 }, out = Object.getOwnPropertyNames(Error.prototype).sort().join() + u.stack;`,
    "constructor,message,name,stack,toString1",
  ],
  [
    "a frozen prototype",
    `Object.freeze(Error.prototype); var out = new Error("m").message + Object.isFrozen(Error.prototype);`,
    "mtrue",
  ],
  [
    "a define that reads nothing Object.prototype holds",
    `${PAIR}Object.prototype.get = function () {}; var o = {}; set.call(o, "a"); delete Object.prototype.get; var out = o.stack;`,
    "a",
  ],
])("answers %s", async (_label, body, expected) => answers(body, expected), SLOW);

it(
  "invokes the prototype's own stack setter in the callee's realm",
  () =>
    answers(
      `${PRELUDE}
${OTHER}
var setStack = Object.getOwnPropertyDescriptor(Error.prototype, "stack").set;
try { setStack.call(other.Error.prototype, "value"); }
catch (e) { out = e.constructor === other.TypeError ? "foreign" : "local"; }`,
      "foreign",
    ),
  SLOW,
);
