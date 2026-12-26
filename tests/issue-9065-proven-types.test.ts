// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9065) Parameters and results that only ever hold a number, or only a string, have that type on the Prepared path.
 * The analysis is asked first, then each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { provenTypes } from "../src/ir/functions/proven-types.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";
import { compileRealmLibrary } from "../src/test262/compile-realm-library.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

type Files = Readonly<Record<string, string>>;

/** The functions that the host, or the entry made for it, calls. */
const HARNESS: ReadonlySet<string> = new Set(["body", "run"]);

/** `f(a number) string` for each function that has a proven type. */
function proven(files: Files, entry = "main.js"): string[] {
  // (#9274) The entry is the one the compiler makes for the host, as `standaloneSourceAnalysis` asks for it.
  const options = { allowJs: true, typesAreHints: true };
  const { checker, sourceFiles, entryFile } = analyzeMultiSource({ ...files }, entry, undefined, options);
  const types = new Map(
    provenTypes(checker, sourceFiles, entryFile).map(({ declaration, type }) => [declaration, type]),
  );
  const found: string[] = [];
  for (const statement of sourceFiles.flatMap(({ statements }) => [...statements]))
    if (ts.isFunctionDeclaration(statement)) {
      const parameters = statement.parameters.map((parameter) =>
        types.has(parameter) ? `${parameter.name.getText()} ${types.get(parameter)}` : parameter.name.getText(),
      );
      const isTyped = types.has(statement) || statement.parameters.some((parameter) => types.has(parameter));
      if (isTyped && !HARNESS.has(statement.name!.text))
        found.push(`${statement.name!.text}(${parameters.join(", ")}) ${types.get(statement) ?? ""}`.trim());
    }
  return found;
}

/** The functions, the body that calls them, and what is proven. `body()` is the harness's own. */
const PROGRAMS: Readonly<Record<string, readonly [string, string, string[]]>> = {
  "a recursive function": [
    `function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }`,
    `return fib(12);`,
    ["fib(n number) number"],
  ],
  "functions that call each other": [
    `function even(n) { return n === 0 ? 10 : odd(n - 1); }
     function odd(n) { return n === 0 ? 20 : even(n - 1); }`,
    `return even(7);`,
    ["even(n number) number", "odd(n number) number"],
  ],
  "a string that is hashed": [
    `function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }`,
    `let s = ""; for (let i = 0; i < 9; i++) s += "w" + i; return hash(s) + hash("é");`,
    ["hash(s string) number"],
  ],
  "a string that is built": [
    `function pad(s, n) { return n > 0 ? pad("0" + s, n - 1) : s; }`,
    `return Number("1" + pad("7", 3)) + pad("ab", 2).length;`,
    ["pad(s string, n number) string"],
  ],
  "a number read from an object": [
    `function twice(v) { return v * 2; }
     function area(box) { return twice(box.w) * box.h; }`,
    `return area({ w: 3, h: 4 });`,
    ["twice(v number) number", "area(box) number"],
  ],
  "a result that a closure answers": [
    `function count(list) { let n = 0; const next = () => { n++; return n; }; for (const e of list) next(); return next(); }`,
    `return count(["a", "b"]);`,
    ["count(list) number"],
  ],
};

/** Programs in which a type that is not proven would change the answer. */
const KEPT: Readonly<Record<string, readonly [string, string, string[]]>> = {
  "a call with a string": [
    `function add(a, b) { return a + b; }`,
    `return add(1, 2) + Number(add("1", 2));`,
    ["add(a, b number)"],
  ],
  "a call that passes too little": [
    `function f(a, b) { return b === undefined ? a : a * b; }`,
    `return f(3) * 10 + f(3, 4);`,
    ["f(a number, b) number"],
  ],
  "a function that may end without a value": [
    `function pick(n) { if (n > 2) return n; }`,
    `return (pick(1) === undefined ? 1 : 2) + pick(5);`,
    ["pick(n number)"],
  ],
  "a missing element": [
    `function first(list) { return list[0]; }`,
    `return (first([]) === undefined ? 1 : 2) + first([5]);`,
    [],
  ],
  "a function that is handed out": [
    `function inc(n) { return n + 1; }`,
    `const f = [inc][0]; return inc(1) + Number(f("1"));`,
    [],
  ],
  "a bigint": [
    `function half(n) { return n / 2n; }
     function id(n) { return n; }`,
    `return Number(half(9n)) + id(1) + Number(id(2n));`,
    [],
  ],
  "a parameter that arguments replaces": [
    `function f(a) { arguments[0] = "x"; return typeof a === "string" ? 1 : 2; }`,
    `return f(1);`,
    [],
  ],
  "a parameter that another string is stored in": [
    `function last(s) { s = s + "!"; return s.length; }`,
    `return last("abc");`,
    ["last(s) number"],
  ],
  "a string nothing reads": [
    `function five(s) { return 5; }
     function given(s) { return s === undefined ? 1 : 2; }`,
    `const box = { s: "a" }; return five(box.s) + given(box.s);`,
    ["five(s string) number", "given(s string) number"],
  ],
  "a call that spreads": [
    `function sum(a, b) { return a + b; }`,
    `const rest = [2]; return sum(1, ...rest);`,
    ["sum(a, b) number"],
  ],
};

