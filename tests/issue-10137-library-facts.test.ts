// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10137: a program that uses a library of js2 keeps the proof that nothing changes the built-ins, where the library has
 * a stored proof that it changes none.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { isProvenHarmless } from "../scripts/lib/library-proof.mts";
import { GLOBAL_LIBRARIES } from "../src/compiler/global-libraries.js";
import { fnv1a64 } from "../src/shared/contracts/text-digest.js";
import { LEAVES_BUILT_INS } from "../src/stdlib/generated/library-facts.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";

const SLOW = 180_000;
const proven = GLOBAL_LIBRARIES.filter(({ text }) => LEAVES_BUILT_INS.has(fnv1a64(text)));
const library = { name: "test", globals: ["f"], members: [] };
const isHarmless = (text: string) => isProvenHarmless({ library, text: `${text}\nexport {};\n` });

/** Where the body of each function of `text` begins, the last one first. */
function bodies(text: string): number[] {
  const starts: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body as ts.Node))
      starts.push((node.body as ts.Block).getStart() + 1);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("library.js", text, ts.ScriptTarget.Latest, true));
  return starts.sort((a, b) => b - a);
}

describe("#10137 what is stored about the libraries", () => {
  it("is current: else run node --import tsx scripts/build-library-facts.mts", () => {
    expect(proven.map(({ library }) => library.name)).toEqual(
      GLOBAL_LIBRARIES.filter(isProvenHarmless).map(({ library }) => library.name),
    );
    expect(proven.map(({ library }) => library.name)).toContain("timers");
    expect(LEAVES_BUILT_INS.size).toBe(proven.length);
  });

  it("counts on an audit that walks every function a program can reach", () => {
    // `utf8.ts` brings each of the two libraries the half for the other direction.
    const unused: Record<string, number> = { "text-decoder": 1, "text-encoder": 5 };
    for (const { library, text } of proven) {
      let changed = `${text}\n__program();`;
      const starts = bodies(text);
      for (const at of starts) changed = `${changed.slice(0, at)}String.prototype.at${at} = 1;${changed.slice(at)}`;
      const found = new Set(auditSource(changed).flatMap((each) => (each.kind === "change" ? [each.key] : [])));
      const missed = starts.filter((at) => !found.has(`at${at}`));
      expect([library.name, missed.length]).toEqual([library.name, unused[library.name] ?? 0]);
    }
  });

  it("says yes to a library that only defines its globals", () => {
    expect(isHarmless("globalThis.f = function f(a) { const own = [a]; own.x = 1; a.y = 2; return own; };")).toBe(true);
  });

  it.each([
    ["defines another global", "globalThis.g = 1;"],
    ["changes a prototype", "globalThis.f = function () { String.prototype.trim = 1; };"],
    ["changes a prototype it does not name", 'globalThis.f = function () { "".constructor.prototype.trim = 1; };'],
    ["changes a static", "globalThis.f = function () { Object.keys = 1; };"],
    ["stores under any key of any object", "globalThis.f = function (a, k, v) { a[k][k] = v; };"],
    ["runs a text", "globalThis.f = function (a) { return Function(a); };"],
    ["gives a prototype to the program", "globalThis.f = function () { return String.prototype; };"],
    ["gives one in an object", "globalThis.f = { get inner() { return { p: Array.prototype }; } };"],
    ["gives what any key leads to", "globalThis.f = function (a, k) { return a[k]; };"],
    ["calls the program with a prototype", "globalThis.f = function (a) { a(Object.prototype); };"],
  ])("says no to one that %s", (_, text) => {
    expect(isHarmless(text)).toBe(false);
  });
});

/** Finds a method for a string. */
const LOOK_UP = "js.object.try-read-string-prototype-data";
const READS = `
  function sum(text) { let sum = 0; for (let i = 0; i < text.length; i++) sum += text.charCodeAt(i); return sum; }`;

describe.each(["standalone", "linear"] as const)("#10137 programs on such a library on %s", (target) => {
  const answer = async (change: string, isChanged: boolean) => {
    const program = (first: string) => `${READS} export function run() { ${first} return sum("ab" + [1]); }`;
    const { values, binary } = await runAll(program(`new TextEncoder(); ${change}`), ["run"], target);
    // The engine's side has no `TextEncoder`.
    expect(values).toEqual([expected(program(change), "run")]);
    expect(binary.includes(LOOK_UP)).toBe(isChanged);
  };

  it("call the methods of a string without looking them up", () => answer("", false), SLOW);

  it.each([
    ["by its name", "String.prototype.charCodeAt = () => 1;"],
    ["by a name that a text spells", 'const s = "", k = "constr" + "uctor"; s[k].prototype.charCodeAt = () => 1;'],
    ["in the prototype above", "delete String.prototype.charCodeAt; Object.prototype.charCodeAt = () => 1;"],
  ])("see a method that the program changes %s", (_, change) => answer(change, true), SLOW);
});
