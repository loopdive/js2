// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10736: a call by the name of a `var` that gets its one function after its declaration goes there directly. */
import { describe, expect, it } from "vitest";
import { engineAnswerOf, namedCalls, POINT, run } from "./helpers/sealed-programs.js";

const program = (top: string, body: string): string => `
${POINT}
${top}
export function test() {
  var out = [], a = new P(1, 2);
  function said(x) { out.push(x); return x; }
  function tried(run) { try { said(run()); } catch (e) { said(e instanceof TypeError); } }
  ${body}
  return out.join();
}`;

const DIRECT: Record<string, readonly [top: string, body: string]> = {
  "in a block": [`var f; { f = function (p) { return p.x + 1; }; }`, `said(f(a));`],
  "that starts as null": [`var f = null; f = function (p) { return p.x + 1; };`, `said(f(a));`],
  "that calls itself": [
    `var f, g; { f = function (n) { return n === 0 ? 0 : g(n - 1) + 1; }; g = function (n) { return n === 0 ? 0 : f(n - 1) + 1; }; }`,
    `said(f(9) + a.x);`,
  ],
  "called too early, after its arguments": [
    `var f; function next(p) { return p.x + 1; } function store() { f = next; }`,
    `tried(() => f(said(a)).x); store(); tried(() => f(a));`,
  ],
  "stored by its own argument, which is too late": [
    `var f; function next(p) { return p.x + 1; } function store(p) { f = next; return p; }`,
    `tried(() => f(store(a))); tried(() => f(a));`,
  ],
  "taken away by its own argument, and then for good": [
    `var f; f = function (p) { return p.x + 1; }; function drop(p) { f = undefined; return p; }`,
    `said(f(drop(a))); tried(() => f(said(a)).x);`,
  ],
};

/** The same at a property, whose holder is `this`. */
const HOLDERS: Record<string, readonly [top: string, body: string]> = {
  "a method called too early": [
    `var o = { n: 3, f: undefined }; function next(p) { return p.x + this.n; } function store() { o.f = next; }`,
    `tried(() => o.f(said(a)).x); store(); said(o.f(a));`,
  ],
  "`call` and `apply`, which throw before the arguments": [
    `var f; function next(p) { return p.x + 1; } function store() { f = next; }`,
    `tried(() => f.call(null, said(a))); tried(() => f.apply(null, [said(a)])); store(); said(f.call(null, a)); said(f.apply(null, [a]));`,
  ],
};

const OTHER: Record<string, readonly [top: string, body: string]> = {
  "two functions": [
    `var f; f = function (p) { return p.x + 1; };`,
    `said(f(a)); f = function (p) { return p.y + 5; }; said(f(a));`,
  ],
  "the functions that a call makes": [
    `var f; function store(n) { f = function (p) { return p.x + n; }; }`,
    `store(1); said(f(a)); store(2); said(f(a));`,
  ],
  "a function or a number": [`var f; f = function (p) { return p.x + 1; };`, `said(f(a)); f = 5; tried(() => f(a));`],
};

const answersOf = async ([top, body]: readonly [string, string]) => {
  const source = program(top, body);
  const { answer } = await run(source);
  return { answer, expected: engineAnswerOf(source.replace("export ", "")), isDirect: namedCalls().includes("f") };
};

describe("#10736 a function that a `var` gets later", () => {
  it.each(Object.entries(DIRECT))("%s", async (_name, code) => {
    const { answer, expected, isDirect } = await answersOf(code);
    expect({ answer, isDirect }).toEqual({ answer: expected, isDirect: true });
  });

  it.each(Object.entries(HOLDERS))("%s", async (_name, code) => {
    const { answer, expected } = await answersOf(code);
    expect(answer).toBe(expected);
  });

  it.each(Object.entries(OTHER))("is not one of %s", async (_name, code) => {
    const { answer, expected, isDirect } = await answersOf(code);
    expect({ answer, isDirect }).toEqual({ answer: expected, isDirect: false });
  });
});
