// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { ownThisEscapes } from "../src/shared/body-references-own-this.js";

const parse = (text: string) => ts.createSourceFile("script.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const aliases = new Set(["globalThis"]);

it.each([
  ["var local=1;", false],
  ["function local(){return this;}", false],
  ["this", true],
  ["() => this", true],
  ["eval('this')", true],
  ["class C extends this.Base {}", true],
  ["({[this.x](){}})", true],
] as const)("checks the receiver of the held source %s", (text, expected) => {
  const scope = parse('eval("body");');
  const call = (scope.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
  expect(ownThisEscapes(scope, aliases, undefined, new Map([[call, parse(text)]]))).toBe(expected);
});
it.each(['eval("body"); eval("body");', 'eval("body"); save(this);', 'eval("body"); (() => this)();'])(
  "preserves other escape routes in %s",
  (text) => {
    const scope = parse(text);
    const first = (scope.statements[0] as ts.ExpressionStatement).expression as ts.CallExpression;
    expect(ownThisEscapes(scope, aliases, undefined, new Map([[first, parse("var x;")]]))).toBe(true);
  },
);
