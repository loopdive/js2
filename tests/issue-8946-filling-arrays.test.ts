// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8946 — An array that is filled from its end, or in any other order, answers what JavaScript answers at every moment.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const HELPERS = `function show(v) { return v === null ? "null" : v === 0 && 1 / v < 0 ? "-0" : typeof v == "object" ? "[" + v.join() + "]" : String(v); }
function all(a) { let s = a.length + ":"; for (let i = -1; i <= a.length; i++) s += (i in a ? "" : "~") + show(a[i]) + " "; return s; }
function say(...v) { print(v.map(show).join(" ")); }
function put(a, i, v) { a[i] = v; return a; }
`;

/** What happens to the array \`a\` whose elements 3 to 5 of 0 to 5 are there. */
const MOMENTS: Readonly<Record<string, string>> = {
  nothing: "",
  "the last holes close": "put(a, 0, 'x'); put(a, 2, 'y'); say(all(a)); put(a, 1, 'z');",
  "a write to an element, and undefined": "put(a, 4, 9); put(a, 1, undefined); say(a.indexOf(undefined));",
  "null, in a hole": "put(a, 2, null); put(a, 1, 1); put(a, 0, 0);",
  "null, over an element": "put(a, 4, null); put(a, 0, 0);",
  "an element behind the end": "put(a, 6, 6); put(a, 9, 9); put(a, 0, 0);",
  "an element far away": "put(a, 5000, 1); say(a.length); a.length = 7;",
  "an element at the last index there is":
    "put(a, 4294967294, 1); put(a, 1, 1); say(a.length, a[1], a[2]); a.length = 6;",
  "a shorter length, then a longer one": "a.length = 4; put(a, 1, 1); a.length = 6;",
  "a longer length": "a.length = 8; put(a, 6, 6);",
  deletions: "say(delete a[1], delete a[4], delete a[5]); put(a, 1, 1);",
  "its keys": "for (const k in a) say(k); say(Object.keys(a), Object.getOwnPropertyNames(a).join()); put(a, 0, 1);",
  "a question by text":
    "say(a.hasOwnProperty('3'), a.hasOwnProperty('2'), a['4'], a['1']); put(a, '2', 7); put(a, 1, 7);",
  "a name, -1 and 1.5 as keys":
    "put(a, 'x', 1); put(a, -1, 2); put(a, 1.5, 3); say(a.x, a[-1], a[1.5], Object.keys(a).join());",
  "push, pop, shift and unshift": "a.push(1); say(a.pop(), a.pop(), a.shift(), a.unshift(7));",
  "a callback that fills it":
    "a.forEach((v, i) => { say(i, v); if (i === 3) { put(a, 0, 'late'); put(a, 5, 'new'); } });",
  "methods that make another array":
    "say(all(a.slice(1)), all(a.concat([1])), all(a.map((v) => v + 1)), a.join('-'), all([...a]), JSON.stringify(a));",
  "methods that move elements":
    "a.reverse(); say(all(a)); a.sort(); say(all(a)); a.splice(1, 2, 'p'); say(all(a)); a.fill(0, 2);",
  "a property with attributes":
    "Object.defineProperty(a, 1, { value: 1 }); try { put(a, 1, 2); } catch (e) { say(e instanceof TypeError); } put(a, 0, 0);",
  "an accessor":
    "let got = 0; Object.defineProperty(a, 2, { get() { return ++got; }, set(v) { got += v; }, configurable: true }); put(a, 2, 5); say(a[2]); put(a, 0, 0);",
  "a closed one":
    "Object.preventExtensions(a); try { put(a, 1, 1); } catch (e) { say(e instanceof TypeError); } put(a, 4, 'w');",
  "a frozen one":
    "Object.freeze(a); for (const i of [1, 4]) try { put(a, i, 1); } catch (e) { say(e instanceof TypeError); }",
  "another prototype":
    "Object.setPrototypeOf(a, { 1: 'inherited', set 2(v) { say('setter', v); } }); say(a[1]); put(a, 2, 2); put(a, 1, 1); a = Array.from(a);",
  "a length nobody can write":
    "Object.defineProperty(a, 'length', { writable: false }); for (const i of [6, 1]) try { put(a, i, 1); } catch (e) { say(e instanceof TypeError); }",
  "a sealed one":
    "Object.seal(a); for (const i of [1, 4]) try { put(a, i, 1); } catch (e) { say(e instanceof TypeError); } say(Reflect.deleteProperty(a, 4), Object.isSealed(a));",
  "indices that 32 bits do not hold":
    "say(a[4294967296 + 4], a[4294967295], a[2147483648 + 4]); put(a, 4294967296 + 1, 'far'); say(a[1], a.length);",
  "a write that ends elsewhere":
    "const o = {}; say(Reflect.set(a, 1, 'q', o), Reflect.set(a, 4, 'q', o), Object.keys(o).join(), Reflect.set({}, 1, 'q', a));",
  "a walk that fills it": "for (const k in a) { say(k); put(a, 0, k); put(a, 1, k); }",
  "an object that inherits from it":
    "const o = Object.create(a); say(o[3], o[1], 4 in o); o[1] = 'own'; o[4] = 'o4'; say(all(a), o[1], o[4], o.length);",
};

const START: Readonly<Record<string, string>> = {
  "an empty array": "let a = []; for (let i = 5; i > 2; i--) put(a, i, i / 2);",
  "a new array with a length": "let a = new Array(6); put(a, 4, 2); put(a, 5, 2.5); put(a, 3, 1.5);",
  "an array with elements": "let a = [0, 1]; a.length = 0; put(a, 5, 2.5); put(a, 3, 1.5); put(a, 4, 2);",
};

describe.each(Object.entries(START))("#8946 %s", (_, start) => {
  it(
    "answers as node",
    () =>
      printsAsNode(
        HELPERS +
          Object.values(MOMENTS)
            .map((moment, n) => `{ ${start} say(${n}, all(a)); ${moment} say(all(a)); }`)
            .join("\n"),
        BACKENDS,
      ),
    600_000,
  );
});

it(
  "#8946 keeps the elements it had, asks a prototype that gets an index later, and grows again and again",
  () =>
    printsAsNode(
      `${HELPERS}
