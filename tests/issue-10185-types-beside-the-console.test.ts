// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10185: a program that prints objects keeps the proven types of its functions. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { CONSOLE_PARTS, consoleLibrary, consoleWith } from "../src/compiler/console-library.js";
import { CONSOLE_CUSTOM_TEXTS } from "../src/stdlib/generated/console-library.js";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { runAll } from "./helpers/number-vector-programs.js";
import { proven } from "./helpers/proven-functions.js";

const SLOW = 180_000;
const parts = CONSOLE_PARTS.map(([text]) => text);
const TWICE = "function twice(value) { return value + value; }";
/** The types of `twice`, which the program calls with `x.v` after it has printed something. */
const typesAfter = (print: string, used = parts.filter((text) => text !== CONSOLE_CUSTOM_TEXTS)) =>
  proven({ "main.js": `${TWICE} const x = { v: 1 }; ${print} twice(x.v); export {};` }, "main.js", [consoleWith(used)]);

/** Values of which printing runs code of the program, and the first argument of the call where it is a format. */
const RUNS_CODE: readonly (readonly [what: string, args: string])[] = [
  ["a getter under %j", `"%j", { in: [{ get a() { x.v = "s"; return 1; } }] }`],
  ["a toJSON", `"%j", { in: { toJSON() { x.v = "s"; } } }`],
  ["a toString", `"%s", { toString() { x.v = "s"; return ""; } }`],
  ["a valueOf", `"%d", { valueOf() { x.v = "s"; return 1; } }`],
  ["a @@toStringTag", `{ in: { get [Symbol.toStringTag]() { x.v = "s"; return ""; } } }`],
  ["an accessor of an error", `Object.defineProperty(new Error(""), "stack", { get() { x.v = "s"; return ""; } })`],
  ["the name of a class", `new (class { static get name() { x.v = "s"; return "C"; } })()`],
];

describe("#10185 the proven types of a program on the console library", () => {
  it("are those of the program alone", () => {
    const kinds = `[1, { a: "b" }, new Map([[1, 2]]), new Date(0), /a/, new Uint8Array(2), new Number(1)]`;
    expect(typesAfter(`console.log({ v: 1 }); console.error("%s %j", ${kinds}, ${kinds});`)).toEqual([
      "twice(value number) number",
    ]);
  });

  it.each(RUNS_CODE)("know that printing runs %s", (_, args) => {
    expect(typesAfter(`console.log(${args});`)).toEqual([]);
  });

  it("are not kept where objects can print themselves", () => {
    expect(typesAfter("console.log({});", parts)).toEqual([]);
  });
});

describe("#10185 the part of the console library for objects that print themselves", () => {
  const has = (code: string): boolean => {
    const files = { "main.js": `console.log({ v: 1 }); ${code}` };
    const { text } = consoleLibrary(analyzeMultiSource(files, "main.js", undefined, { allowJs: true }))!;
    return text.includes(CONSOLE_CUSTOM_TEXTS);
  };

  it.each([
    `const key = Symbol.for("nodejs.util.inspect.custom");`,
    `import { inspect } from "node:util"; const key = inspect.custom;`,
    `const key = Symbol.for(["nodejs", "util"].join("."));`,
    `const make = Symbol["for"], key = make("a");`,
    `const { for: make } = Symbol;`,
    `const make = Symbol.for;`,
    `const make = (name, symbol) => symbol(name); make("a", Symbol.for);`,
    `let make; ({ for: make } = Symbol);`,
    `const { for: make } = Symbol.iterator.constructor;`,
    `const { ["for"]: make } = globalThis["Sym" + "bol"];`,
    `const { for: make } = Symbol.valueOf();`,
    `const make = Symbol("x").constructor, k = "for"; make[k]("a");`,
    `const S = Symbol.iterator.constructor, k = "for"; S[k]("a");`,
    `const S = globalThis.Symbol, k = "for"; S[k]("a");`,
    `const key = Reflect.get(Symbol, "for")("a");`,
  ])("is in a program with %s", (code) => {
    expect(has(code)).toBe(true);
  });

  it.each([
    `const key = Symbol.for("react.element");`,
    `const text = "waiting for x";`,
    `for (const key of [1]) key;`,
    `const words = { for: 99, from: Symbol.iterator }, list = ["for", "keyFor"], is = list[0] === "for";`,
    `const key = typeof Symbol === "function" ? Symbol("a") : Symbol.iterator;`,
  ])("is not in one with %s", (code) => {
    expect(has(code)).toBe(false);
  });
});

