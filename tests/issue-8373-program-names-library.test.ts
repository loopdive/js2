// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8373) A program that names a key of a realm library gets the library, as a Module of its own that ran before it.
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { agreesWithNode, preparedOptions, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

const TIMEOUT = 120_000;

/** Like the Temporal library: classes with private state in a WeakMap, names a program may use too, one Date method. */
const BODY = `
const realm = globalThis;
const TAG = "Toolbox";
const slots = new WeakMap();
class Point {
  constructor(x) { slots.set(this, Math.floor(x)); }
  get x() { return slots.get(this); }
  static from(x) { return new Point(x); }
}
const helper = (point, by) => Point.from(point.x + by);
const list = (count) => {
  const out = [];
  for (let i = 0; i < count; i++) out[i] = i;
  return out;
};
const Toolbox = { Point, move: (point, by) => helper(point, by), tag: () => TAG, list };
Object.defineProperty(realm, "Toolbox", { value: Toolbox, writable: true, enumerable: false, configurable: true });
Object.defineProperty(Date.prototype, "toToolbox", {
  value: function toToolbox() { return Point.from(this.getTime()); }, writable: true, enumerable: false, configurable: true,
});
`;
const supply: RealmLibrarySupply = {
  library: { name: "toolbox", globals: ["Toolbox"], members: ["toToolbox"] },
  kind: "source",
  text: `${BODY}export {};\n`,
};
const options = { ...runnerOptions(), realmLibraries: [supply] };
/** The same library under a name the realm knows it lacks. */
const temporal = (text: string): string => text.replaceAll("Toolbox", "Temporal");
const temporalOptions = {
  ...options,
  realmLibraries: [{ ...supply, library: { ...supply.library, globals: ["Temporal"] }, text: temporal(supply.text) }],
};

const inNode = (body: string, library = BODY): string => {
  const context = createContext({});
  // The library's own `Math` is the realm's built-in, whatever the program does to the global one.
  runInContext(`(function (Math) { "use strict"; ${library} })({ floor: Math.floor });`, context);
  return String(runInContext(`${body}\n;String(out);`, context));
};
const HEAD = `var out = ""; function add(v) { out += v + "|"; }
function name(f) { try { f(); return "none"; } catch (e) { return e.name; } }\n`;
const agrees = (body: string) => agreesWithNode(HEAD + body, true, options, inNode);

it(
  "is a property of the global object, whose names the program may use for its own",
  async () => {
    await yieldToRpc();
    await agrees(`
var slots = 7, TAG = "mine"; class Point { } function helper() { return "own"; }
var p = new Toolbox.Point(3.7); add(p.x); add(Toolbox.move(p, 2).x); add(Toolbox.tag()); add(p instanceof Point);
add(slots); add(TAG); add(helper()); add(typeof move); add(typeof realm);
add(typeof Toolbox); add(name(function () { Toolbox(); }));
add(new Date(5).toToolbox().x);
var g = this; add(g.Toolbox === Toolbox); add(globalThis.Toolbox === Toolbox); add("Toolbox" in g);
var d = Object.getOwnPropertyDescriptor(g, "Toolbox"); add(d.writable); add(d.enumerable); add(d.configurable);
Toolbox = 4; add(g.Toolbox); add(delete g.Toolbox); add(typeof Toolbox); add(name(function () { Toolbox; }));`);
  },
  TIMEOUT,
);

it(
  "is what a var of the name finds",
  async () => {
    await yieldToRpc();
    await agrees(`var Toolbox; add(typeof Toolbox); add(Toolbox.tag());
add(Object.getOwnPropertyDescriptor(this, "Toolbox").enumerable); Toolbox = 1; add(this.Toolbox); add(delete this.Toolbox); add(typeof Toolbox);`);
    await yieldToRpc();
    await agrees(`var before = typeof Toolbox; var Toolbox = 3; add(before); add(Toolbox); add(this.Toolbox);`);
    await yieldToRpc();
    const source = `${HEAD}var before = typeof Temporal; var Temporal = 3; add(before); add(Temporal); add(this.Temporal);`;
    await agreesWithNode(source, true, temporalOptions, (body) => inNode(body, temporal(BODY)));
  },
  TIMEOUT,
);

it(
  "is hidden by a lexical declaration and replaced by a function",
  async () => {
    await yieldToRpc();
    await agrees(`let Toolbox = 1; add(Toolbox); add(globalThis.Toolbox.tag());`);
    await yieldToRpc();
    await agrees(`function Toolbox() { return "own"; } add(Toolbox()); add(typeof Toolbox);`);
  },
  TIMEOUT,
);

it(
  "keeps the built-ins it calls when the program writes them",
  async () => {
    await yieldToRpc();
    const redeclared = await compile(`var Math = { floor: 1 }; Toolbox; Math.floor;`, options);
    expect(redeclared.errors.map(({ message }) => message)).toEqual([
      "the program declares Math, a global a realm library reads",
    ]);
    await yieldToRpc();
    await agrees(`
Math.floor = function () { return -1; };
WeakMap.prototype.set = WeakMap.prototype.get = function () { return -2; };
add(new Toolbox.Point(2.5).x); add(Math.floor(2.5));`);
    await yieldToRpc();
    await agrees(`
var calls = 0;
Object.defineProperty(Object.prototype, "x", { set: function () { calls++; }, configurable: true });
Array.prototype.push = function () { calls++; return -3; };
add(Toolbox.list(3).join()); add(new Toolbox.Point(2.5).x); add(calls);`);
  },
  TIMEOUT,
);

it(
  "joins only a program that names it",
  async () => {
    const binary = async (source: string, supplied: boolean) => {
      await yieldToRpc();
      const result = await compile(source, supplied ? options : runnerOptions());
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      return Buffer.from(result.binary);
    };
    for (const source of [
      `// Toolbox\nvar o = { a: 1 }; if (o.a !== 1) throw 1;`,
      `(function () { let Toolbox = 1; class C { m() { return Toolbox; } } if (new C().m() !== 1) throw 1; })();`,
      `var k = "Toolbox"; if (k.length !== 7) throw { label: "Toolbox" };`,
    ])
      expect((await binary(source, true)).equals(await binary(source, false)), source).toBe(true);
    const plain = (await binary(`0;`, false)).length;
    for (const source of [`Toolbox;`, `this["Toolbox"];`, `"Toolbox" in this;`, `Date.prototype["toToolbox"];`])
      expect((await binary(source, true)).length, source).toBeGreaterThan(plain);
  },
  TIMEOUT,
);

it(
  "is not in a program without a supply",
  async () => {
    await yieldToRpc();
    await agreesWithNode(`var out = typeof Toolbox;`, true, preparedOptions());
  },
  TIMEOUT,
);
