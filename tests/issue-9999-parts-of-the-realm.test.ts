// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9999) A module has no built-in parts that only unused code names, or that a member's name alone suggests.
import { afterEach, describe, expect, it } from "vitest";
import { BUNDLER } from "./helpers/bundler-helpers.js";
import { BACKENDS, compiled, keepsText, runs } from "./helpers/whole-program.js";

const SLOW = 120_000;
const byBackend = (programs: readonly (readonly string[])[]) =>
  BACKENDS.flatMap((backend) => programs.map((program) => [backend, ...program] as const));

const CONSOLE = "[Circular";
const HELPERS = "Iterator Helper";
const PROXY = "on proxy";

const module = (exported: string) => `${BUNDLER}
  var requireLib = commonJS({ "lib.js"(exports, module) { module.exports = ${exported}; } });
  var lib = toESM(requireLib());`;

const LEAVES_OUT: readonly (readonly [name: string, part: string, code: string])[] = [
  [
    "printing in a function that nothing runs",
    CONSOLE,
    `const debug = typeof process === "object" && process.env ? (...args) => console.error("a", ...args) : () => {};
     debug({});`,
  ],
  [
    "the methods of iterators where only arrays have them",
    HELPERS,
    `const map = new Map([[1, 2]]);
     if (map.keys().next().value !== 1) throw 1;
     if ([1, 2, 3].filter((x) => x > 1).map((x) => x + 1).join() !== "3,4") throw 2;`,
  ],
  [
    "proxies where a bundler copies the prototype of an object",
    PROXY,
    `${module("{ a: 1 }")} if (lib.a !== 1 || lib.default.a !== 1) throw 1;`,
  ],
];

const KEEPS: readonly (readonly [name: string, part: string, code: string])[] = [
  ["printing", CONSOLE, `const debug = (...args) => console.error(...args); if (Date.now() < 0) debug({});`],
  [
    "a method of an iterator",
    HELPERS,
    `const map = new Map([[1, 2]]); if (map.keys().map((x) => x + 1).toArray()[0] !== 2) throw 1;`,
  ],
  [
    "a method that a class of iterators calls on super",
    HELPERS,
    `class Count extends Iterator {
       constructor() { super(); this.i = 0; }
       next() { return { done: this.i > 2, value: this.i++ }; }
       map(f) { return super.map((x) => f(x) + 1); }
     }
     if ([...new Count().map((x) => x * 2)].join() !== "1,3,5") throw 1;`,
  ],
  [
    "a static of Iterator",
    HELPERS,
    `const Other = Iterator;
     if (Iterator.from([1, 2, 3]).map((x) => x + 1).toArray().length !== 3 || [...Other.from([1])].length !== 1) throw 1;`,
  ],
  [
    "a function that a built-in object gets as its prototype",
    PROXY,
    `class A { static s() { return 5; } }
     class B extends A {}
     Object.setPrototypeOf(Array.prototype, Object.getPrototypeOf(B));
     if ([].s() !== 5) throw 1;`,
  ],
  [
    "a prototype that is a function",
    PROXY,
    `${module("function () { return 1; }")}
     if (Object.getPrototypeOf(lib) !== Function.prototype || lib.default() !== 1) throw 1;`,
  ],
  [
    "one that a static gives which code outside the file has",
    PROXY,
    `const api = { create: Object.create, proto: Object.getPrototypeOf }; globalThis.api = api;
     const text = globalThis.api.create(globalThis.api.proto(function () {}));
     if (typeof text.call !== "function") throw 1;`,
  ],
  [
    "one that a static under a computed key gives",
    PROXY,
    `const { create, getPrototypeOf } = Object; const copied = create(getPrototypeOf({ a: 1 }));
     const key = ["cre"].map((x) => x + "ate")[0]; const made = Object[key](getPrototypeOf(padding));
     if (typeof made.call !== "function" || typeof copied.call !== "undefined") throw 1;`,
  ],
];

/** Conditions that the analysis must not take for decided. */
const CONDITIONS = `function yes() { return "yes"; } function no() { return "no"; }
  const [first, second] = [Symbol("first"), Symbol("second")];
  const object = { [first]: {} };
  if ((object[second] ? yes() : no()) !== "no") throw 1;
  if ((typeof object[second] === "object" ? yes() : no()) !== "no") throw 2;
  function ofBlock(run) { if (run) { function inner() {} } return typeof inner === "function" ? yes() : no(); }
  if (ofBlock(1) !== "yes" || ofBlock(0) !== "no") throw 3;
  globalThis.late = 1;
  const options = { silent: false }; const key = ["ver", "bose"].join("");
  if ((options.verbose ? yes() : no()) !== "no") throw 5;
  options[key] = true;
  if ((options.verbose ? yes() : no()) !== "yes") throw 6;
  class Base { get loud() { return undefined; } } class Loud extends Base { get loud() { return this; } }
  if ([new Base(), new Loud()].filter((one) => (one.loud ? yes() : no()) === "yes").length !== 1) throw 7;
  if ((typeof late === "number" ? yes() : no()) !== "yes") throw 4;`;

/** The only array is the one that a pattern makes of the rest: js2 took it for no array before too. */
const REST = `let ran = 0; const values = (function* () { yield 1; yield 2; })();
  const ofRest = ([first, ...[second, ...[]]]) => { ran = first + second; };
  ofRest(values);
  if (ran !== 3) throw 1;`;

/** The body of the method never runs, but its name does. */
const RUNS_NAMES = `let ran = 0;
  const object = { [new Map([[1, "a"]]).get(++ran)]() { return new Set([1]).size; } };
  class A { static [[..."b"].map((x) => x + ++ran)[0]]() { return 1; } }
  if (ran !== 2 || !("a" in object) || !("b2" in A)) throw 1;`;

describe("#9999 — parts of the realm that a program needs", () => {
  // A compile blocks the worker, and vitest gives up on one that reports nothing for a minute.
  afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

  it.each(byBackend(LEAVES_OUT))(
    "%s leaves out %s",
    async (backend, _name, part, code) => {
      const result = await compiled(code!, backend);
      expect(keepsText(result, backend, part!)).toBe(false);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(byBackend(KEEPS))(
    "%s keeps %s",
    async (backend, _name, part, code) => {
      const result = await compiled(code!, backend);
      expect(keepsText(result, backend, part!)).toBe(true);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(
    byBackend([
      ["what the name of an unused method needs", RUNS_NAMES],
      ["the array that a pattern makes", REST],
      ["both ways of a condition that can go either way", CONDITIONS],
    ]),
  )(
    "%s keeps %s",
    async (backend, _name, code) => {
      runs((await compiled(code!, backend)).binary);
    },
    SLOW,
  );
});
