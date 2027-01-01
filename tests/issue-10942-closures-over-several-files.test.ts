// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10942: closures and functions take and give numbers as numbers in programs of several files as well. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as provenTypes from "../src/ir/functions/proven-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { checkModules } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** The functions whose results are numbers, with the parameters that are: `add(a, b)`. */
const typed = new Set<string>();
const { provenTypes: prove } = provenTypes;
vi.spyOn(provenTypes, "provenTypes").mockImplementation((...of) => {
  const proven = prove(...of);
  const numbers = new Set(
    proven.flatMap(({ declaration, type }) => (type === "number" ? [declaration as ts.Node] : [])),
  );
  for (const fn of numbers) {
    if (!ts.isFunctionLike(fn) || fn.getSourceFile().fileName.includes("__js2b")) continue;
    const name = fn.name ?? (fn.parent as Partial<ts.VariableDeclaration>).name;
    const parameters = fn.parameters.filter((parameter) => numbers.has(parameter));
    typed.add(`${name?.getText() ?? "?"}(${parameters.map((parameter) => parameter.name.getText()).join(", ")})`);
  }
  return proven;
});
beforeEach(() => typed.clear());

type Modules = Readonly<Record<string, string>>;
const ADD = `export const add = (a, b) => a + b; export const half = (x) => x / 2;`;
/** Only a program that can have structs is analyzed as a whole. */
const MARK = "class Mark { constructor(at) { this.at = at; } next() { return new Mark(this.at + 1); } }";
const main = (imports: string, body: string, more = ""): string =>
  `${imports} ${MARK} ${more} export function test() { new Mark(1).next(); const out = []; const see = (v) => { out.push(typeof v + v); }; ${body} return out.join(); }`;

/** Modules that import each other are not analyzed as a whole. */
const CYCLES: ReadonlySet<string> = new Set([
  "a call before the other module ran",
  "strict tail calls in a cycle of modules",
]);