const a = ["p", null], b = ["q", "r"], c = [];
put(a, 4, 1); put(b, 4, 1); put(b, 3, 2);
say(all(a), all(b)); put(b, 2, 3); b.push("end"); say(all(b));
for (let round = 1; round < 6; round++) { for (let i = 7 * round; i >= 0; i--) put(c, i, i * round); say(all(c)); c.push(round); }
put(a, 7, 7); const d = put([], 3, 3);
let seen = "";
Object.defineProperty(Array.prototype, 1, { get() { return "proto"; }, set(v) { seen += v; }, configurable: true });
say(d[1], all(d)); put(d, 1, "s"); put(d, 0, 0); put(d, 2, 2); say(all(d), seen);
say(all(put([], 2, 1)));
delete Array.prototype[1];
put(d, 1, 1); say(all(d));`,
      BACKENDS,
    ),
  600_000,
);

it(
  "#8946 inherits from a filling array, has a class of its own, and stops at the longest that is filled",
  () =>
    printsAsNode(
      `${HELPERS}
const parent = put(put([], 3, "P3"), 2, "P2"), child = put([], 5, 5);
Object.setPrototypeOf(child, parent);
say(child[2], child[3], child[1]); put(child, 2, "own"); say(child[2], parent[2], Object.keys(child).join());
class Watched extends Array { get 1() { return "watched"; } set 1(v) { this.seen = v; } }
const w = new Watched(); for (let i = 3; i >= 0; i--) put(w, i, i); say(w.length, w[1], w.seen, Object.keys(w).join());
for (const n of [126, 127, 128, 129]) for (const c of [[], new Array(n)]) {
  for (let i = n - 1; i >= 0; i--) put(c, i, i);
  c.push("end"); say(c.length, c[0], c[n - 1], c[n], Object.keys(c).length);
}
Object.defineProperty(Array.prototype, 2, { value: "fixed", writable: false, configurable: true });
const r = put([], 4, 4);
for (const c of [r, []]) try { put(c, 2, 2); } catch (e) { say(e instanceof TypeError, c[2], Object.keys(c).join()); }`,
      BACKENDS,
    ),
  600_000,
);

it("#8946 moves no element into the table while it fills an array from its end", async () => {
  const source = `function fill(a, n) { while (--n >= 0) a[n] = n; return a; }\nvar out = fill([], 9)[4];`;
  const { success, wat } = await compile(source, { ...runnerOptions(), emitWat: true });
  expect(success).toBe(true);
  const set = watCallTargets(wat!, watFunction(wat!, "native-realm:source-objects:js.object.set-index"));
  expect(set.some((name) => name.endsWith(":fill"))).toBe(true);
}, 600_000);
