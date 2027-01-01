// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10795: a function object that no call runs has no code, so the body gets only what the direct calls pass. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, check, engineAnswerOf, idleObjects, POINT, REPORT, run } from "./helpers/sealed-programs.js";

const LIST = `
function List() { this.items = []; this.n = 0; }
List.prototype.push = function (v) { this.items.push(v); this.n = this.n + 1; };
List.prototype.at = function (i) { var v = this.items[i]; return v === undefined ? null : v; };
List.prototype.size = function () { return this.items.length; };
`;
const BASE = `${REPORT}
${POINT}
P.prototype.plus = function (n) { return this.x + (n === undefined ? 100 : n); };
var p = new P(1, 2);
export function test() { out = []; t(() => p.plus(5)); BODY; return out.join(); }`;

/** Ways to run `plus` that are direct calls, too. */
const DIRECT: Record<string, string> = {
  "another holder": `var o = { x: 50, plus: p.plus }; t(() => o.plus(1))`,
  "`new`": `t(() => typeof new p.plus(3))`,
  "a sort": `t(() => [3, 1, 2].sort((a, b) => p.plus(a) - p.plus(b)))`,
};

/** Other ways to run \`plus\` than the direct call in front of them. */
const OTHER: Record<string, string> = {
  "a callback": `t(() => [1, 2].map(p.plus, p))`,
  "a bound function": `var f = p.plus.bind(p, 4); t(() => f())`,
  "Reflect.apply": `t(() => Reflect.apply(p.plus, p, [6]))`,
  "`apply` with a list": `var list = [7]; t(() => p.plus.apply(p, list))`,
  "a spread argument": `var list = [8]; t(() => p.plus(...list))`,
  "a key that is not spelled": `var key = id("pl") + "us"; t(() => p[key](9))`,
  "an optional call": `t(() => p?.plus(3)); t(() => p.plus?.(3))`,
  "a later call of an optional chain": `p.self = p; var q = id(p); t(() => q?.self.plus(3)); q?.self.plus(3); t(() => id(null)?.self.plus(3))`,
  "a template": "t(() => p.plus`a`)",
  "a value from a list": `var all = [p.plus, id]; t(() => all[0].call(p, 2)); t(() => all[id(1)].call(p, 2))`,
  "a getter": `Object.defineProperty(p, "z", { get: p.plus }); t(() => p.z)`,
  "a conversion": `var o = { x: 5, valueOf: P.prototype.plus }; t(() => o * 2)`,
  "a promise": `Promise.resolve(3).then(p.plus); t(() => 1)`,
  "a replacement": `var f = P.prototype.plus; P.prototype.plus = function (n) { return -f.call(this, n); }; t(() => p.plus(5))`,
};

describe("#10795 function objects that nothing runs", () => {
  it("passes an index as an integer, and keeps the answers", async () => {
    const source = `${LIST}
export function test() {
  var list = new List(), sum = 0;
  for (var i = 0; i < 9; i++) list.push(i * 1.5);
  for (var i = 0; i < list.size(); i++) sum += list.at(i);
  if (list.at(20) === null) sum += 1000;
  return sum;
}`;
    const { answer, text } = await answerAndTextOf(source, "<module-init>__closure_3");
    expect(answer).toBe(engineAnswerOf(source.replace("export ", "")));
    const methods = ["at", "push", "size"].map((name) => `List.prototype.${name}`);
    // The module's entry calls what the program exports.
    expect(idleObjects()).toEqual(["List", ...methods, "test", "unit"]);
    expect(text).toMatch(/^\(func \S+ \(param \(ref null \d+\) i32\)/);
  });

  const isIdleWith = async (body: string): Promise<boolean> => {
    const source = BASE.replace("BODY", () => body);
    const { answer } = await run(source);
    expect(answer).toBe(engineAnswerOf(source.replace("export ", "")));
    return idleObjects().includes("P.prototype.plus");
  };
  it.each(Object.entries(DIRECT))("needs no code for %s", async (_name, body) =>
    expect(await isIdleWith(body)).toBe(true),
  );
  it.each(Object.entries(OTHER))("keeps the code for %s", async (_name, body) =>
    expect(await isIdleWith(body)).toBe(false),
  );

  it("knows constructors, `call` and heirs", () =>
    check(
      `${REPORT}
function A(n) { this.n = n; }
A.prototype.twice = function (k) { return this.n * 2 + k; };
function B(n) { A.call(this, n + 1); this.m = n; }
B.prototype = Object.create(A.prototype);
B.prototype.twice = function (k) { return A.prototype.twice.call(this, k) + this.m; };
B.prototype.nothing = function () {};
A.prototype.nothing = function () { this.n = this.n + 1; };
function test() {
  var all = [new A(1), new B(2), new A(3)];
  for (var i = 0; i < all.length; i++) { all[i].nothing(); t(() => all[i].twice(i)); }
  t(() => B.length + A.name + String(A.prototype.twice).length + typeof B.prototype.twice);
  return out.join();
}`,
      ["A", "B"],
    ));

  it("knows classes", () =>
    check(
      `${REPORT}
class A { #k = 3; constructor(n) { this.n = n; } twice(k) { return this.n * 2 + k + this.#k; } static make(n) { return new A(n); } get half() { return this.n / 2; } }
class B extends A { constructor(n) { super(n + 1); this.m = n; } twice(k) { return super.twice(k) + this.m; } }
function test() {
  var all = [new A(1), new B(2), A.make(3)];
  for (var i = 0; i < all.length; i++) t(() => all[i].twice(i) + all[i].half);
  t(() => A.length + B.name + typeof all[1].twice);
  t(() => A(1));
  t(() => all[0].twice.call(all[1], 5));
  return out.join();
}`,
      ["A", "B"],
    ));
});
