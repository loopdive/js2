// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8373) A program that names a key of a realm library gets the library, as a Module of its own that ran before it.
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { globalObjectOwner, type IrModuleInitPlan } from "../src/ir/program/startup.js";
import type { IrSourceKind, IrSourceRecord } from "../src/shared/contracts/ir-unit-inventory.js";
import { agreesWithNode, preparedOptions, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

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
function plain(point) {
  point = arguments[0] === point ? 0 : point;
  return typeof this + arguments[0];
}
const Toolbox = { Point, plain, move: (point, by) => helper(point, by), tag: () => TAG, list };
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
const refusal = async (body: string, using = options): Promise<string[]> => {
  await yieldToRpc();
  return (await compile(body, using)).errors.map(({ message }) => message);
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
    expect(await refusal(`var Math = { floor: 1 }; Toolbox; Math.floor;`)).toEqual([
      "the program declares Math, a global a realm library reads",
    ]);
    await yieldToRpc();
    expect(await refusal(`globalThis.Math = { floor: 1 }; Toolbox;`)).toEqual([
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
      `(function () { class Toolbox {} var api = {}; api.Toolbox = Toolbox; if (!new api.Toolbox()) throw 1; })();`,
      `var k = "Toolbox"; if (k.length !== 7) throw { label: "Toolbox" };`,
    ])
      expect((await binary(source, true)).equals(await binary(source, false)), source).toBe(true);
    const plain = (await binary(`0;`, false)).length;
    for (const source of [
      `Toolbox;`,
      `this["Toolbox"];`,
      `var g = globalThis; g.Toolbox;`,
      `"Toolbox" in this;`,
      `Date.prototype["toToolbox"];`,
    ])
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

it(
  "is strict code whatever the program's goal",
  async () => {
    await yieldToRpc();
    await agrees(`add((0, Toolbox.plain)(4));`);
  },
  TIMEOUT,
);

it(
  "may export its bindings, as a program of its own may",
  async () => {
    const exported = `const extra = { n: 1 }; var total = 2; let count = 3; function mine() { return 4; }
Toolbox.sum = () => { total += 1; count++; return extra.n + total + count + [mine][0](); };`;
    const text = `${BODY}${exported}export { extra, total, count, mine };\n`;
    await yieldToRpc();
    await agreesWithNode(
      `${HEAD}add(Toolbox.sum()); add(Toolbox.sum());`,
      true,
      { ...options, realmLibraries: [{ ...supply, text }] },
      (body) => inNode(body, BODY + exported),
    );
  },
  TIMEOUT,
);

it(
  "is found by every way to spell its key",
  async () => {
    await yieldToRpc();
    await agrees(`var T; ({ Toolbox: T } = globalThis); add(typeof T); ({ "Toolbox": T } = globalThis); add(typeof T);
var { "Toolbox": U } = globalThis; add(typeof U); var { ["Toolbox"]: V } = globalThis; add(typeof V);`);
    await yieldToRpc();
    await agrees(`var o = { Toolbox: 1 }; for (var k in o) add(typeof globalThis[k]);`);
    await yieldToRpc();
    await agrees(`var g = this; add("Toolbox" in g); add(g.hasOwnProperty("Toolbox"));
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); } add(has(g, "Toolbox"));`);
    await yieldToRpc();
    await agrees(`Toolbox.extra = 5; add(Toolbox.extra); Toolbox.Point.from = function () { return 6; };
add(Toolbox.Point.from(1));`);
  },
  2 * TIMEOUT,
);

it(
  "is found by a name in dynamic code",
  async () => {
    await yieldToRpc();
    await agrees(`add(new Function("return typeof Tool\\\\u0062ox")());`);
    await yieldToRpc();
    await agrees(`add(eval("1 + 1")); add(typeof Toolbox); add(typeof eval("Toolbox"));`);
  },
  TIMEOUT,
);

it(
  "leaves a block function and a with statement in a literal eval what they are without it",
  async () => {
    await yieldToRpc();
    await agrees(`function own() { return 1; } var h = own, helper = 3;
{ function slots() { return 8; } } { function helper() { return 7; } }
add(slots()); add(helper()); add(h()); add(Toolbox.move(new Toolbox.Point(1), 2).x); slots = 2; add(this.slots);`);
    await yieldToRpc();
    await agrees(`var o = { x: 1 }; eval("with (o) { x = 2 }"); add(o.x); add(Toolbox.tag());`);
  },
  TIMEOUT,
);

it(
  "is not the var of a Module, and refuses a Script's declaration that has no storage in the realm",
  async () => {
    const moduleOptions = { ...options, fileName: "entry.mjs", scriptGoal: false, inferModuleStrictArguments: true };
    const run = async (expected: string) => {
      await yieldToRpc();
      const result = await compile(
        `var Toolbox; var before = typeof Toolbox; Toolbox = 3;
if (before + typeof globalThis.Toolbox !== "${expected}") throw 1; export {};`,
        moduleOptions,
      );
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      return instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
    };
    (await run("undefinedobject"))();
    expect(await run("objectnumber")).toThrow(WebAssembly.Exception);
    for (const source of [
      `{ var Toolbox = 2; } this.Toolbox;`,
      `for (var Toolbox of [1]) {} this.Toolbox;`,
      `var { Toolbox } = { Toolbox: 5 }; this.Toolbox;`,
      `Toolbox; { function Toolbox() {} }`,
      `function Toolbox() {} new Date(5).toToolbox();`,
      `var f = Function("return 1"); { var Toolbox = 2; } this.Toolbox;`,
    ])
      expect(await refusal(source), source).toEqual([
        "the program declares Toolbox, a realm library's global, in a form that has no storage in the realm yet",
      ]);
  },
  TIMEOUT,
);

it(
  "is the property a Script's var finds, whatever else the program declares",
  async () => {
    await yieldToRpc();
    await agrees(`function early() { return Toolbox.tag(); } add(early()); var x = 1, Toolbox, y = 2;
add(this.x + this.y); add(this["Tool" + "box"] === Toolbox); add(this["no" + "pe"]);
for (var k in this) if (k === "Toolbox" || k === "x") add(k);`);
    await yieldToRpc();
    await agrees(
      `var Toolbox; with ({ q: 1 }) { Toolbox = q; } add(this.Toolbox); add(delete this.Toolbox); add("Toolbox" in this);`,
    );
    await yieldToRpc();
    await agrees(
      `add(eval("1")); add(Function("return 2")()); var Toolbox; add(typeof Toolbox); add(this.Toolbox === Toolbox);`,
    );
  },
  TIMEOUT,
);

it(
  "has classes the program's code cannot read, and the program's classes are none of its own (#8825)",
  async () => {
    const extended = `${BODY}class Far extends Point { far() { return this.x + 1; } }\nToolbox.Far = Far;\n`;
    const using = { ...options, realmLibraries: [{ ...supply, text: `${extended}export {};\n` }] };
    const agree = async (body: string) => {
      await yieldToRpc();
      await agreesWithNode(HEAD + body, true, using, (source) => inNode(source, extended));
    };
    await agree(`class Far { constructor() { this.own = new.target === Far; } }
add(new Far().own); add(new Toolbox.Far(2.5).far()); add(new Toolbox.Far(1) instanceof Far);`);
    await agree(
      `class Alone {} add(name(function () { Early; })); class Early {} add(typeof Early); add(Toolbox.tag());`,
    );
    await agree(`add(eval("new Toolbox.Far(4).far()")); add(Function("return Toolbox.tag()")());`);
  },
  TIMEOUT,
);

it("does not answer a Module's var as a property of the global object", async () => {
  await yieldToRpc();
  const result = await compile(`var x = 1; if (globalThis.x !== undefined) throw 1; export {};`, {
    ...runnerOptions(),
    fileName: "entry.mjs",
    scriptGoal: false,
    inferModuleStrictArguments: true,
  });
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
}, 120_000);

it("leaves the global object to the program's Script, which any other source that binds the realm does not", () => {
  const script = { invocation: { kind: "wasm-start" } } as IrModuleInitPlan;
  const beside = (kind: IrSourceKind) =>
    globalObjectOwner([{ ...script }, script], [{ kind }, { kind: "entry" }] as IrSourceRecord[]);
  expect(beside("realm-library")).toBe(script);
  expect(beside("source")).toBeUndefined();
});
