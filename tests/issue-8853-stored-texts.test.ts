// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) A program holds the bytes of each long text once, and a function's source text is a part of the one around it.
import { describe, expect, it } from "vitest";
import { storeTexts } from "../src/backend/wasmgc/texts/text-store.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { startsAtRunTime } from "./helpers/evaluated-startup.js";

const SLOW = 60_000;

/** What the module's decoder does with the bytes at a place. */
function textAt({ bytes, places }: ReturnType<typeof storeTexts>, text: string): string {
  const { offset, length, units } = places.get(text)!;
  const characters: number[] = [];
  for (const byte of bytes.subarray(offset, offset + length))
    if ((byte & 0xc0) === 0x80) characters.push(((characters.pop()! << 6) | (byte & 0x3f)) & 0xffff);
    else characters.push(byte < 0x80 ? byte : byte & 0x1f);
  expect(characters).toHaveLength(units);
  return String.fromCharCode(...characters);
}

describe("#8853 — the bytes of long texts", () => {
  const letters = Array.from({ length: 40 }, (_, at) => `part ${at} é€😀; `).join("");

  it("are there once, and every text is found in them", () => {
    const outer = `function outer() { ${letters} return function inner() { ${letters} }; }`;
    const parts = [outer.slice(26, 200), outer.slice(-90), outer.slice(outer.indexOf("function inner"), -3)];
    const others = ["\0\x7f\x80\u07ff\u0800\uffff".repeat(12), `\ud800 alone${"!".repeat(70)}`];
    const texts = [outer, ...parts, ...others];
    const store = storeTexts([...texts, ...texts]);
    for (const text of texts) expect(textAt(store, text)).toBe(text);
    // Half of a surrogate pair takes three bytes, so "😀" six instead of four.
    const bytes = (text: string) => Buffer.byteLength(text) + 2 * (text.split("😀").length - 1);
    expect(store.bytes).toHaveLength(bytes(outer) + others.reduce((sum, text) => sum + bytes(text), 0));
  });

  it("are there once from the length of the shortest message (#10258)", () => {
    const whole = letters.slice(0, 200);
    const parts = Array.from({ length: 160 }, (_, at) => whole.slice(at, at + 33));
    expect(storeTexts([whole, ...parts]).bytes).toHaveLength(storeTexts([whole]).bytes.length);
  });

  it("begin and end inside a character of two units", () => {
    const whole = `${"a".repeat(70)}😀${"b".repeat(70)}`;
    const store = storeTexts([whole, whole.slice(0, 71), whole.slice(71)]);
    for (const text of store.places.keys()) expect(textAt(store, text)).toBe(text);
    expect(store.bytes).toHaveLength(146);
  });

  it("are found among many without a search through all of them", () => {
    const texts = Array.from({ length: 20_000 }, (_, at) => `${at} `.repeat(40));
    const before = performance.now();
    storeTexts(texts);
    expect(performance.now() - before).toBeLessThan(5_000);
  });
});

const LONG = "a constant of the program that is longer than any name of a property, with é, € and 😀 in it";
const INNER = `function inner(b) { /* markedInner: ${"x".repeat(80)} */ return b + "é€😀"; }`;
const OUTER = `function outer(a) { /* ${"y".repeat(12_000)} */ return ${INNER}; }`;
const METHOD = `method() { /* markedMethod: ${"z".repeat(80)} */ return 1; }`;
const DERIVED = `class Derived extends Base { constructor() { super(); this.why = "a constructor that is linked to its heritage"; } }`;

/** Every use of a long text: compared, joined, as a key, as a source text, and by a function that was linked later. */
const PROGRAM = `
var long = ${JSON.stringify(LONG)};
${OUTER}
class Base { ${METHOD} }
${DERIVED}
function plain() { return "a function whose prototype is another one, so that it is linked"; }
function check(found, expected, number) { if (found !== expected) throw number; }
function units(text) { var sum = 0; for (var i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 1000003; return sum; }
function run() {
  check(long.length, ${LONG.length}, 1);
  check(units(long), ${unitsOf(LONG)}, 2);
  check(units(String(outer)), ${unitsOf(OUTER)}, 3);
  check(units(outer(1).toString()), ${unitsOf(INNER)}, 4);
  check(units("" + Base.prototype.method), ${unitsOf(METHOD)}, 5);
  check(units(String(Derived)), ${unitsOf(DERIVED)}, 6);
  check(String(outer).indexOf(String(outer(1))) > 12000, true, 7);
  check(String(outer(1)) === String(outer(2)), true, 8);
  var keyed = {}; keyed[long] = 5; check(keyed[(long + "!").slice(0, -1)], 5, 9);
  var before = String(plain); Object.setPrototypeOf(plain, Base); check(String(plain), before, 10);
  check(new Derived().why.length, 44, 11);
  check(outer(1)(2), "2é€😀", 12);
}
run();`;