describe("what is proven", () => {
  it.each(Object.entries({ ...PROGRAMS, ...KEPT }))("%s", (_name, [functions, body, types]) => {
    expect(proven({ "main.js": numberProgramSource([functions, body]) })).toEqual(types);
  });
});

describe.each(["wasmgc", "linear"] as const)("the answers on %s", (backend) => {
  it.each(Object.entries({ ...PROGRAMS, ...KEPT }))("%s", async (_name, [functions, body]) => {
    const source = numberProgramSource([functions, body]);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});

const LIB = `export function mul(a, b) { return a * b; }
export function text(n) { return "n" + n; }
export const cfg = { n: 3, sep: "," };
function twice(v) { return v + v; }
export function doubled() { return twice(cfg.n); }
export function sep() { return cfg.sep; }
export function half() { return Math.floor(2.5); }`;

/** What is proven of `lib.js` where no other module reads or changes more than its functions. */
const WHOLE_LIB = [
  "mul(a number, b number) number",
  "text(n) string",
  "twice(v number) number",
  "doubled() number",
  "sep() string",
  "half() number",
];

interface Module {
  /** The entry, beside `lib.js`. */
  readonly main: string;
  readonly types: readonly string[];
  /** More of `lib.js`, and a module between the two. */
  readonly lib?: string;
  readonly mid?: string;
  /** What `run(7)` answers. */
  readonly answer: number | undefined;
}

const MODULES: Readonly<Record<string, Module>> = {
  "a typed entry that only passes values": {
    main: `import { mul as m } from "./lib.js";
      export function run(n: number): number { return Number(m(n, 2)); }`,
    types: WHOLE_LIB,
    answer: 14,
  },
  "a typed entry that answers a Boolean": {
    main: `import { mul } from "./lib.js";
      export function run(n: number): boolean { return !mul(n, 0); }`,
    types: WHOLE_LIB,
    answer: 1,
  },
  "an entry without a result": {
    main: `import { mul } from "./lib.js";
      export function run(n: number): void { mul(n, 2); }`,
    types: WHOLE_LIB,
    answer: undefined,
  },
  "an entry that hands an object of the module back to it": {
    main: `import { cfg, set, doubled } from "./lib.js";
      export function run(n: number): number { set(cfg, n); return Number(doubled()); }`,
    lib: "export function set(o, n) { o.n = '1' + n; }",
    types: ["half() number", "set(o, n number)"],
    answer: 1717,
  },
  "a module that exports an object of another one": {
    main: `import { c, t, doubled } from "./mid.js";
      export function run(n: number): number { t(c, n); return Number(doubled()); }`,
    lib: "export function set(o, n) { o.n = '1' + n; }",
    mid: `import { cfg, set, doubled } from "./lib.js"; export { cfg as c, set as t, doubled };`,
    types: ["half() number", "set(o, n number)"],
    answer: 1717,
  },
  "a module that exports a namespace": {
    main: `import { l } from "./mid.js"; import { set, doubled } from "./lib.js";
      export function run(n: number): number { set(l, n); return Number(doubled()); }`,
    lib: "export function set(o, n) { o.cfg.n = '1' + n; }",
    mid: `import * as l from "./lib.js"; export { l };`,
    types: [],
    answer: 1717,
  },
  "a function another module calls": {
    main: `import { mul, text as t } from "./lib.js";
      export function run(n: number): number { return mul(n, 2) + t(n).length; }`,
    types: ["mul(a number, b number) number", "text(n number)", "half() number"],
    answer: 16,
  },
  "a function another module calls with a string": {
    main: `import { mul, text } from "./lib.js";
      export function run(n: number): number { return mul("3", n) + text("abc").length + text(n).length; }`,
    types: ["mul(a, b number) number", "half() number"],
    answer: 27,
  },
  "a module read as an object": {
    main: `import * as lib from "./lib.js";
      export function run(n: number): number { return lib.mul(n, 2); }`,
    types: [],
    answer: 14,
  },
  "a module that changes another one's number": {
    main: `import { cfg, doubled } from "./lib.js";
      export function run(n: number): number { cfg.n = "4"; return Number(doubled()) + n; }`,
    types: ["half() number"],
    answer: 51,
  },
  "a module that changes another one's string": {
    main: `import { cfg, sep } from "./lib.js";
      export function run(n: number): number { cfg.sep = 5; return sep() + n; }`,
    types: ["half() number"],
    answer: 12,
  },
  "a module that changes a built-in": {
    main: `import { half } from "./lib.js";
      export function run(n: number): number { Math.floor = () => "abc"; return half().length + n; }`,
    types: [],
    answer: 10,
  },
};

describe("across modules", () => {
  it.each(Object.entries(MODULES))("%s", async (_name, { main, lib = "", mid = "", types, answer }) => {
    const files = { "lib.js": LIB + lib, "mid.ts": mid, "main.ts": main };
    expect(proven(files, "main.ts")).toEqual(types);
    const result = await compileMulti({ ...files }, "main.ts", {
      ...laneOptions("wasmgc"),
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    expect((exports.run as (n: number) => number)(7)).toBe(answer);
  });

  it("a default export, and names that come through a star", () => {
    const lib = "export default function twice(x) { return x * 2; } export function half(x) { return x / 2; }";
    const main = (call: string) =>
      `import d from './a.js'; import { half } from './lib.js'; export function run() { return d(${call}) + half(4); }`;
    const files = { "a.js": lib, "lib.js": "export * from './a.js';" };
    expect(proven({ ...files, "main.js": main("2") })).toEqual(["twice(x number) number", "half(x number) number"]);
    expect(proven({ ...files, "main.js": main("'2'") })).toEqual(["twice(x) number", "half(x number) number"]);
    const both = "export * from './a.js'; export { default as double } from './a.js';";
    expect(proven({ ...files, "lib.js": both, "main.js": main("2") })).toEqual([
      "twice(x number) number",
      "half(x number) number",
    ]);
  });

  it("a function that is taken with its module", () => {
    const files = {
      "a.js": "function f(x) { return x; } export { f as g };",
      "b.js": "export * as ns from './a.js';",
      "main.js": "import { ns } from './b.js'; import { g } from './a.js'; ns.g('a'); g(2); export function run() {}",
    };
    expect(proven(files)).toEqual([]);
    expect(proven({ ...files, "b.js": "export const ns = 1;" })).toEqual(["f(x number) number"]);
  });

  it("a function beside a module that is an object", () => {
    const files = {
      "a.js": "export function f(x) { return x < 2 ? x : f(x - 1) + 1; }",
      "b.js": "export const k = 1; export function g(x) { return x; }",
      "main.js": "import * as b from './b.js'; import { f } from './a.js'; f(b.k ? 2 : 3); export function run() {}",
    };
    expect(proven(files)).toEqual(["f(x number) number"]);
  });

  it("a function the host calls through a star", () => {
    const files = {
      "a.js": "export function f(x) { return x * 2; }",
      "main.js": "import { f } from './a.js'; export * from './a.js'; f(2);",
    };
    expect(proven(files)).toEqual([]);
  });

  describe("(#9644) a function that nobody calls, whose calls are compiled too", () => {
    const APPEND = "function append(list, value) { list[list.length] = value; return value; }";
    const source = (unused: string, used: string) => `${APPEND}
      function unused(list) { return append(list, ${unused}); }
      const list = [], box = { n: 3 }; append(list, ${used}); globalThis.answer = list; export {};`;

    it.each([
      ["'x'", "3"],
      ["true", "3"],
      ["undefined", "box.n"],
      ["{}", "'x'"],
      ["list.length", "'x'"],
    ])("passes %s, the others %s", (unused, used) => {
      expect(proven({ "main.js": source(unused, used) })).toEqual([]);
    });

    it("passes a literal of the type that the others pass", () => {
      expect(proven({ "main.js": source("4", "box.n") })).toEqual(["append(list, value number) number"]);
      expect(proven({ "main.js": source("'y'", "'x'") })).toEqual(["append(list, value string) string"]);
    });

    it("compiles in a library, which keeps it", { timeout: 120_000 }, async () => {
      await expect(compileRealmLibrary(source("'x'", "3"))).resolves.toBeInstanceOf(Uint8Array);
    });
  });

  it("the entry's own exports stay as the host calls them", () => {
    expect(proven({ "main.js": "export function run(n) { return n * 2; }" })).toEqual([]);
  });
});
