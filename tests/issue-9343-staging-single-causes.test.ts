// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9343 — single causes behind the failures of test262's `staging/` on the Prepared path.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
const LOGGING = `const log = [];
const logging = (target) => new Proxy(target, {
  has(t, k) { log.push("has " + String(k)); return k in t; },
  get(t, k) { log.push("get " + String(k)); return t[k]; },
});\n`;

it.each([
  [
    "a method of Reflect chosen by its name",
    `const names = ["has", "get", "ownKeys"];
var out = names.map((name) => String(Reflect[name]({ a: 1 }, "a"))).join();`,
  ],
  [
    "a handler that forwards every trap to Reflect",
    `const log = [];
const proxy = new Proxy([1, 2], new Proxy({}, {
  get: (_, trap) => (target, ...rest) => { log.push(trap); return Reflect[trap](target, ...rest); },
}));
proxy.length = 1;
proxy.x = 5;
delete proxy.x;
var out = [...log, proxy.length].join();`,
  ],
  [
    "Reflect.set as a value, with a proxy and with an object as the Receiver",
    `const log = [], set = Reflect.set, other = {};
const proxy = new Proxy({}, {
  set(t, k, v, receiver) { log.push("set"); return set(t, k, v, receiver); },
  getOwnPropertyDescriptor(t, k) { log.push("own"); return Reflect.getOwnPropertyDescriptor(t, k); },
  defineProperty(t, k, d) { log.push("define " + Object.keys(d)); return Reflect.defineProperty(t, k, d); },
});
proxy.a = 1;
proxy.a = 2;
var out = [...log, set({}, "b", 3, other), other.b, set({ c: 1 }, "c", 4)].join();`,
  ],
  [
    "a proxy as the attributes of a define",
    `${LOGGING}for (const object of [{}, [], new Proxy({}, {})]) {
  Object.defineProperty(object, "x", logging({ value: 3, enumerable: true }));
  log.push(object.x, Object.keys(object), Object.getOwnPropertyDescriptor(object, "x").writable);
}
log.push(Reflect.defineProperty({}, "y", logging({ get() { return 1; } })));
var out = log.join();`,
  ],
  [
    "the errors of a define with a proxy or no object as its attributes",
    `const failure = (attributes) => {
  try { Object.defineProperty({}, "x", attributes); } catch (error) { return error.name; }
};
const reported = new Proxy({}, { getOwnPropertyDescriptor: () => new Proxy({ value: 1, configurable: true }, {}) });
const thrower = new Proxy({}, { has() { throw new RangeError("has"); } });
var out = [failure(new Proxy({ get: 1 }, {})), failure(new Proxy({ get() {}, value: 1 }, {})), failure(thrower), failure(1), Reflect.getOwnPropertyDescriptor(reported, "x").value].join();`,
  ],
  [
    "break and continue in the finally of a generator's do-while",
    `const run = (generator) => { const { value, done } = generator.next(); return value + " " + done; };
var out = [
  run((function* () { do try { return 1; } finally { break; } while (false); return 2; })()),
  run((function* () { do try { return 1; } finally { continue; } while (false); return 3; })()),
  run((function* () { do { break; } while (yield 4); return 5; })()),
  run((function* () { do { if (out) continue; yield 6; } while (true); })()),
].join();
var out;`,
  ],
  [
    "for-in over a string",
    `const keys = (text) => { const list = []; for (const key in String(text)) list.push(key + text[key]); return list; };
let last;
for (last in "abc");
var text = "pq", held = { text: "r" }, missing;
for (const key in text) last += key;
for (const key in held.text.concat("s")) last += key;
for (const key in missing) last += key;
String.prototype.added = 1;
var out = [...keys("xyz"), "|", ...keys(""), last].join();
delete String.prototype.added;`,
  ],
])("agrees with node: %s", async (_label, source) => agreesWithNode(source, true, runnerOptions()), SLOW);
