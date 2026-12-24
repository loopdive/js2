// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8827 — V8 gives `stackTraceLimit`, `captureStackTrace` and `prepareStackTrace` to the Error constructor alone. On the
// Prepared path a read of one is an ordinary absent key for every value whose chain does not reach that constructor,
// though the program holds errors; one that does reach it aborts by name for the third key, and (#8927) answers for the
// other two.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  gapText,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const CALLS = "\nvar k = function () { return 1; }; k();";
const INHERITS = "member read 'prepareStackTrace' of a value that inherits V8's own property of Error";
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";
const UNPOPULATED = "property presence can depend on unpopulated realm properties";

const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);
const aborts = (body: string, reason: string) => abortsAtRunTime(body + CALLS, runnerOptions(), reason, freshRealmOut);

describe("#8827 — V8's keys of the Error constructor off another value", () => {
  it("the first value of the program", () => agrees(`var out = typeof new Error("x").stackTraceLimit;`), SLOW);

  it(
    "every kind of receiver",
    () =>
      agrees(`function limit(v) { try { return typeof v.stackTraceLimit; } catch (e) { return e.message; } }
function hooks(v) { return typeof v.captureStackTrace + typeof v.prepareStackTrace; }
var out = [limit(new Error("x")), limit(new TypeError("x")), limit({}), limit([]), limit(/x/), limit(new Date(0)),
  limit(limit), limit(5), limit("s"), limit(true), limit(null), limit(undefined), limit(Object.create(null)),
  hooks(new Error("x")), hooks({}), hooks(hooks)].join();`),
    SLOW,
  );

  it(
    "an own or an inherited property of the program's",
    () =>
      agrees(`function limit(v) { return v.stackTraceLimit; }
var log = "", e = new Error("x"); e.stackTraceLimit = 4;
var getter = { get stackTraceLimit() { log += "g"; return this.n; }, n: 5 }, heir = Object.create(getter); heir.n = 6;
function F() {} F.stackTraceLimit = 7;
var out = [limit(e), limit(getter), limit(heir), limit(F), log].join();
Error.prototype.stackTraceLimit = "p"; Number.prototype.stackTraceLimit = "n";
out += limit(new TypeError("y")) + limit(5) + limit({});`),
    SLOW,
  );

  it(
    "the Error constructor's own once the program wrote it",
    () =>
      agrees(`function limit(v) { return v.stackTraceLimit; }
Error.stackTraceLimit = 3; var out = [limit(Error), limit(TypeError), limit({})].join();
TypeError.stackTraceLimit = 1; out += limit(TypeError) + limit(Error);`),
    SLOW,
  );

  it(
    "isError of kind-of and redux",
    () =>
      agrees(`function isError(val) {
  return val instanceof Error || (typeof val.message === "string" && val.constructor &&
    typeof val.constructor.stackTraceLimit === "number");
}
function Failure(m) { this.message = m; }
var out = [isError(new Error("x")), isError({}), isError(5), isError(new Failure("m"))].join();`),
    SLOW,
  );

  it(
    "computed and `in`",
    () =>
      agrees(`function read(o, k) { return typeof o[k]; } function has(o) { return "stackTraceLimit" in o; }
function put(o, k, v) { o[k] = v; return o[k]; }
var e = new Error("x"), d = {};
var out = [read(e, "stackTraceLimit"), read(d, "captureStackTrace"), has(e), put(d, "stackTraceLimit", 1), has(d),
  put(e, "prepareStackTrace", 2), delete d.stackTraceLimit, has(d)].join();`),
    SLOW,
  );

  it(
    "a proxy's target",
    () =>
      agrees(`function limit(v) { return v.stackTraceLimit; }
var e = new Error("x");
var out = String(limit(new Proxy({}, {}))) + limit(new Proxy({}, { get: function (t, k) { return k; } })) + e.message;`),
    SLOW,
  );
});

