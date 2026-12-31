// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function consume(value: any): number { return value ? 1 : 0; }
const target = { x: 1 };
const direct = new Proxy(target, {});
const revocable = Proxy.revocable(target, {});
consume(direct);
consume(revocable);
export function test(): number { return 1; }
`,
  `
class Consumer { constructor(value: any) { void value; } }
const a = new Proxy([1], {});
const b = new Proxy([2], {});
const c = new Proxy({ x: 3 }, {});
Array.prototype.push.call(a, 2);
Array.prototype.push.apply(b, [3]);
new Consumer(c);
export function test(): number { return 1; }
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
const target = { x: 1 };
const paren = new Proxy(target, {});
const asExpr = new Proxy(target, {});
const asserted = new Proxy(target, {});
const nonNull = new Proxy(target, {});
const satisfiesExpr = new Proxy(target, {});
consume((paren));
consume(asExpr as any);
consume(<any>asserted);
consume(nonNull!);
consume(satisfiesExpr satisfies { x: number });
export function test(): number { return 1; }
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
const p = new Proxy({ x: 1 }, { get: function () { return 7; } });
function nested(): void {
  const p = new Proxy({ x: 2 }, {});
  consume(p);
}
nested();
export function test(): number { return p.x; }
`,
  `
const p = new Proxy({ x: 1 }, { get: function () { return 7; } });
export function test(): number { return p.x; }
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
const p = Proxy.revocable({ x: 1 }, {}).proxy;
consume(p);
export function test(): number { return 1; }
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
const p = new Proxy({ x: 1 }, { get: function () { return 7; } });
const alias = p;
consume(alias);
export function test(): number { return p.x; }
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
const p = new Proxy({ x: 1 }, {});
consume(p);
export function test(): number { return 1; }
`,
  `
const iterable: any = {};
let nextResult = { value: 23, done: false };
const lastResult = { value: 0, done: true };
const iterator = {
  next: function() {
    const result = nextResult;
    nextResult = lastResult;
    return result;
  },
};
const proxiedIterator = new Proxy(iterator, {
  get: function(target: any, name: any) { return target[name]; },
});
iterable[Symbol.iterator] = function() { return proxiedIterator; };

export function test(): number {
  let total = 0;
  for (const value of iterable) total += value;
  return total;
}
`,
  `
function consume(value: any): number { return value ? 1 : 0; }
export function memberOnly(): number {
  const p = new Proxy({ x: 1 }, { get: function () { return 7; } });
  return p.x;
}
export function escaping(): number {
  const p = new Proxy({ x: 1 }, {});
  return consume((p as any)!);
}
`,
];

describe("#4754 module-global Proxy escape gate", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