describe("#10185 the audit of what a file changes", () => {
  const found = (code: string) => auditSource(code).filter(({ kind }) => kind !== "use");

  it("knows the getters of the language", () => {
    const get = (object: string, key: string) =>
      `const { get } = Object.getOwnPropertyDescriptor(${object}, ${key}); export const read = (value) => get.call(value);`;
    expect(found(get("Map.prototype", '"size"'))).toEqual([]);
    expect(found(get("Object.getPrototypeOf(Uint8Array.prototype)", "Symbol.toStringTag"))).toEqual([]);
    expect(found(get("RegExp.prototype", '"source"'))).toEqual([]);
    expect(found(`${get("Map.prototype", '"size"')} Object.freeze(read(String.prototype));`)).toEqual([]);
  });

  it("reports what changes a getter of the language, or hands it on", () => {
    const get = 'const { get } = Object.getOwnPropertyDescriptor(Map.prototype, "size");';
    const kinds = (code: string) => found(get + code).map(({ kind }) => kind);
    expect(kinds("get.call = () => 1;")).toEqual(["change"]);
    expect(kinds('Object.defineProperty(get, "call", { value: 1 });')).toEqual(["change"]);
    expect(kinds("Object.setPrototypeOf(get, null);")).toEqual(["change"]);
    expect(kinds("other(get);")).toEqual(["pass"]);
  });

  it("does not take a getter of the program or an unknown one for one of them", () => {
    const own = "Object.defineProperty(Map.prototype, 'size', { get() { Object.prototype.changed = 1; } });";
    const call = (object: string) => `Object.getOwnPropertyDescriptor(${object}, "size").get.call(String.prototype);`;
    expect(found(own + call("Map.prototype"))).toContainEqual(expect.objectContaining({ key: "changed" }));
    expect(found(`export const f = (object) => { ${call("object")} };`)).toContainEqual(
      expect.objectContaining({ kind: "pass" }),
    );
  });

  it("knows that the text of a RegExp leaves it as it is", () => {
    const run = (name: string) => found(`RegExp.prototype.${name}.call(RegExp.prototype, "");`).map(({ kind }) => kind);
    expect(run("toString")).toEqual([]);
    expect(run("test")).toEqual(["change"]);
  });
});

describe("#10185 a getter of the language", () => {
  it.each([
    "Object.getOwnPropertyDescriptors(Map.prototype).size.get",
    'Reflect.getOwnPropertyDescriptor(Map.prototype, "size").get',
    'Map.prototype.__lookupGetter__("size")',
  ])("is the same function as %s", (other) => {
    const program = (into: string) =>
      `${TWICE} const { get } = Object.getOwnPropertyDescriptor(Map.prototype, "size");
       get.v = 1; ${into}.v = "s"; twice(get.v); export {};`;
    expect(proven({ "main.js": program(other) })).toEqual([]);
    expect(proven({ "main.js": program("({})") })).toEqual(["twice(value number) number"]);
  });
});

describe.each(["standalone", "linear"] as const)("#10185 programs that print objects on %s", (target) => {
  it(
    "see what printing has changed",
    async () => {
      const program = `${TWICE}
        const x = { v: 1 };
        const isText = (args) => { x.v = 1; console.log(...args); return typeof twice(x.v) === "string"; };
        export function run() {
          const runs = [${RUNS_CODE.map(([, args]) => `isText([${args}])`).join(", ")}, isText([{ v: 1 }])];
          return runs.reduce((all, each) => all * 2 + (each ? 1 : 0), 0);
        }`;
      expect((await runAll(program, ["run"], target)).values).toEqual([2 ** (RUNS_CODE.length + 1) - 2]);
    },
    SLOW,
  );
});
