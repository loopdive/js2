// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9602 — An array whose elements lie far apart, as a table by growing ids, answers what JavaScript answers.
import { describe, it } from "vitest";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const HELPERS = `function show(v) { return v === null ? "null" : typeof v === "object" ? "{" + v.id + "}" : String(v); }
function put(a, i, v) { a[i] = v; return a; }
function at(a, i) { return show(a[i]) + (i in a ? "" : "~"); }
function say(...v) { print(v.map(String).join(" ")); }
function sum(a) { let n = 0, s = 0; a.forEach((v, i) => { n++; s += i; }); return a.length + ":" + n + ":" + s; }
`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "a table by growing ids": `
    const links = [];
    const linksOf = (id) => links[id] || (links[id] = { id });
    for (let round = 0; round < 3; round++) for (let id = 70001; id < 90000; id += 7) linksOf(id);
    say(links.length, at(links, 70001), at(links, 70002), at(links, 89999), at(links, 0), at(links, 90001)); say(sum(links));`,
  "a window that grows down and up": `
    const a = [];
    for (let i = 0; i < 900; i++) put(a, i % 2 ? 5000 + i : 5000 - i, i);
    say(sum(a), at(a, 4102), at(a, 4101), at(a, 5899), at(a, 5900), at(a, 5001));
    put(a, 3, "low"); say(sum(a), at(a, 3), at(a, 4102));`,
  "down to index 0, where it closes": `
    const a = [];
    for (let i = 40; i >= 0; i--) put(a, i, i);
    say(sum(a), a.join(""));
    a.push(41); say(sum(a));`,
  "a hole again and again, and a null among the elements": `
    const pairs = (n, first) => { const a = [first]; for (let i = 1; i < n; i += 2) { put(a, i + 1, i); put(a, i, i); } return a; };
    for (const n of [9, 127, 131, 301, 1001]) { const a = pairs(n, 0); say(sum(a), at(a, n - 1), at(a, n + 1)); }
    const b = pairs(301, null); say(sum(b), at(b, 0), at(b, 300));
    const c = pairs(201, 0); for (let i = 201; i < 500; i++) put(c, i, i); put(c, 900, 1); say(sum(c), at(c, 499), at(c, 500));`,
  "an element too far away": `
    const a = [];
    for (let i = 0; i < 20; i++) put(a, 100 + 2 * i, i);
    put(a, 1000000, "far"); say(sum(a), at(a, 100), at(a, 101), at(a, 1000000));
    put(a, 101, "new"); say(sum(a), at(a, 101));`,
  "two elements as far apart as places allow, and one place more": `
    for (const far of [143, 144, 145, 146]) {
      const up = put(put([], 0, "a"), far, "b"); say(sum(up), at(up, 0), at(up, 1), at(up, far), at(up, far + 1));
      const down = put(put([], 1000 + far, "b"), 1000, "a"); say(sum(down), at(down, 1000), at(down, 999), at(down, 1000 + far));
      put(up, 1, "c"); put(down, 1001, "c"); say(sum(up), sum(down), at(up, 1), at(down, 1001));
    }`,
  "the largest indices": `
    for (const i of [1073741822, 1073741823, 1073741824, 2147483647, 2147483648, 4294967294, 4294967295, 4294967296]) {
      const a = put([], i, "x"); say(i, a.length, at(a, i), at(a, i - 1), at(a, i + 1), Object.keys(a).length);
    }`,
  "a prototype that has an index": `
    const a = []; put(a, 300, 1); say(at(a, 7), at(a, 301));
    Array.prototype[7] = "inherited"; say(at(a, 7), at(a, 301)); put(a, 7, "own"); say(at(a, 7));
    delete Array.prototype[7]; say(at(a, 7), at([], 7));
    Object.prototype[301] = "top"; say(at(a, 301), at([1], 301)); delete Object.prototype[301]; say(at(a, 301));`,
  "its own prototype and a getter above it": `
    const a = []; put(a, 200, 1); Object.setPrototypeOf(a, { 5: "five" }); say(a[5], a[6], 5 in a, a[200]);
    const b = []; put(b, 200, 1);
    Object.setPrototypeOf(b, Object.create({ get 9() { return "got from " + (this === b); }, set 9(v) { say("set", v); } }));
    say(b[9], 9 in b, b[200]); b[9] = 1; say(b[9], Object.keys(b).join());`,
  "length, deletion and enumeration": `
    const a = []; for (let i = 500; i < 540; i += 3) put(a, i, i);
    a.length = 520; say(sum(a), at(a, 518), at(a, 521)); a.length = 600; say(sum(a), at(a, 521));
    delete a[503]; say(sum(a), at(a, 503)); put(a, 503, "again"); say(Object.keys(a).join());
    let keys = ""; for (const k in a) keys += k + " "; say(keys);`,
  "null and undefined as elements": `
    const a = []; put(a, 300, undefined); say(at(a, 300), at(a, 299)); put(a, 310, null); say(at(a, 310), at(a, 300), sum(a));`,
  "moves, copies and searches": `
    const a = []; for (let i = 150; i < 170; i += 2) put(a, i, i);
    say(a.indexOf(160), a.includes(undefined), a.findIndex((v) => v === 160), a.lastIndexOf(168), a.slice(149, 153).length);
    a.shift(); say(sum(a), at(a, 149)); a.unshift(1, 2); say(sum(a), at(a, 0), at(a, 151)); a.reverse(); say(sum(a));
    a.splice(0, 5); say(sum(a)); const c = a.concat([1]); say(sum(c)); a.sort(); say(sum(a), at(a, 0));`,
  "a frozen one, and one that takes no more": `
    const a = Object.freeze(put([], 200, 1)); try { put(a, 5, 1); } catch (e) { say(e instanceof TypeError); } say(sum(a));
    const b = Object.preventExtensions(put([], 200, 1)); try { put(b, 5, 1); } catch (e) { say(e instanceof TypeError); }
    put(b, 200, 2); say(sum(b), at(b, 200));`,
};

describe("#9602 arrays with gaps", () => {
  it.each(Object.entries(PROGRAMS))(
    "%s",
    async (_, program) => {
      await printsAsNode(HELPERS + program, BACKENDS);
    },
    240_000,
  );
});