describe("#8827 — a value that reaches the Error constructor", () => {
  it.each([
    ["the constructor", "Error"],
    ["a native error's constructor", "TypeError"],
    ["an instance's constructor", "new RangeError('x').constructor"],
    ["a class that extends it", "class extends Error {}"],
  ])(
    "aborts by name for %s",
    async (_label, value) => {
      await aborts(`function limit(v) { return typeof v.prepareStackTrace; } var out = limit(${value});`, INHERITS);
    },
    SLOW,
  );

  it(
    "aborts by name for the constructor behind a proxy or under a computed key",
    async () => {
      await aborts(
        `function limit(v) { return typeof v.prepareStackTrace; } var out = limit(new Proxy(Error, {}));`,
        UNPINNED_KEY,
      );
      await aborts(
        `function read(o, k) { return typeof o[k]; } var out = read(TypeError, "prepareStackTrace");`,
        UNPINNED_KEY,
      );
    },
    SLOW,
  );

  it.each([
    ["of a native error's constructor", "", "TypeError.bind(null)"],
    ["of a class that extends Error", "class A extends Error {}", "A.bind(null)"],
    ["of a bound function", "", "TypeError.bind(null).bind(null)"],
    ["below a class", "var B = TypeError.bind(null); B.prototype = {}; class C extends B {}", "C"],
  ])(
    "aborts for a bound function %s, whose [[Prototype]] is its target's (#8133): constant, computed and `in`",
    async (_label, setup, value) => {
      const read = (body: string) => `var e = new Error("x"); ${setup}\nfunction read(o, k) { ${body} }
var out = String(read(${value}, "prepareStackTrace"));`;
      await aborts(read("return typeof o.prepareStackTrace;"), INHERITS);
      await aborts(read("return typeof o[k];"), UNPINNED_KEY);
      await aborts(read(`return "prepareStackTrace" in o;`), UNPOPULATED);
      await aborts(read("return k in o;"), UNPOPULATED);
    },
    SLOW,
  );

  it(
    "aborts for a bound function whose target inherits what the program wrote on Error",
    () =>
      aborts(
        `function limit(v) { return v.prepareStackTrace; } Error.prepareStackTrace = 3; var out = limit(TypeError.bind(null));`,
        INHERITS,
      ),
    SLOW,
  );

  it(
    "answers a bound function's own property, and its other absent keys",
    () =>
      agrees(`function limit(v) { return v.stackTraceLimit; } function read(o, k) { return o[k]; }
var f = TypeError.bind(null), g = limit.bind(null); f.stackTraceLimit = 2; g.stackTraceLimit = 4;
var out = [limit(f), read(f, "stackTraceLimit"), "stackTraceLimit" in f, limit(g), read(g, "absent"), "absent" in f,
  delete g.stackTraceLimit, new Error("x").message].join();`),
    SLOW,
  );

  it(
    "answers every other key of Error off a bound function, and creates its own property by a write",
    () =>
      agrees(`function f() {} function read(o, k) { return typeof o[k]; }
function put(o, k) { o[k] = 3; return o[k] + String(Object.keys(o)); }
var e = new Error("x"), is = "is" + "Error", limit = "stackTrace" + "Limit";
var out = [read(f.bind(null), is), is in f.bind(null), put(f.bind(null), is), put(f.bind(null), limit),
  put(TypeError.bind(null), limit), put(TypeError.bind(null), is), delete f.bind(null)[limit], e.message].join();`),
    SLOW,
  );

  it(
    "aborts for the constructor after the program deleted what it wrote",
    () =>
      aborts(
        `function limit(v) { return typeof v.prepareStackTrace; }
Error.prepareStackTrace = 3; delete Error.prepareStackTrace; var out = limit(Error);`,
        INHERITS,
      ),
    SLOW,
  );

  it(
    "refuses a read off the global by name",
    async () =>
      expect(await refusal(`var n = TypeError.prepareStackTrace;${CALLS}`, runnerOptions())).toContain(
        gapText("member read 'prepareStackTrace' of an Error constructor (V8's own property)"),
      ),
    SLOW,
  );
});

describe("#8827 — a program that lists Error's own keys, whose realm holds V8's (#8804)", () => {
  const LISTS = `var count = Reflect.ownKeys(Error).length, key = "stackTrace" + "Limit";
function limit(v) { return v.stackTraceLimit; }`;

  it(
    "answers the read through a value and every own-key query",
    () =>
      agrees(`${LISTS}
function each(v) { var names = ""; for (var name in v) names += name; return names; }
var described = Object.getOwnPropertyDescriptor(Error, key);
var out = [limit(Error), limit(TypeError), limit(class extends Error {}), limit(new Error("x")), limit({}),
  Object.keys(Error), Object.getOwnPropertyNames(Error).indexOf(key) >= 0, Object.hasOwn(Error, key),
  Object.hasOwn(TypeError, key), Error.hasOwnProperty("stackTraceLimit"), described.value, described.enumerable,
  each(Error), each(TypeError), "stackTraceLimit" in TypeError].join();`),
    SLOW,
  );

  it(
    "creates a bound function's own property by a computed write",
    () =>
      agrees(`${LISTS} function f() {} function put(o) { o[key] = 3; return limit(o); }
var out = [put(f.bind(null)), put(TypeError.bind(null)), limit(Error)].join();`),
    SLOW,
  );

  it(
    "still aborts for a bound function, constant and computed",
    async () => {
      await aborts(
        `${LISTS} var out = typeof limit(TypeError.bind(null));`,
        INHERITS.replace("prepareStackTrace", "stackTraceLimit"),
      );
      await aborts(
        `${LISTS} function read(o) { return typeof o[key]; } var out = read(TypeError.bind(null));`,
        UNPINNED_KEY,
      );
    },
    SLOW,
  );
});
