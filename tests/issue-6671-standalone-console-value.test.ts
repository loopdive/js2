// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6671 — `console` as a value: an object whose members are functions with an
// identity of their own, which print however they are called.
import { describe, expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";
import { programOnPackage } from "./helpers/program-on-package.js";

const answerOf = async (names: string, module: string, expression: string) =>
  (await programOnPackage(module, `export function test() { return ${expression}; }`, names)).test!();

describe("#6671 — `console` as a value", () => {
  it("react's console.createTask feature test gets a function to call", async () => {
    const module = `
var createTask = console.createTask ? console.createTask : function () { return null; };
export function probe() {
  try { return createTask("x") === null ? 0 : 5; }
  catch (e) { return e instanceof TypeError ? 2 : 3; }
}
`;
    expect(await answerOf("probe", module, "probe()")).toBe(5);
  });

  it("known members are identity-stable functions, unknown members are undefined", async () => {
    const module = `
export function shape() {
  var n = 0;
  if (typeof console === "object" && console !== null) n += 1;
  if (typeof console.log === "function") n += 10;
  if (typeof console.error === "function" && typeof console.debug === "function") n += 100;
  if (console.noSuchMember === undefined && !("noSuchMember" in console)) n += 1000;
  if (console.log === console.log && console === console) n += 10000;
  if (console.log !== console.error) n += 100000;
  return n;
}
`;
    expect(await answerOf("shape", module, "shape()")).toBe(111111);
  });

  it("method values print every argument, however they are called", async () => {
    const lines = await printedLines(`
function run(cb) { cb("callback", 3); }
var log = console.log;
log("alias", 1, true);
var c = console;
c.info("method", "call");
var debug = c.debug;
debug.call(c, "via %s", "call");
debug.apply(c, ["via", "apply"]);
run(console.info);
log();
`);
    expect(lines).toEqual(["alias 1 true", "method call", "via call", "via apply", "callback 3", ""]);
  });

  it("a user binding named console keeps its own value", async () => {
    const module = `
export function shadowed(console) { return console.tag; }
export function local() { var console = { tag: 7 }; var c = console; return c.tag; }
`;
    expect(await answerOf("shadowed, local", module, "shadowed({ tag: 40 }) + local()")).toBe(47);
  });
});
