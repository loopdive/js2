// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8668 — an object literal is the dynamic value (#8492), so a function that makes one has a dynamic value in it, and
// a read of its member must be known to be a number (`preparedOrdinaryPropertyRead`) or to be the dynamic value. It was
// neither: `n = o.x` left `n` a typed local and then refused the store, and the whole function aborted.
import { afterEach, expect, it, vi } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { ts } from "../src/ts-api.js";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, nodeOut, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

/** What a read of `o$.x` is stored into, `n$`. `KIND` is `var` or `let`, `$` the row's own suffix. */
const STORES = [
  "KIND o$ = { x: 1 }; KIND n$ = 0; n$ = o$.x;",
  "KIND o$ = { x: 1 }; KIND n$ = o$.x;",
  "KIND o$ = { x: 1 }; KIND n$ = 0; n$ += o$.x;",
  "KIND o$ = { x: 1 }; KIND n$ = 0; n$ = n$ + o$.x;",
  "KIND o$ = { x: 1 }; KIND n$ = 0; for (KIND i$ = 0; i$ < 3; i$++) n$ = n$ + o$.x;",
  "KIND o$ = { x: 'a' }; KIND n$ = ''; n$ = o$.x;",
  "KIND o$ = { x: 'a' }; KIND n$ = 'b'; n$ = n$ + o$.x;",
  "KIND o$ = { x: true }; KIND n$ = false; n$ = o$.x;",
  "KIND o$ = { x: 1 }; KIND n$ = 0; if (yes) n$ = o$.x;",
  "KIND o$ = { x: 1, y: 2 }; KIND n$ = 0; n$ = o$.y; o$.x = 5; n$ = n$ + o$.x;",
  "KIND o$ = { p: { x: 1 } }; KIND n$ = 0; n$ = o$.p.x;",
  "KIND o$ = { x: 1 }; o$ = { x: 'b' }; KIND n$ = 0; n$ = o$.x;",
  "KIND o$ = { x: 1 }; KIND p$ = o$; p$.x = 'z'; KIND n$ = 0; n$ = o$.x;",
  // `Math.sqrt` answers a number whatever it is given.
  "KIND o$ = { x: 4 }; KIND n$ = 0; n$ = Math.sqrt(o$.x);",
  // A postfix operator answers a number, whatever it is applied to.
  "KIND o$ = { x: 1 }; KIND n$ = 0; KIND i$ = 5; n$ = i$++; n$ = n$ + o$.x++; n$ = n$ + i$;",
  // The length of a typed string is a number, whatever else the function holds.
  "KIND o$ = { x: 4 }; KIND n$ = 0; n$ = 'abc'.length; n$ = n$ + o$.x;",
];

const rows = (kind: "var" | "let", place: (store: string, name: string) => string): string[] =>
  STORES.map((store, i) => place(store.replaceAll("KIND", kind).replaceAll("$", `${kind}${i}`), `n${kind}${i}`));

const program = (lines: readonly string[]): string => ['var yes = true, out = "";', ...lines].join("\n");

const inFunction = (store: string, n: string): string =>
  `function f${n}() { ${store} return ${n}; }\nout += typeof f${n}() + f${n}() + ",";`;

it(
  "stores a member of a function's literal as node does",
  async () => agreesWithNode(program([...rows("var", inFunction), ...rows("let", inFunction)]), true, runnerOptions()),
  SLOW,
);

