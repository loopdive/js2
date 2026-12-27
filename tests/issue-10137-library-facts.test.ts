// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10137: a program that uses a library of js2 keeps the proof that nothing changes the built-ins, where the library has
 * a stored proof that it changes none.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { leavesBuiltIns, provenLibraries } from "../scripts/lib/library-proof.mts";
import { fnv1a64 } from "../src/shared/contracts/text-digest.js";
import { LEAVES_BUILT_INS } from "../src/stdlib/generated/library-facts.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";

const SLOW = 180_000;
const proven = provenLibraries();
/** The proven libraries, and the console's only with all parts at once. */
const longest = new Map(
  proven.toSorted((a, b) => a.text.length - b.text.length).map((each) => [each.library.name, each]),
);
const library = { name: "test", globals: ["f"], members: [] };
const isHarmless = (text: string) => leavesBuiltIns({ library, text: `${text}\nexport {};\n` });

/** Where each function of `text` with a block begins its code, and its name, the last one first. */
function bodies(text: string): (readonly [at: number, name: string])[] {
  const found: (readonly [number, string])[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body as ts.Node))
      found.push([(node.body as ts.Block).getStart() + 1, node.name?.getText() ?? "constructor"]);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("library.js", text, ts.ScriptTarget.Latest, true));
  return found.sort(([a], [b]) => b - a);
}

describe("#10137 what is stored about the libraries", () => {
  it("is current: else run node --import tsx scripts/build-library-facts.mts", () => {
    const texts = proven.flatMap((library) => library.parts ?? [library]);
    expect(new Set(texts.map(({ text }) => fnv1a64(text)))).toEqual(LEAVES_BUILT_INS);
    expect(texts.map(({ library }) => library.name)).toEqual(expect.arrayContaining(["timers", "web-urls"]));
  });

  it("counts on an audit that walks every function a program can reach", () => {
    // `utf8.ts` brings each of the two libraries for texts the half for the other direction.
    const unused: Record<string, readonly string[]> = {
      "text-decoder": ["utf8Bytes"],
      "text-encoder": ["constructor", "write", "end", "malformed", "begin"],
      web: [
        // For the parts that are not proven: `Request`, `Response` and `WritableStream`.
        ...["normalUrl", "first", "forgetStrategy", "readBytes", "writeMultipart"],
        ...["constructor", "indexOfBytes", "readMultipart"],
        // Of the two classes for hashes, for Node's `crypto`.
        ...["size", "copy", "block", "size", "copy"],
      ],
    };
    for (const { library, text } of longest.values()) {
      let changed = `${text}\n__program();`;
      const functions = bodies(text);
      for (const [at] of functions)
        changed = `${changed.slice(0, at)}String.prototype.at${at} = 1;${changed.slice(at)}`;
      const found = new Set(auditSource(changed).flatMap((each) => (each.kind === "change" ? [each.key] : [])));
      const missed = functions.filter(([at]) => !found.has(`at${at}`)).map(([, name]) => name);
      expect([library.name, missed.reverse()]).toEqual([library.name, unused[library.name] ?? []]);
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
    ["is a class of the language", "globalThis.f = String;"],
    ["is a prototype", 'Object.defineProperty(globalThis, "f", { value: Array.prototype });'],
    ["is a tool to find one", "globalThis.f = Object.getPrototypeOf;"],
    ["changes one when it is read", 'Object.defineProperty(globalThis, "f", { get() { Object.prototype.x = 1; } });'],
    [
      "changes one when it is replaced",
      'Object.defineProperty(globalThis, "f", { set(v) { Object.prototype.x = v; } });',
    ],
    ["throws a prototype", "globalThis.f = function () { throw String.prototype; };"],
    ["throws one in an object", "globalThis.f = function () { throw { p: Object.prototype }; };"],
    ["throws one as a cause", 'globalThis.f = function () { throw new Error("", { cause: String.prototype }); };'],
    ["rejects with one", "globalThis.f = function () { return Promise.reject(String.prototype); };"],
    ["calls a function of another text", "globalThis.f = function (a) { return defineClass(a); };"],
    ["reads any global", "globalThis.f = function (k) { return typeof globalThis[k]; };"],
    ["reads any global by another name", "globalThis.f = function (k) { return typeof globalThis.self[k]; };"],
    ["keeps the global object", "const all = globalThis; globalThis.f = function () { return all.f; };"],
    [
      "defines a global by a method that may be the program's",
      'globalThis.f = () => { Object.defineProperty(globalThis, "f", {}); };',
    ],
    ["calls the program with a prototype", "globalThis.f = function (a) { a(Object.prototype); };"],
  ])("says no to one that %s", (_, text) => {
    expect(isHarmless(text)).toBe(false);
  });
});

/** Finds a method for a string. */
const LOOK_UP = "js.object.try-read-string-prototype-data";
const READS = `
  function sum(text) { let sum = 0; for (let i = 0; i < text.length; i++) sum += text.charCodeAt(i); return sum; }
  function last(size) { const a = []; for (let i = 0; i < size; i++) if (i !== 2) a[i] = i; return a[2] === undefined ? 9 : a[2]; }`;

describe.each(["standalone", "linear"] as const)("#10137 programs on such a library on %s", (target) => {
  const answer = async (library: string, change: string, looksUp: boolean) => {
    const program = (first: string) =>
      `${READS} export function run() { ${first} return sum("ab" + [1]) * 10 + last(4); }`;
    const { values, binary } = await runAll(program(library + change), ["run"], target);
    // The engine's side has no `TextEncoder`.
    expect(values).toEqual([expected(program(change), "run")]);
    expect(binary.includes(LOOK_UP)).toBe(looksUp);
  };

  it.each([
    ["TextEncoder", "new TextEncoder();"],
    ["clearTimeout", "clearTimeout(undefined);"],
  ])(
    "call the methods of a string without looking them up beside %s",
    (_, library) => answer(library, "", false),
    SLOW,
  );

  it.each([
    ["a method, by its name", "String.prototype.charCodeAt = () => 1;"],
    ["a method, by a text", 'const s = "", k = "constr" + "uctor"; s[k].prototype.charCodeAt = () => 1;'],
    ["a method above", "delete String.prototype.charCodeAt; Object.prototype.charCodeAt = () => 1;"],
  ])("see that the program changes %s", (_, change) => answer("new TextEncoder();", change, true), SLOW);

  it("see an element of Array.prototype", () => answer("new TextEncoder();", "Array.prototype[2] = 5;", false), SLOW);
});
