// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8987 — `__js2wasm_has_slot` and `__js2wasm_slot`, js2's own functions for the internal slots that `util.types` and
// `util.inspect` ask for. The expected strings are written out: Node has no such global.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);

it(
  "tells a value with the slot from one with its prototype, and a proxy from its target",
  async () =>
    answers(
      `function slots(v) {
  var found = "";
  if (__js2wasm_has_slot(v, "arguments")) found += "a";
  if (__js2wasm_has_slot(v, "generator")) found += "g";
  if (__js2wasm_has_slot(v, "asyncGenerator")) found += "G";
  if (__js2wasm_has_slot(v, "mapIterator")) found += "m";
  if (__js2wasm_has_slot(v, "setIterator")) found += "s";
  if (__js2wasm_has_slot(v, "promise")) found += "p";
  if (__js2wasm_has_slot(v, "proxy")) found += "x";
  return found || "-";
}
function args() { return arguments; }
function* generator() {}
async function* asyncGenerator() {}
class Sub extends Promise {}
var out = [1, "s", null, undefined, true, 1n, Symbol("x"), {}, [], args, generator, args(1), generator(),
  asyncGenerator(), new Map().keys(), new Set().values(), [].values(), new Map(), Promise.resolve(1),
  new Sub(function () {}), Object.create(Promise.prototype), new Proxy({}, {}), new Proxy(args, {}),
  new Proxy(Promise.resolve(1), {}), Object.create(new Proxy({}, {}))].map(slots).join();`,
      "-,-,-,-,-,-,-,-,-,-,-,a,g,G,m,s,-,-,p,p,-,x,x,x,-",
    ),
  SLOW,
);

it(
  "reads the target and handler of a proxy and the state and result of a promise",
  async () =>
    answers(
      `var target = { t: 1 }, handler = {}, proxy = new Proxy(target, handler);
var revoked = Proxy.revocable(target, handler); revoked.revoke();
var rejected = Promise.reject(7); rejected.catch(function () {});
var state = function (v) { return String(__js2wasm_slot(v, "promiseState")); };
var pending = new Promise(function () {}), heir = Object.create(proxy);
var out = [__js2wasm_slot(heir, "proxyTarget"), __js2wasm_slot(heir, "proxyHandler"),
  __js2wasm_slot(pending, "promiseResult"), __js2wasm_slot(proxy, "proxyTarget") === target, __js2wasm_slot(proxy, "proxyHandler") === handler,
  __js2wasm_slot(revoked.proxy, "proxyHandler") === undefined, __js2wasm_slot(target, "proxyTarget") === undefined,
  state(Promise.resolve(5)), __js2wasm_slot(Promise.resolve(5), "promiseResult"), state(rejected),
  __js2wasm_slot(rejected, "promiseResult"), state(pending), state({}), state(1)].join();`,
      ",,,true,true,true,true,1,5,2,7,0,undefined,undefined",
    ),
  SLOW,
);

it(
  "copies a Map or Set iterator where it is, and tells its kind (#9096)",
  async () =>
    answers(
      `var map = new Map([[1, "a"], [2, "b"], [3, "c"]]);
var it = map.entries(); it.next(); map.delete(2); map.set(4, "d");
var set = new Set([5, 6]).values(); set.next();
var rest = function (v) { return [...__js2wasm_slot(v, "iteratorCopy")].join("/"); };
var kind = function (v) { return String(__js2wasm_slot(v, "iteratorKind")); };
var out = [rest(it), rest(it), [...it].join("/"), rest(it), rest(set), [...set].join("/"),
  kind(map.keys()), kind(map.values()), kind(it), kind(set), kind([].values()), kind({}), kind(1),
  __js2wasm_slot(map, "iteratorCopy") === undefined].join(";");`,
      "3,c/4,d;3,c/4,d;3,c/4,d;;6;6;0;1;2;1;undefined;undefined;undefined;true",
    ),
  SLOW,
);

it("answers without the families: a program that holds no promise and no proxy", async () =>
  answers(
    `var v = { a: 1 }; var out = [__js2wasm_has_slot(v, "promise"), __js2wasm_has_slot(v, \`proxy\`)].join();`,
    "false,false",
  ));

it.each([
  ["no slot of that name", `__js2wasm_has_slot({}, "nope")`],
  ["a name that is no literal", `var s = "proxy"; __js2wasm_has_slot({}, s)`],
  ["no name", `__js2wasm_slot({})`],
])("refuses %s", async (_what, source) => {
  expect(await refusal(source)).toContain("takes a value and the literal name of an internal slot");
});

it("leaves the names to a program that binds them", async () =>
  answers(`function __js2wasm_has_slot(v, s) { return s + v; } var out = __js2wasm_has_slot(1, "x");`, "x1"));

it(
  "runs the queued jobs at once, also those that they queue, and nothing in a program without promises (#9098)",
  async () => {
    await answers(
      `var seen = [];
Promise.resolve().then(function () {
  seen.push("a");
  Promise.resolve().then(function () { seen.push("c"); __js2wasm_run_jobs(); seen.push("d"); });
});
Promise.resolve().then(function () { seen.push("b"); });
seen.push(typeof __js2wasm_run_jobs());
var out = seen.join();`,
      "a,b,c,d,undefined",
    );
    await answers("var out = String(__js2wasm_run_jobs());", "undefined");
  },
  SLOW,
);