function unitsOf(text: string): number {
  let sum = 0;
  for (let at = 0; at < text.length; at++) sum = (sum * 31 + text.charCodeAt(at)) % 1000003;
  return sum;
}

async function compiled(source: string, options: object) {
  const result = await compile(source, {
    ...laneOptions("wasmgc"),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    skipSemanticDiagnostics: true,
    ...options,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return result.binary;
}

const count = (binary: Uint8Array, text: string): number =>
  Buffer.from(binary).toString("latin1").split(text).length - 1;

const startedPrograms: readonly [string, string][] = [
  [
    "many long constants",
    Array.from({ length: 5 }, (_, at) => `o.k${at} = "${String.fromCharCode(97 + at).repeat(9000)}";`).join(""),
  ],
  ["a long constant that is read once", `if ("${"m".repeat(9000)}".length !== 9000) throw 1;`],
];

describe("#8853 — a program with long texts", () => {
  it.each([false, true])(
    "keeps an oversized source lazy unless an ordinary reference survives startup (alias %s)",
    async (alias) => {
      const marker = "oversizedSourceAfterStartup";
      const source = `function longBody(x) { /* ${"x".repeat(6000)} ${marker} ${"y".repeat(6000)} é€😀\ud800 */\r\n return x + 7; }`;
      const binary = await compiled(
        `${source}
         const fn = longBody; fn.extra = 3;
         ${alias ? "const snapshot = String(fn);" : ""}
         export function run() {
           const text = String(fn);
           if (fn(5) !== 12 || fn.extra !== 3 || text.length !== ${source.length}) throw 1;
           ${alias ? "if (snapshot !== text) throw 2;" : ""}
           let sum = 0;
           for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 1000003;
           if (sum !== ${unitsOf(source)}) throw 3;
         }`,
        { fileName: "test.mjs", scriptGoal: false },
      );
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      expect(startsAtRunTime(binary)).toBe(false);
      for (let calls = 0; calls < 2; calls++) expect(() => (exports.run as () => void)()).not.toThrow();
      if (!alias) expect(count(binary, marker)).toBe(1);
      expect(Buffer.from(binary).includes(Buffer.from(marker, "utf16le"))).toBe(alias);
    },
    SLOW,
  );

  it("states what JavaScript answers", () => {
    expect(() => new Function(PROGRAM)()).not.toThrow();
  });

  it.each([
    ["as it starts", { deferTopLevelInit: true }],
    ["built quickly", { prefer: "quick-build", deferTopLevelInit: true }],
  ])(
    "%s reads each of them as it is written, and holds it once",
    async (_name, options) => {
      const binary = await compiled(PROGRAM, options);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      (exports.__module_init as () => void)();
      expect(count(binary, "markedInner")).toBe(1);
      expect(count(binary, "markedMethod")).toBe(1);
    },
    SLOW,
  );

  it(
    "that started while compiling reads each of them as it is written",
    async () => {
      const binary = await compiled(`${PROGRAM}\nexport { run };`, { fileName: "test.mjs", scriptGoal: false });
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      expect(startsAtRunTime(binary)).toBe(false);
      for (let calls = 0; calls < 2; calls++) expect(() => (exports.run as () => void)()).not.toThrow();
    },
    SLOW,
  );

  it.each(startedPrograms)(
    "still starts while compiling with %s",
    async (_name, source) => {
      const binary = await compiled(
        `var o = {}; ${source} for (var i = 0; i < 1000; i++) o.sum = (o.sum | 0) + i;`,
        {},
      );
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      expect(startsAtRunTime(binary)).toBe(false);
      expect(exports.__module_init).toBeUndefined();
    },
    SLOW,
  );

  it(
    "reads a constant of a loop without a call",
    async () => {
      const source = `globalThis.f = function (a) { return a ? "${"p".repeat(100)}" : "${"q".repeat(100)}"; };`;
      const binary = await compiled(source, { deferTopLevelInit: true });
      expect(count(binary, "p".repeat(100))).toBe(0);
    },
    SLOW,
  );
});
