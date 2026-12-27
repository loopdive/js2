// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10188: a program that asks `globalThis.Deno` whether there is one runs without it, as supports-color does. One that
 * uses it unasked is still refused by name.
 */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

itAnswersAsNode([
  [
    "a global of another runtime is asked for",
    `const own = ["a", "--color"];
     const flag = (name, argv = globalThis.Deno ? globalThis.Deno.args : own) => argv.indexOf(name);
     export function conditional() { return flag("--color"); }
     export function chain() { return typeof globalThis.Deno?.args; }
     export function and() { return !globalThis.Bun || globalThis.Bun.version; }
     export function statement() { if (globalThis["Deno"]) { return globalThis.Deno.cwd(); } return "none"; }`,
    { conditional: [], chain: [], and: [], statement: [] },
  ],
]);

it.each([
  "export const f = () => globalThis.Deno.args;",
  "export const f = () => (globalThis.Bun ? 1 : globalThis.Deno.pid);",
  "export const f = () => (globalThis.Deno.args ? 1 : 2);",
])("is refused where nothing asks: %s", async (source) => {
  const { errors } = await compile(source, { fileName: "m.js", allowJs: true });
  expect(errors.map(({ message }) => message)).toEqual([expect.stringContaining("does not support 'Deno'")]);
});
