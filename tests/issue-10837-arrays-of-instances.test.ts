// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10837: an array whose elements are instances of sealed constructors has a vector of references to them. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, checkModules, engineAnswerOf, hadInstanceArrays, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** Two constructors without a common parent, and a way to see which object, null or undefined an element is. */
const PROGRAM = `
  function P(n) { this.n = n; this.next = null; }
  P.prototype.name = function () { return "P" + this.n; };
  function Q(n) { this.n = n; this.label = "q" + n; }
  Q.prototype.name = function () { return this.label; };
  var p = new P(1), q = new Q(2), r = new P(3);
  p.next = r;
  function show(a) {
    var out = [];
    for (var i = 0; i < a.length; i++) out.push(a[i] === undefined ? "u" : a[i] === null ? "null" : a[i].name());
    return "[" + out.join() + "]";
  }
  function at(a, i) { return a[i]; }
  function put(a, v) { a.push(v); return a.length; }`;

/** What a use of the array puts there besides instances. Each makes the elements another set of types. */
const ABSENT = {
  "nothing else": "q",
  undefined: "undefined",
  null: "null",
  "null or undefined": "at([null, undefined], p.n)",
};

async function answersAsEngine(body: string, hasLists = true): Promise<void> {
  const source = `${PROGRAM}\n function test() { ${body} }`;
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
  expect(hadInstanceArrays()).toBe(hasLists);
}

describe.each(Object.entries(ABSENT))("#10837 arrays of instances and %s", TIMEOUT, (_, v) => {
  it("stores, reads, grows and shrinks", async () => {
    await answersAsEngine(`
      var out = [], v = ${v};
      var a = [p, q]; a[1] = v; out.push(show(a), a[1] === v, a[1] == null, a[0] === p, a[5] === undefined);
      var b = []; b[0] = r; b[1] = v; b[2] = p; out.push(show(b));
      var c = [p]; c[4] = v; c[6] = q; out.push(show(c), c[3] === undefined, c[3] === null);
      var d = [p, q, v]; d.length = 1; d[3] = r; out.push(show(d)); d.length = 6; out.push(show(d));
      var e = [p]; e.push(v); var last = e.pop(); out.push(last === v, last === undefined, e.length); e.length = 3; out.push(show(e));
      e.length = 0; out.push(e.pop() === undefined, e.pop() === null, put(e, v), put(e, q), show(e));
      return out.join(";");`);
  });

  it("copies and searches", async () => {
    await answersAsEngine(`
      var out = [], v = ${v}, a = [p, q, r]; a.push(v, p);
      var b = a.slice(1); b.push(r); var c = [...a, q, ...b], d = [r, ...a, ...b]; c.push(v); d.push(v);
      out.push(show(a), show(b), show(c), show(d));
      out.push(a.includes(v), a.includes(r), a.includes(null), a.includes(undefined), a.includes(new P(1)), a.includes(7));
      for (var e of b) out.push(e ? e.n : e === null);
      return out.join(";");`);
  });

  it("searches and visits what is no hole", async () => {
    // These pass a hole over, which such an array does not tell from undefined.
    const hasLists = !v.includes("undefined");
    await answersAsEngine(
      `var out = [], v = ${v}, a = [p, q, r]; a.push(v, p);
       out.push(a.indexOf(v), a.indexOf(r), a.indexOf(null), a.indexOf(new P(1)));
       a.forEach(function (e, i) { out.push(i + (e ? e.name() : e === null)); });
       out.push(a.filter(function (e) { return e; }).length, a.map(function (e) { return e ? e.n : 0; }).join());
       return out.join(";");`,
      hasLists,
    );
  });

  it("turns around and fills (#10831)", async () => {
    await answersAsEngine(`
      var out = [], v = ${v}, a = [p, q, r]; a.push(v);
      out.push(show(a.reverse()), a[0] === v, show(a.fill(q, 1, -1)), show(a.fill(v, 2)), a[3] === v, a[3] == null);
      a[6] = p; out.push(show(a), a[5] === undefined, a[5] === null);
      return out.join(";");`);
  });

  it("passes elements between arrays, fields, parameters and functions", async () => {
    await answersAsEngine(`
      function Stack() { this.items = []; this.top = null; }
      Stack.prototype.push = function (e) { this.items.push(e); this.top = e; return this; };
      Stack.prototype.pop = function () { var e = this.items.pop(); this.top = this.items[this.items.length - 1]; return e; };
      Stack.prototype.moveTo = function (other) { while (this.items.length > 0) other.push(this.pop()); return other; };
      var out = [], v = ${v}, s = new Stack().push(p).push(v).push(q), t = s.moveTo(new Stack());
      out.push(show(t.items), show(s.items), s.top === undefined, t.top === p, s.pop() === undefined, t.pop() === p, t.top === v);
      var x = t.pop(); out.push(x === v, x === null, x === undefined, typeof x, x ? x.name() : "none");
      function each(a, f) { for (var i = 0; i < a.length; i++) f(a[i], i); }
      each(s.push(v).push(r).items, function (e, i) { out.push(i, e ? e.name() : e === null); });
      var held = [p]; held[2] = v; (function () { held.push(q); held[0] = held[2]; })(); out.push(show(held));
      return out.join(";");`);
  });
});

