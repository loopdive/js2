// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10208) A large module in pieces does in Node what it does whole. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { withFilesCut } from "../src/ir-option/large-files.js";
import { moduleGraph } from "../src/ir-option/module-graph.js";
import { markedText } from "../src/shared/written-over-source.js";

const directory = mkdtempSync(join(tmpdir(), "js2-file-pieces-"));
afterAll(() => rmSync(directory, { recursive: true }));

const SIZE = 2_000;
const FILLER = `"${"x".repeat(SIZE)}";`;
/** The code of each piece, one after the other: what fills them is larger than all of it. */
const inPieces = (...codes: string[]): string => codes.map((code) => `${FILLER}\n${code}\n`).join("");

function piecesOf(text: string, others: Record<string, string> = {}): Readonly<Record<string, string>> {
  const program = { files: { "main.js": text, ...others }, entry: "main.js" };
  const { program: cut } = withFilesCut(program, [moduleGraph(program).entry], SIZE);
  return cut.files;
}

let runs = 0;
/** What the module exports as `seen` when Node runs it. An import by the test runner would wait between the modules. */
function seenBy(files: Readonly<Record<string, string>>): unknown {
  const place = join(directory, String(runs++));
  mkdirSync(place);
  writeFileSync(join(place, "package.json"), `{ "type": "module" }`);
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(place, name), text.replace(/(from|import) "(?=[a-z])/g, `$1 "./`));
  return createRequire(join(place, "main.js"))("./main.js").seen;
}

const LOG = `export const seen = []; const tell = (value) => { seen.push(value); };
const failure = (run) => { try { return run(); } catch (error) { return error.name + ": " + error.message; } };`;

const PROGRAMS: readonly (readonly [title: string, pieces: readonly string[]])[] = [
  [
    "functions are called before their place",
    [
      "tell(twice(2)); tell(typeof lost);",
      "function twice(n) { return add(n, n); }",
      "function add(a, b) { return a + b; } tell(twice(3)); function lost() {}",
    ],
  ],
  [
    "a later var is undefined before its piece runs",
    [
      "const read = () => value; tell(read()); tell(typeof value);",
      "tell(read()); var other = 1, value = read(), next = 5; tell(value);",
      "tell(read()); value = 7; tell(read()); tell(next);",
    ],
  ],
  [
    "a later let, const or class is not there yet",
    [
      "const read = [() => a, () => b, () => new C().n, () => typeof b, () => { b = 1; }]; const all = () => tell(read.map(failure).join()); all();",
      "let b = 2; const a = 1; class C { n = 3; static at = failure(read[2]); } tell(C.at); all();",
      "all(); tell(b);",
    ],
  ],
  [
    "an early function writes a later name",
    [
      "function set(value) { v = value; l = value; } tell(failure(() => { v = 1; return v; }));",
      "tell(v); var v; tell(v); let l = 0; set(3); tell(v + l);",
      "set(4); tell(v + l); v++; l += v; tell([v, l].join()); ({ v, l = 5 } = { v: 9 }); [v, ...l] = [v, l]; tell(JSON.stringify([v, l]));",
    ],
  ],
  [
    "a loop writes a name of another piece",
    [
      "let at = 0; const now = () => at;",
      "for (at of [1, 2]) tell(now()); for (at in { k: 1 }) tell(now());",
      "at = 4; tell(now()); at ||= 5; at &&= 6; at ??= 7; at **= 2; tell(now()); tell(at--); tell(-at);",
    ],
  ],
  [
    "what is assigned takes the name it had",
    [
      "let f, g, h, k; const names = () => tell([f, g, h, k].map((each) => each.name).join());",
      "f = function () {}; g = () => 1; h = (class {}); [k = () => 2] = []; names();",
      "({ f = () => 3, g: g = function () {} } = {}); (h) = function () {}; k = function own() {}; names(); f = null; f ??= () => 4; names();",
    ],
  ],
  [
    "a call gives no receiver",
    [
      "let who = function () { 'use strict'; return this; }; const set = (value) => { who = value; };",
      "tell(who()); tell((who)()); tell(who``); tell(who?.()); tell(String(new who().constructor === Object));",
      "set(function (...all) { return [this, all.length].join(); }); let a = 1\nwho(1, 2)\ntell(a)\nif (a) who(3); else who(4)\ntell(who?.(5)); tell(who`x${1}`);",
    ],
  ],
  [
    "functions keep their text",
    [
      "function f(a, b = () => late) { return late + a; } const o = { get x() { return late; }, async *m() { yield late; }, s: async (x) => late, t: x => late, set y(v) { late = v; } };",
      "let late = 1; class K { static s() { return late; } #p = late; }",
      "late = 2; const show = (each) => tell(each.toString()); show(f); for (const key of ['s', 't', 'm']) show(o[key]); show(Object.getOwnPropertyDescriptor(o, 'x').get); show(K); show(K.s); show(function () { return late; });",
    ],
  ],
  [
    "names hide each other",
    [
      "let x = 1, js2Names = 5; const set = () => { x++; };",
      "set(); { let x = 9; tell(x); } tell(((x) => x)(3)); tell({ x: 4 }.x); x: for (;;) break x; const { x: y } = { x: 8 }; tell(y); tell(x);",
      "function own() { var x = 2; return x; } tell(own()); set(); tell({ x }.x); tell(js2Names); class x2 { x = x; } tell(new x2().x);",
    ],
  ],
  [
    "statements lack their semicolons",
    [
      "let w = (n) => n, u = 0; const set = () => { w = (n) => n * 2; }",
      "let b = u\nfunction moved() { return 1 }\n[b] = [moved()]\ntell(b)",
      "set()\nlet c = b\nw(3)\ntell(w(c))",
    ],
  ],
  [
    "a var stands in several pieces",
    ["var v = 1; tell(v);", "tell(v); { var v = 2; }", "tell(v); for (var i = 0; i < 2; i++); tell(i);"],
  ],
  [
    "generators and async functions wait",
    [
      "const all = []; async function wait() { all.push(step); await null; all.push(step); } wait().catch(() => all.push(0));",
      "let step = 1; function* count() { while (true) yield step++; }",
      "const it = count(); it.next(); it.next(); tell(all.length); tell(step);",
    ],
  ],
  [
    "a write waits for its value",
    [
      "function* set() { v = yield; [w = yield] = []; l += yield; } const it = set(); it.next(); tell(typeof v);",
      "var v, w; let l = 1; it.next(5); it.next(6); it.next(7); tell([v, w, l].join());",
      "const add = () => { l++; }; add(); tell(l);",
    ],
  ],
  [
    "a line ends after an arrow function",
    [
      "let f, g; const names = () => tell([f, g].map((each) => each?.name).join());",
      "f = () => {}\n[1, 2].forEach((each) => tell(each))\nconst set = () => { g = () => {}\n(tell)(3) }\nset(); names();",
      "f = () => g = () => 1\nnames(); f(); names(); g = () => f = () => 1; g(); names();",
    ],
  ],
  [
    "exports stand before their declarations",
    [
      "let late = 1; const set = () => { late++; }; var twice = 1; export var twice = 2;",
      "export function read() { set(); return late; } export class Read { ['now']() { return late; } *[Symbol.iterator]() { yield late; } 'a b'() { return late; } }",
      "tell(read()); tell([...new Read()].join()); tell(new Read().now() + new Read()['a b']()); tell(twice);",
    ],
  ],
];

const NOT_CUT: readonly (readonly [title: string, code: string])[] = [
  ["a direct eval, also in parentheses", "const secret = 1; tell((eval)('typeof secret'));"],
  ["a resource that the module holds to its end", "using held = { [Symbol.dispose]() {} };"],
  ["a decorator", "const mark = () => {}; @mark class C {}"],
  ["`import.meta`", "tell(typeof import.meta);"],
];

describe("a module in pieces", () => {
  it.each(PROGRAMS)("does what it does whole where %s", (_, codes) => {
    const text = inPieces(LOG, ...codes);
    const files = piecesOf(text);
    expect(Object.keys(files).length).toBeGreaterThan(2);
    const show = Function.prototype.toString;
    const whole = seenBy({ "main.js": text });
    // Node shows the text of a piece. The compiler answers the one that stands in the mark.
    Function.prototype.toString = function () {
      const own = Reflect.apply(show, this, []);
      return markedText(own) ?? own;
    };
    try {
      expect(seenBy(files)).toEqual(whole);
    } finally {
      Function.prototype.toString = show;
    }
    expect((whole as unknown[]).length).toBeGreaterThan(1);
  });

  it("keeps the names of other modules apart from its own", () => {
    const other = `export const count = "other", more = "more";`;
    const imports = `import { count as theirs } from "other.js"; export * as count from "other.js"; export { more } from "other.js";\n`;
    const text = `${imports}${inPieces(LOG, "let count = 0, more = 1; const add = () => { count++; more++; };", "add(); tell(theirs);", "tell(count + more);")}`;
    const files = piecesOf(text, { "other.js": other });
    expect(Object.keys(files).length).toBeGreaterThan(3);
    expect(seenBy(files)).toEqual(["other", 3]);
  });

  it.each(NOT_CUT)("stays whole where it has %s", (_, code) => {
    expect(Object.keys(piecesOf(inPieces(LOG, code, "tell(1);", "tell(2);")))).toEqual(["main.js"]);
  });
});
