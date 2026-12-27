// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9703) `structuredClone`. The program also runs in Node, whose answers are the reference.
import { expect, it } from "vitest";
import { answerOf } from "./helpers/child-compile.js";

const PROGRAM = `
const errorOf = (run) => { try { run(); return "no error"; } catch (error) { return error.name + error.code; } };
const cases = {
  data: () => structuredClone([{ a: 1, b: [null, undefined, true, "x", 10n], c: { d: -0 } }]),
  same: () => { const o = { list: [1] }; o.me = o; o.again = o.list; const c = structuredClone(o); return [c !== o, c.me === c, c.again === c.list, c.list !== o.list]; },
  holes: () => { const a = [1, , 3]; a.more = 4; const c = structuredClone(a); return [c.length, 1 in c, c.more]; },
  map: () => { const c = structuredClone(new Map([["a", { n: 1 }], [2, new Set([3])]])); return [c.size, c.get("a").n, c.get(2).has(3)]; },
  date: () => structuredClone(new Date(5)).getTime(),
  regexp: () => { const r = /a+/gi; r.lastIndex = 3; const c = structuredClone(r); return [c.source, c.flags, c.lastIndex]; },
  error: () => { const c = structuredClone(new RangeError("m", { cause: { a: 1 } })); return [c instanceof RangeError, c.name, c.message, c.cause.a, Object.keys(c).length]; },
  exception: () => { const c = structuredClone(new DOMException("m", "AbortError")); return [c.name, c.code, c instanceof DOMException]; },
  wrappers: () => [new Number(3), new String("s"), new Boolean(false), Object(2n)].map((w) => { const c = structuredClone(w); return typeof c + String(c); }),
  bytes: () => { const v = new Uint16Array([1, 2, 3, 4]).subarray(1, 3); const c = structuredClone(v); v[0] = 9; return [c.length, c[0], c.byteOffset, c.buffer.byteLength, c instanceof Uint16Array]; },
  shared: () => { const b = new ArrayBuffer(4); const c = structuredClone({ a: new Uint8Array(b), d: new DataView(b, 1, 2) }); return [c.a.buffer === c.d.buffer, c.d.byteLength, c.d.byteOffset]; },
  resizable: () => { const c = structuredClone(new ArrayBuffer(2, { maxByteLength: 8 })); return [c.resizable, c.byteLength, c.maxByteLength]; },
  classless: () => { const b = new Uint8Array([6]).buffer; b.constructor = { get [Symbol.species]() { throw 1; } }; return new Uint8Array(structuredClone(b))[0]; },
  transfer: () => { const b = new Uint8Array([7, 8]).buffer; const c = structuredClone({ b }, { transfer: [b] }); return [b.byteLength, b.detached, new Uint8Array(c.b)[1]]; },
  classes: () => { class P { x = 1; get y() { return 2; } #z = 3; } const c = structuredClone(new P()); return [c.x, c.y, Object.getPrototypeOf(c) === Object.prototype]; },
  getters: () => structuredClone({ get a() { return 5; }, [Symbol("s")]: 1 }),
  refused: () => [() => {}, Symbol("q"), { f() {} }, new WeakMap(), Promise.resolve(), [Symbol.iterator]].map((v) => errorOf(() => structuredClone(v))),
  given: () => { const b = new ArrayBuffer(1); return [errorOf(() => structuredClone(1, { transfer: [b, b] })), errorOf(() => structuredClone(() => {}, { transfer: [b] })), b.detached, errorOf(() => structuredClone(1, { transfer: [{}] }))]; },
  calls: () => [errorOf(() => structuredClone()).slice(0, 9), structuredClone(1, null), structuredClone.name],
};
const plain = (key, value) =>
  typeof value === "bigint" ? value + "n" : value === undefined ? "undefined" : Object.is(value, -0) ? "-0" : value;
const answers = Object.entries(cases).map(([name, run]) => {
  try { return name + ": " + JSON.stringify(run(), plain); } catch (error) { return name + " throws " + error.name; }
});
export function start() { return 0; }
export function answer() { return answers.join("|"); }
`;

it("#9703 clones as Node does", async () => {
  const expected = new Function(`${PROGRAM.replace(/^export /gm, "")}; return answer();`)() as string;
  expect(expected).not.toContain(" throws ");
  expect((await answerOf(PROGRAM)).split("|")).toEqual(expected.split("|"));
}, 200_000);