const PROGRAMS: readonly (readonly [what: string, typed: readonly string[], modules: Modules])[] = [
  [
    "a closure that two modules call",
    ["add(a, b)", "half(x)", "mean(a, b)"],
    {
      "add.mjs": ADD,
      "mean.mjs": `import { add, half } from "./add.mjs"; export const mean = (a, b) => half(add(a, b));`,
      "main.mjs": main(
        `import { add } from "./add.mjs"; import { mean } from "./mean.mjs";`,
        `see(add(1, 2)); see(mean(3, 6));`,
      ),
    },
  ],
  [
    "a string from one of the modules",
    ["half(x)"],
    {
      "add.mjs": ADD,
      "text.mjs": `import { add } from "./add.mjs"; export const greet = () => add("a", 1);`,
      "main.mjs": main(
        `import { add, half } from "./add.mjs"; import { greet } from "./text.mjs";`,
        `see(add(1, 2)); see(greet()); see(half(5));`,
      ),
    },
  ],
  [
    "a call through the namespace, and a re-export",
    [],
    {
      "add.mjs": ADD,
      "again.mjs": `export { half as part } from "./add.mjs";`,
      "main.mjs": main(
        `import * as all from "./add.mjs"; import { part } from "./again.mjs";`,
        `see(all.add(1, 2)); see(part(3));`,
      ),
    },
  ],
  [
    "a closure that another module calls as its parameter",
    // `b` can be missing, as the flow does not compare the index with the length.
    ["fold(from)", "sum(a)"],
    {
      "fold.mjs": `export const fold = (list, from, join) => { let all = from; for (let i = 0; i < list.length; i++) all = join(all, list[i]); return all; };`,
      "main.mjs": main(
        `import { fold } from "./fold.mjs";`,
        `see(fold([1, 2, 4], 0, sum));`,
        `const sum = (a, b) => a + b;`,
      ),
    },
  ],
  [
    "closures of two modules at one call",
    ["inc(x)", "twice(x)"],
    {
      "inc.mjs": `export const inc = (x) => x + 1;`,
      "twice.mjs": `export const twice = (x) => x * 2;`,
      "main.mjs": main(
        `import { inc } from "./inc.mjs"; import { twice } from "./twice.mjs";`,
        `let s = 0; for (let i = 0; i < 9; i++) { const f = i & 1 ? inc : twice; s = f(s) + i; } see(s);`,
      ),
    },
  ],
  [
    "one of them gives a text",
    [],
    {
      "inc.mjs": `export const inc = (x) => x + 1;`,
      "text.mjs": `export const text = (x) => "t" + x;`,
      "main.mjs": main(
        `import { inc } from "./inc.mjs"; import { text } from "./text.mjs";`,
        `for (let i = 0; i < 4; i++) { const f = i & 1 ? inc : text; see(f(i)); }`,
      ),
    },
  ],
  [
    "a live binding that gets another closure",
    [],
    {
      "live.mjs": `export let f = (x) => x + 1; export function swap() { f = (x) => "s" + x; }`,
      "main.mjs": main(`import { f, swap } from "./live.mjs";`, `see(f(1)); swap(); see(f(1));`),
    },
  ],
  [
    "a member that another module replaces",
    [],
    {
      "ops.mjs": `export const ops = { add: (a, b) => a + b };`,
      "patch.mjs": `import { ops } from "./ops.mjs"; export const patch = () => { ops.add = (a, b) => [a, b].join("&"); };`,
      "main.mjs": main(
        `import { ops } from "./ops.mjs"; import { patch } from "./patch.mjs";`,
        `see(ops.add(1, 2)); patch(); see(ops.add(1, 2));`,
      ),
    },
  ],
  [
    "a missing argument",
    [],
    {
      "add.mjs": ADD,
      "main.mjs": main(`import { add } from "./add.mjs";`, `see(add(1, 2)); see(add(1)); see(add());`),
    },
  ],
  [
    "a default export, and a closure that a closure gives",
    [],
    {
      "adder.mjs": `export default (k) => (x) => x + k;`,
      "main.mjs": main(`import adder from "./adder.mjs";`, `const f = adder(3); see(f(4)); see(adder(1)(2));`),
    },
  ],
  [
    "a call before the other module ran",
    [],
    {
      "late.mjs": `import { early } from "./early.mjs"; export const late = (x) => x + 1; export const was = early;`,
      "early.mjs": `import { late } from "./late.mjs"; export let early; try { early = late(1); } catch (e) { early = "threw"; }`,
      "main.mjs": main(`import { late, was } from "./late.mjs";`, `see(was); see(late(1));`),
    },
  ],
  [
    "strict tail calls in a cycle of modules",
    [],
    {
      "even.mjs": `import { odd } from "./odd.mjs"; export const even = (n) => (n === 0 ? "even" : odd(n - 1));`,
      "odd.mjs": `import { even } from "./even.mjs"; export const odd = (n) => (n === 0 ? 1 : even(n - 1));`,
      "main.mjs": main(`import { even } from "./even.mjs";`, `see(even(5000)); see(even(5001));`),
    },
  ],
  [
    "strict tail calls over the modules",
    ["last(n)", "odd(n)"],
    {
      "last.mjs": `export const last = (n) => n * 2; export const word = (n) => "w" + n;`,
      "odd.mjs": `import { last } from "./last.mjs"; export const odd = (n) => last(n + 1);`,
      "either.mjs": `import { last, word } from "./last.mjs"; export const either = (n) => (n > 2 ? last(n) : word(n));`,
      "main.mjs": main(
        `import { odd } from "./odd.mjs"; import { either } from "./either.mjs";`,
        `see(odd(3)); see(either(1)); see(either(4));`,
      ),
    },
  ],
  [
    "a built-in that another module replaces",
    [],
    {
      "patch.mjs": `const { floor } = Math; export const patch = () => { Math.floor = (x) => "f" + floor(x); }; export const undo = () => { Math.floor = floor; };`,
      "low.mjs": `export const low = (x) => Math.floor(x);`,
      "main.mjs": main(
        `import { patch, undo } from "./patch.mjs"; import { low } from "./low.mjs";`,
        `see(low(1.5)); patch(); see(low(2.5)); undo();`,
      ),
    },
  ],
];

describe.each(["standalone", "linear"] as const)("#10942 closures of several files: %s", TIMEOUT, (target) => {
  it.each(PROGRAMS)("%s", async (what, expected, modules) => {
    await checkModules(modules, CYCLES.has(what) ? [] : ["Mark"], target);
    const own = [...typed].filter((each) => !/^(unit|test|see|next)\(/.test(each));
    expect(own.sort()).toEqual([...expected].sort());
  });
});

describe("#10942 what the host can call", TIMEOUT, () => {
  it.each([
    ["a closure of the entry", ["add(a, b)"], "export const inc = (x) => x + 1;"],
    ["a closure that the entry hands on", [], `export { half } from "./add.js";`],
  ])("leaves %s", async (_, expected, more) => {
    const files = {
      "add.js": ADD,
      "seen.js": `export class Seen { constructor() { this.count = 0; } } export const seen = new Seen();`,
      "main.js": `import { add } from "./add.js"; import { seen } from "./seen.js"; ${more}
        export function run() { seen.count = add(1, 2); return seen.count; }`,
    };
    const result = await compileMulti(files, "main.js", {
      ...laneOptions("wasmgc"),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    } as never);
    expect(result.errors).toEqual([]);
    expect([...typed]).toEqual(expected);
  });
});
