// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { textsOf } from "./helpers/program-on-package.js";

const DECLARATIONS = `
  class C0 {} class C1 {} class C2 {}
  class PD { ident() { return "pd"; } }
  const ctors = [Uint8Array, Int16Array];
  const x = new PD();
  const bytesOf = (value) => value.BYTES_PER_ELEMENT;
  const viewOf = (ctor, ...args) => new ctor(...args);
  const describe = (made) => typeof made + ":" + (made && made.ident ? made.ident() : "no-ident");`;

const TEXTS = [
  ["bytesOf(x)", "undefined"],
  ["bytesOf(ctors[1])", "2"],
  ["typeof x.prototype", "undefined"],
  ['Object.getOwnPropertyDescriptor(x, "BYTES_PER_ELEMENT")', "undefined"],
  ['Object.prototype.hasOwnProperty.call(x, "prototype")', "false"],
  ["typeof ctors[1].prototype", "object"],
  [
    'JSON.stringify(Object.getOwnPropertyDescriptor(ctors[0], "BYTES_PER_ELEMENT"))',
    '{"value":1,"writable":false,"enumerable":false,"configurable":false}',
  ],
  ["describe(viewOf(PD, new ArrayBuffer(8)))", "object:pd"],
  ["describe(viewOf(PD))", "object:pd"],
  ["viewOf(Int16Array, new ArrayBuffer(8)).length", "4"],
] as const;

describe("#6626 — a class without fields is not taken for a typed array constructor", () => {
  it("reads and constructs both by what they are", async () => {
    const expressions = TEXTS.map(([expression]) => expression);
    const answers = await textsOf(expressions, DECLARATIONS);
    expect(expressions.map((expression, index) => [expression, answers[index]])).toEqual(TEXTS);
  });
});
