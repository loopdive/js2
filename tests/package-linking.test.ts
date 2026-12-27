// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2527 — a program and the npm packages it imports.
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { instantiateProject } from "./helpers/instantiate-project.js";

type Files = Readonly<Record<string, string>>;

function writePackage(directory: string, name: string, files: Files): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name, main: "index.ts" }));
  for (const [file, source] of Object.entries(files)) writeFileSync(join(directory, file), source);
}

const newProject = () => mkdtempSync(join(tmpdir(), "js2-packages-"));

/** A function that starts the program `main` of the project `root` anew and gives its `run`. */
async function programOf(root: string, main: string): Promise<() => Promise<() => unknown>> {
  writeFileSync(join(root, "main.ts"), main);
  const result = await compileProject(join(root, "main.ts"));
  return async () => (await instantiateProject(result)).instance.exports.run as () => unknown;
}

const ROWS: readonly { name: string; packages: Record<string, Files>; main: string; answers: number[] }[] = [
  {
    name: "an aliased named function",
    packages: { fn: { "index.ts": "export function add(a: number, b: number): number { return a + b; }" } },
    main: 'import { add as sum } from "fn"; export function run(): number { return sum(2, 3); }',
    answers: [5],
  },
  {
    name: "a package that depends on another",
    packages: {
      "base-fn": { "index.ts": "export function double(x: number): number { return x * 2; }" },
      "top-fn": {
        "index.ts":
          'import { double as scale } from "base-fn"; export function answer(x: number): number { return scale(x) + 1; }',
      },
    },
    main: 'import { answer } from "top-fn"; export function run(): number { return answer(3); }',
    answers: [7],
  },
  {
    name: "re-exports of another package's functions",
    packages: {
      "leaf-fn": {
        "index.ts": `export function inc(x: number): number { return x + 1; }
export function double(x: number): number { return x * 2; }
export default function triple(x: number): number { return x * 3; }
export class Unused {}`,
      },
      "barrel-fn": {
        "index.ts": `export { inc as plusOne } from "leaf-fn";
export { default as timesThree } from "leaf-fn";
export * from "leaf-fn";`,
      },
    },
    main: 'import { plusOne, timesThree, double } from "barrel-fn"; export function run(): number { return plusOne(2) + timesThree(2) + double(2); }',
    answers: [13],
  },
  {
    name: "a function that counts its calls",
    packages: {
      stateful: { "index.ts": "let counter = 0; export function next(): number { counter += 1; return counter; }" },
    },
    main: 'import { next } from "stateful"; export function run(): number { return next(); }',
    answers: [1, 2],
  },
  {
    name: "a function beside values and classes nobody uses",
    packages: {
      mixed: {
        "index.ts": `export function add(a: number, b: number): number { return a + b; }
export const answer = 42;
export class Box {}`,
      },
    },
    main: 'import { add } from "mixed"; export function run(): number { return add(2, 3); }',
    answers: [5],
  },
  {
    name: "a primitive value",
    packages: {
      "mixed-value": {
        "index.ts": `export function add(a: number, b: number): number { return a + b; }
export const answer = 42;
export class Box {}`,
      },
    },
    main: 'import { answer } from "mixed-value"; export function run(): number { return answer; }',
    answers: [42],
  },
  {
    name: "an object with state",
    packages: {
      "object-pkg": {
        "index.ts": "export const state = { count: 0, next() { this.count += 1; return this.count; } };",
      },
    },
    main: 'import { state } from "object-pkg"; export function run(): number { return state.next(); }',
    answers: [1, 2],
  },
  {
    name: "an arrow function",
    packages: { "closure-pkg": { "index.ts": "export const add = (x: number): number => x + 7;" } },
    main: 'import { add } from "closure-pkg"; export function run(): number { return add(5); }',
    answers: [12],
  },
  {
    name: "a class",
    packages: {
      "class-pkg": {
        "index.ts":
          "export class Box { value: number; constructor(value: number) { this.value = value; } get(): number { return this.value; } }",
      },
    },
    main: 'import { Box } from "class-pkg"; export function run(): number { return new Box(9).get(); }',
    answers: [9],
  },
  {
    name: "a default object and the namespace",
    packages: {
      "namespace-pkg": {
        "index.ts":
          "export const answer = 4; export function inc(x: number): number { return x + 1; } export default { answer };",
      },
    },
    main: 'import value, * as ns from "namespace-pkg"; export function run(): number { return value.answer + ns.inc(ns.answer); }',
    answers: [9],
  },
  {
    name: "a class used as a type only",
    packages: { "type-pkg": { "index.ts": "export class Box {}" } },
    main: 'import { Box } from "type-pkg"; let value: Box | undefined; export function run(): number { return value ? 1 : 0; }',
    answers: [0],
  },
  {
    name: "a default function",
    packages: { "default-fn": { "index.ts": "export default function scale(x: number): number { return x * 4; }" } },
    main: 'import scale from "default-fn"; export function run(): number { return scale(3); }',
    answers: [12],
  },
  {
    name: "packages that import each other",
    packages: {
      "cycle-a": {
        "index.ts": 'import { b } from "cycle-b"; export function a(x: number): number { return b(x) + 1; }',
      },
      "cycle-b": {
        "index.ts":
          'import { a } from "cycle-a"; export function b(x: number): number { return x === 0 ? 0 : a(x - 1); }',
      },
    },
    main: 'import { a } from "cycle-a"; export function run(): number { return a(3); }',
    answers: [4],
  },
  {
    name: "relative re-exports, aliases and default re-exports",
    packages: {
      "barrel-fn": {
        "index.ts": `function local(x: number): number { return x - 1; }
export { local as localAlias };
export { add as sum } from "./impl";
export { default as inc } from "./default";
export * from "./more";
export const unused = 99;
export class Unused {}`,
        "impl.ts": "export function add(a: number, b: number): number { return a + b; }",
        "default.ts": "export default function inc(x: number): number { return x + 1; }",
        "more.ts": "export function triple(x: number): number { return x * 3; }",
      },
    },
    main: 'import { sum as add, inc, triple, localAlias } from "barrel-fn"; export function run(): number { return add(2, 3) + inc(4) + triple(2) + localAlias(4); }',
    answers: [19],
  },
];

it.each(ROWS)("$name", async ({ packages, main, answers }) => {
  const root = newProject();
  for (const [name, files] of Object.entries(packages)) writePackage(join(root, "node_modules", name), name, files);
  const start = await programOf(root, main);
  // Each start has a state of its own.
  for (let i = 0; i < 2; i++) {
    const run = await start();
    expect(answers.map(() => run())).toEqual(answers);
  }
});

it("a package that node_modules holds as a link", async () => {
  const root = newProject();
  const store = join(root, ".store", "linked-pkg");
  writePackage(store, "linked-pkg", { "index.ts": "export function answer(): number { return 42; }" });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(store, join(root, "node_modules", "linked-pkg"), "dir");
  const start = await programOf(
    root,
    'import { answer } from "linked-pkg"; export function run(): number { return answer(); }',
  );
  expect((await start())()).toBe(42);
});
