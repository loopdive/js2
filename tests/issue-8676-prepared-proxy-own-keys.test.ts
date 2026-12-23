// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8676) §10.5.11 [[OwnPropertyKeys]] of a Proxy through every built-in that lists own keys, against node.
import { afterAll, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

/** The answer or the error's name of `Reflect.ownKeys` for a target and a trap's result. */
const ANSWER = `
  function answer(target, keys) {
    try { return Reflect.ownKeys(new Proxy(target, { ownKeys: function () { return keys; } })).length; }
    catch (error) { return error.name; }
  }`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "each list runs the traps in order": `
    var log = [];
    var proxy = new Proxy({ a: 1, b: 2 }, {
      ownKeys: function (target) { log.push("keys"); return ["b", "a", "gone"]; },
      getOwnPropertyDescriptor: function (target, key) {
        log.push(key); return key === "gone" ? undefined : Object.getOwnPropertyDescriptor(target, key);
      } });
    var out = [Object.keys(proxy), Object.getOwnPropertyNames(proxy), Reflect.ownKeys(proxy),
      Object.getOwnPropertySymbols(proxy).length, Object.keys(Object.getOwnPropertyDescriptors(proxy)), log].join("|");`,
  "the trap's call and the reads of its answer": `
    var log = [], target = { a: 1 };
    var keys = { get length() { log.push("length"); return 2; }, get 0() { log.push("0"); return "a"; },
      get 1() { log.push("1"); return "b"; } };
    var handler = { get ownKeys() { log.push("get"); return function (t) {
      log.push(this === handler, t === target, arguments.length); return keys; }; } };
    var out = Reflect.ownKeys(new Proxy(target, handler)).join() + "|" + log.join();`,
  "without a trap, through a chain of proxies": `
    var symbol = Symbol("s"), target = { a: 1 }; target[symbol] = 2;
    Object.defineProperty(target, "hidden", { value: 1, enumerable: false });
    var proxy = new Proxy(new Proxy(target, {}), { ownKeys: null });
    var out = [Object.keys(proxy), Object.getOwnPropertyNames(proxy), Object.getOwnPropertySymbols(proxy)[0] === symbol,
      Reflect.ownKeys(proxy).length, Object.keys(new Proxy([1, 2], {}))].join("|");`,
  "Symbols in the trap's answer": `
    var first = Symbol("1"), second = Symbol("2");
    var proxy = new Proxy({}, { ownKeys: function () { return [first, "q", second]; } });
    var symbols = Object.getOwnPropertySymbols(proxy);
    var out = [symbols.length, symbols[0] === first, symbols[1] === second, Object.getOwnPropertyNames(proxy)].join();`,
  "an answer that is no list of property keys": `${ANSWER}
    var symbol = Symbol("s");
    var out = [answer({}, undefined), answer({}, "ab"), answer({}, {}), answer({}, [1]), answer({}, [{}]),
      answer({}, [undefined]), answer({}, { length: 2, 0: "k" }), answer({}, ["a", "a"]),
      answer({}, [symbol, symbol])].join();`,
  "the invariants of the target": `${ANSWER}
    var fixed = {}; Object.defineProperty(fixed, "x", { value: 1 });
    var locked = { c: 1 }; Object.defineProperty(locked, "x", { value: 1 }); Object.preventExtensions(locked);
    var out = [answer(fixed, []), answer(fixed, ["y", "x"]), answer(locked, []), answer(locked, ["x"]),
      answer(locked, ["c"]), answer(locked, ["x", "c"]), answer(locked, ["x", "c", "d"])].join();`,
  "a trap that is no function or throws": `
    function name(trap) { try { Object.keys(new Proxy({}, { ownKeys: trap })); } catch (error) { return error.name; } }
    var out = [name(1), name(function () { throw new RangeError("x"); })].join();`,
  "the answer is a new array": `
    var keys = ["a"], list = Reflect.ownKeys(new Proxy({}, { ownKeys: function () { return keys; } }));
    list.push("b"); var out = [list === keys, Array.isArray(list), keys.length].join();`,
  "a value in a returned literal is held as the literal is": `
    function pair(object) { return { list: [object.a], b: object.b }; }
    var made = pair({ a: 1, b: "s" }), symbol = Symbol("s");
    var proxy = new Proxy({}, { ownKeys: () => ["a", symbol] });
    var out = [made.list[0], made.b, Reflect.ownKeys(proxy).length].join();`,
  "also through parentheses, a conditional and a destructuring default": `
    var symbol = Symbol("s"), source = { k: 7 }, k = source.k;
    function named({ k: n } = { k }) { return n; }
    var boxes = [3, 1].map((v, i) => ({ v: v, i: i }));
    var lists = [3, 1].map(function (v) { return v > 1 ? [v] : []; });
    var best = [4, 2].reduce(function (b, v) { return v < b.m ? { m: v, l: b.l + 1 } : b; }, { m: 9, l: 0 });
    var proxy = new Proxy({}, { ownKeys: () => (symbol ? ["a", symbol] : []) });
    var out = [boxes[0].v, boxes[1].i, lists[0].length, lists[1].length, best.m, best.l, named(),
      Reflect.ownKeys(proxy).length].join();`,
};

describe("#8676 the ownKeys trap on the Prepared path", () => {
  for (const [name, source] of Object.entries(PROGRAMS)) {
    it(name, () => agreesWithNode(source, true, runnerOptions()), 120_000);
  }
  it(
    "a checked answer about a target that is a proxy stops by name",
    () =>
      abortsAtRunTime(
        `var inner = new Proxy({ x: 1 }, {});
       var out = Reflect.ownKeys(new Proxy(inner, { ownKeys: function () { return ["x"]; } })).length;`,
        runnerOptions(),
        "a Proxy whose target is a Proxy",
      ),
    120_000,
  );
});