it(
  "stores a member of a top-level literal as node does",
  async () =>
    agreesWithNode(
      // A top-level `let` that is stored the dynamic value is #8508's.
      program(rows("var", (store, n) => `${store}\nout += typeof ${n} + ${n} + ",";`)),
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "stores a member whose value is the local it is stored into",
  async () =>
    agreesWithNode(
      `function own(v) { let a = 0; for (let i = 0; i < 2; i++) { const o = { x: a }; a = o.x; a = v; }
  const p = { x: a }; return typeof p.x + p.x; }
function pair(v) { let a = 0, b = 0;
  for (let i = 0; i < 3; i++) { const o = { x: b }, q = { y: a }; a = o.x; b = q.y; if (i === 1) b = v; }
  return typeof a + a + typeof b + b; }
function count(n) { let x = 0; for (let i = 0; i < n; i++) { const v = { x: x + 1 }; x = v.x; } return x; }
var out = [own("s"), own(1), pair("s"), pair(2), count(5)].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "keeps an annotated slot, result and argument typed",
  async () => {
    const typescript = { ...preparedOptions(), fileName: "entry.ts", allowJs: false } as Test262CompileOptions;
    await agreesWithNode(
      `function plus(n: number): number { return n + 1; }
function result(): number { const o = { x: 1 }; return o.x; }
function store(): number { const o = { x: 2 }; let p: number = 0; p = o.x; return p; }
function initial(): number { const o = { x: 3 }; const p: number = o.x; return p; }
function argument(): number { const o = { x: 4 }; return plus(o.x); }
function sum(): number { const o = { x: 5, y: 6 }; return o.x + o.y; }
function loop(): number { const o = { x: 7 }; let s = 0; for (let i = 0; i < 3; i++) s = s + o.x; return s; }
function root(): number { const o = { x: 81 }; return Math.sqrt(o.x); }
function step(): number { const o = { x: 9 }; let i = 1; return plus(i++) + i++ + o.x; }
function lengths(): number { const o = { x: 9 }; const s = "abc"; return plus(s.length) + \`ab\`.length + o.x; }
var out = [result(), store(), initial(), argument(), sum(), loop(), root(), step(), lengths()].join();`,
      true,
      typescript,
      (body) => nodeOut(ts.transpile(body)),
    );
  },
  SLOW,
);

it(
  "reads the value of a getter that may return anything",
  async () =>
    agreesWithNode(
      `function hoisted() { const o = { get x() { return later; } }; var n = 0; n = o.x; return typeof n + typeof o.x; }
var out = hoisted(), later = 1;
function retyped() { const o = { get x() { return later; } }; var n = 0; n = o.x; return n + 1 + (o.x + 1); }
function typed() { const o = { get x() { return 4; } }; var n = 0; n = o.x; return n + o.x; }
later = "q";
out = [out, retyped(), typed()].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "reads what an accessor literal's property holds after a write, a delete or a redefinition",
  async () =>
    agreesWithNode(
      `function kind(v) { return typeof v + v; }
function written() { const o = { get x() { return 1; }, y: 2 }; o.y = "s"; let n = 0; n = o.y; return kind(n); }
function returned() { const o = { get x() { return 1; }, y: 2 }; o.y = "s"; return o.y; }
function deleted() { const o = { get x() { return 1; }, y: 2 }; delete o.y; let n = 0; n = o.y; return kind(n); }
function redefined() { const o = { get x() { return 1; } }; Object.defineProperty(o, "x", { value: "s" });
  let n = 0; n = o.x; return kind(n); }
function byGetter() { const o = { get x() { this.y = "s"; return 1; }, y: 2 }; o.x; let n = 0; n = o.y; return kind(n); }
function byItself() { const o = { get x() { Object.defineProperty(this, "x", { value: "s" }); return 1; } };
  o.x; let n = 0; n = o.x; return kind(n); }
function untouched() { const o = { get x() { return this.y + 1; }, y: 2 }; let n = 0; n = o.x; return kind(n) + o.y; }
var out = [written(), kind(returned()), deleted(), redefined(), byGetter(), byItself(), untouched()].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "reads a property the literal names by a computed key",
  async () =>
    agreesWithNode(
      `var later = 1;
function kind(v) { return typeof v + v; }
function stored() { const o = { ["x"]: later }; let n = 0; n = o.x; return kind(n); }
function returned() { const o = { ["x"]: later }; return o.x; }
function unknown(key) { let n = 0; n = ({ [key]: 1 }).x; return kind(n); }
later = "q";
var out = [stored(), kind(returned()), unknown("x"), unknown("y")].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "returns a member beside a value of another kind",
  async () =>
    agreesWithNode(
      `function kinds(c) { var o = { x: 4 }; if (c === 1) return "a"; if (c === 2) return true; if (c === 3) return; return o.x; }
var out = [kinds(0), kinds(1), kinds(2), typeof kinds(3)].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

/** What `run` of `entry` answers, with `library` as the module it imports. */
async function runModules(library: string, entry: string): Promise<unknown> {
  const files = { "a.ts": library, "entry.ts": entry };
  const compiled = await compilePreparedBenchmark({ files, entry: "entry.ts" }, { target: "standalone" });
  if (!compiled.ok) return compiled.error;
  const exports = new WebAssembly.Instance(new WebAssembly.Module(compiled.binary), {}).exports;
  (exports.__module_init as (() => void) | undefined)?.();
  return (exports.run as () => unknown)();
}

const LIBRARY = `export const o = { get z() { return 1; }, x: 1 };
export function read(): number { return o.x; }`;
const ASKING = `export const o = { get z() { return 1; }, x: 1 };
export function read(): number { return typeof o.x === "undefined" ? 5 : 6; }`;

it.each([
  ["reads", LIBRARY, "return read() + o.x;", 2],
  ["only names", LIBRARY, "return read();", 1],
  // The assertion is TypeScript's only way to write a delete of a property that is always there.
  ["deletes a member of", ASKING, "delete (o.x as any); return read();", 5],
])(
  "answers right where another file %s the literal it imports",
  async (_, library, body, want) => {
    const entry = `import { o, read } from "./a";\nexport function run(): number { ${body} }`;
    expect(await runModules(library, entry)).toBe(want);
  },
  SLOW,
);

it(
  "reads undefined after a delete through an assertion",
  async () => {
    const body = `const o = { x: 1 }; delete (o.x as any); return typeof o.x === "undefined" ? 5 : 6;`;
    expect(await runModules("export {};", `export function run(): number { ${body} }`)).toBe(5);
  },
  SLOW,
);