describe("#10837 arrays of instances", TIMEOUT, () => {
  it.each([
    [
      "one that never changes",
      "var a = [p, q, r], s = ''; for (var i = 0; i < 4; i++) s += a[i] ? a[i].name() : a[i]; return s;",
    ],
    [
      "one that never changes, with null",
      "var a = [p, null, r], s = ''; for (var i = 0; i < 4; i++) s += a[i] ? a[i].name() : a[i]; return s;",
    ],
    ["one with holes", "var a = [p, , r]; a.push(q); return show(a) + a.length;"],
    ["one with holes and null", "var a = [p, , null]; a[5] = q; return show(a) + a.length;"],
    ["new Array of a length", "var a = new Array(4); a[1] = p; return show(a) + a.length;"],
    ["new Array of a length, with null", "var a = new Array(3); a[0] = null; a[1] = p; return show(a) + a.length;"],
    [
      "arrays in arrays",
      "var a = [[p], [q, null]]; a[0].push(r); a[1].push(p); return show(a[0]) + show(a[1]) + a.length;",
    ],
    [
      "a walk from object to object",
      "var a = [p], out = ''; for (var e = a[0]; e; e = e.next) out += e.name(); return out;",
    ],
    ["a swap", "var a = [p, null, q], t = a[0]; a[0] = a[1]; a[1] = a[2]; a[2] = t; return show(a);"],
    [
      "a condition",
      "var a = [p, null], b = [q]; b.push(r); a.push(q); function pick(c) { return c ? a : b; } return show(pick(a.length)) + show(pick(0));",
    ],
  ])("answers as the engine for %s", async (_, body) => {
    await answersAsEngine(body);
  });

  it.each([
    ["numbers", "var a = [p, 1]; a.push(q); return a[0].name() + a[1] + a.length;"],
    ["a text", "var a = [p]; a.push('x'); return a[0].name() + a[1];"],
    ["null alone", "var a = [null]; a.push(null); return String(a[0]) + a.length;"],
  ])("holds dynamic values beside %s", async (_, body) => {
    await answersAsEngine(body, false);
  });

  it("gives an array the form of another that it meets", async () => {
    await answersAsEngine(
      `function pick(c) { var a = [p, q], b = ["text"]; a.push(r); b.push(p); return c ? a : b; }
       var x = pick(true), y = pick(false); return show(x) + y[0] + y[1].name();`,
      false,
    );
  });

  it.each(["q", "undefined", "null", "at([null, undefined], p.n)"])("orders them, with %s", async (v) => {
    await answersAsEngine(`
      var a = [r, q, p], v = ${v}, seen = 0; a.push(v, new P(0), v); a[8] = p;
      a.sort(function (x, y) { seen++; return x && y ? x.n - y.n : x ? -1 : y ? 1 : 0; });
      return show(a) + (seen > 0) + show([p, r, q].sort(function (x, y) { return y.n - x.n; }));`);
  });

  it("joins, concatenates and prints them as dynamic values", async () => {
    await answersAsEngine(
      `var a = [r, p, null]; a.push(new P(2)); 
       return show(a) + show(a.splice(1, 2)) + show(a.reverse()) + a.shift() + a.unshift(q) + show(a.concat([r], a)) + a.join() + JSON.stringify(a);`,
      false,
    );
  });

  it("keeps undefined in an array with null without an object for each", async () => {
    const source = `${PROGRAM}
      function last(a) { var e = a.pop(); a.push(e); return e; }
      function test() { var a = [p, null]; a.push(q); return last(a).name(); }`;
    const { answer, text } = await answerAndTextOf(source, "last");
    expect(answer).toBe(engineAnswerOf(source));
    expect(hadInstanceArrays()).toBe(true);
    expect(text).not.toContain("extern.convert_any");
  });

  it.each(["standalone", "linear"] as const)("works in modules for %s", async (target) => {
    await checkModules(
      {
        "node.mjs":
          "export class Node { constructor(n) { this.n = n; this.out = []; } to(o) { this.out.push(o); return this; } }",
        "main.mjs": `import { Node } from "./node.mjs";
          export function test() {
            const a = new Node(1), b = new Node(2).to(a).to(null), all = [a, b]; a.to(b); all.push(a.out[0].out[0]);
            return all.map((e) => e.n).join() + b.out[1] + b.out[2] + b.out.length;
          }`,
      },
      ["Node"],
      target,
    );
  });
});
