// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10167) The value of a class field is parsed without [Await] (§15.7 FieldDefinition), and in a Module `await` is no name
// anywhere (§13.1.1).
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { ts } from "../src/ts-api.js";

const errorsOf = (text: string, goal: { moduleGoal: true } | { scriptGoal: true }): string[] =>
  detectEarlyErrors(ts.createSourceFile("a.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS), goal).map(
    ({ message }) => message,
  );

const SCRIPTS: readonly (readonly [text: string, isValid: boolean])[] = [
  ["async function f() { return class { x = await; }; }", true],
  ["async () => class { static x = await; };", true],
  ["async () => class { [await] = 1; };", false],
  ["async () => class { x = await 1; };", false],
  ["async () => class { x = async () => await 1; };", true],
  ["async () => class { x = async () => await; };", false],
  ["async () => { await 1; class C { x = 1; } await 2; };", true],
];

const MODULES: readonly (readonly [text: string, isValid: boolean])[] = [
  ["function f() { await; }", false],
  ["class C { x = await; }", false],
  ["async () => class { x = await 1; };", false],
  ["class C { x = await 1; }", false],
  ["const o = { await: 1 }; o.await; await 1;", true],
];

describe("#10167 `await` in the value of a class field", () => {
  it.each(SCRIPTS)("in a script: %s", (text, isValid) => {
    expect(errorsOf(text, { scriptGoal: true }).length === 0).toBe(isValid);
  });

  it.each(MODULES)("in a module: %s", (text, isValid) => {
    expect(errorsOf(text, { moduleGoal: true }).length === 0).toBe(isValid);
  });
});
