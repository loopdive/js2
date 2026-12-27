// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3214 A+B1 — imported HOF calls", () => {
  itAnswersAsNode([
    [
      "runs a checker-certified imported HOF with one cached bare function value",
      {
        "./entry.ts": `import { apply, identical } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number { return apply(fortyOne) + identical(fortyOne, fortyOne); }`,
        "./hof.ts": `export function apply(fn: () => number): number { return fn() + 1; }
export function identical(a: () => number, b: () => number): number {
  try { return a === b ? 1 : 0; } catch (_) { return 0; }
}`,
      },
      { main: [] },
    ],
    [
      "demotes safely when a user function occupies the cached trampoline name",
      {
        "./entry.ts": `import { apply } from "./hof.ts";
function fortyOne(): number { return 41; }
function __fn_tramp_fortyOne_cached(): number { return -1; }
export function main(): number { return apply(fortyOne); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      { main: [] },
    ],
    [
      "seeds a reassigned live function through the per-site fallback on collision",
      {
        "./entry.ts": `function value(): number { return 41; }
function __fn_tramp_value_cached(): number { return -1; }
export function main(): number {
  const before: any = value;
  value = function (): number { return 1; };
  return before() + (value as any)();
}`,
      },
      { main: [] },
    ],
    [
      "resolves renamed imports through a barrel",
      {
        "./entry.ts": `import { apply as run } from "./barrel.ts";
function fortyOne(): number { return 41; }
export function main(): number { return run(fortyOne); }`,
        "./hof.ts": "export default function (fn: () => number): number { return fn() + 1; }",
        "./barrel.ts": `export { default, default as apply } from "./hof.ts";`,
      },
      { main: [] },
    ],
    [
      "resolves default imports through a barrel",
      {
        "./entry.ts": `import run from "./barrel.ts";
function fortyOne(): number { return 41; }
export function main(): number { return run(fortyOne); }`,
        "./hof.ts": "export default function (fn: () => number): number { return fn() + 1; }",
        "./barrel.ts": `export { default, default as apply } from "./hof.ts";`,
      },
      { main: [] },
    ],
    [
      "preserves void calls and constant defaults (optimize=false)",
      {
        "./entry.ts": `import { apply, consume } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number { consume(fortyOne); return apply(fortyOne); }`,
        "./hof.ts": `export function apply(fn: () => number, add: number = 1): number { return fn() + add; }
export function consume(fn: () => number): void { fn(); }`,
      },
      { main: [] },
    ],
    [
      "preserves wrapped imported void-call effects in final and loop early returns",
      {
        "./entry.ts": `import { consume } from "./hof.ts";
let total: number = 0;
function bump(): number { total += 21; return total; }
function finalReturn(): void { return (void consume(bump)); }
function loopEarlyReturn(): void {
  while (true) { return ((consume(bump))); }
  return;
}
function conditionalReturn(flag: boolean): void {
  return flag ? consume(bump) : consume(bump);
}
export function main(): number {
  finalReturn();
  loopEarlyReturn();
  conditionalReturn(true);
  return total;
}`,
        "./hof.ts": "export function consume(fn: () => number): void { fn(); }",
      },
      { main: [] },
    ],
    [
      "rejects an imported void result used by a value composite before claiming",
      {
        "./entry.ts": `import { consume } from "./hof.ts";
function value(): number { return 41; }
export function main(): number { return !consume(value) ? 42 : 0; }`,
        "./hof.ts": "export function consume(fn: () => number): void { fn(); }",
      },
      {},
    ],
    [
      "keeps fast-mode numeric imported HOF calls representation-safe",
      {
        "./entry.ts": `import { apply } from "./hof.ts";
function double(value: number): number { return value * 2; }
export function main(): number { return apply(double, 20) + 1; }`,
        "./hof.ts": `export function apply(fn: (value: number) => number, value: number): number {
  return fn(value) + 1;
}`,
      },
      { main: [] },
    ],
    [
      "preserves expression-default sentinels, host undefined, and arguments.length",
      {
        "./entry.ts": `import { expressionDefault, optionalLabel } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number {
  return expressionDefault(fortyOne) + optionalLabel(fortyOne);
}`,
        "./hof.ts": `function one(): number { return 1; }
export function expressionDefault(fn: () => number, add: number = one()): number {
  return arguments.length * 10 + fn() + add;
}
export function optionalLabel(fn: () => number, label?: string): number {
  return arguments.length * 100 + (label === undefined ? fn() + 1 : 0);
}`,
      },
      { main: [] },
    ],
    [
      "rejects stored import before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts"; const stored = apply; function fortyOne(): number { return 41; } export function main(): number { return stored(fortyOne); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      {},
    ],
    [
      "rejects arrow callback before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts"; export function main(): number { return apply((): number => 41); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      {},
    ],
    [
      "rejects reassigned callback before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts"; function value(): number { return 41; } value = function (): number { return 40; }; export function main(): number { return apply(value); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      {},
    ],
    [
      "rejects spread arguments before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts"; function value(): number { return 41; } export function main(): number { return apply(...[value]); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      {},
    ],
    [
      "rejects extra arguments before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts"; function value(): number { return 41; } export function main(): number { return apply(value, 1); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      {},
    ],
    [
      "admits a compatible imported overload set (#5300) and computes the call",
      {
        "./entry.ts": `import { apply } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number { return apply(fortyOne); }`,
        "./hof.ts": `function apply(fn: () => number): number;
function apply(fn: () => number): number { return fn() + 1; }
export { apply };`,
      },
      { main: [] },
    ],
    [
      "rejects an imported live/reassigned target before claiming",
      {
        "./entry.ts": `import { apply } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number { return apply(fortyOne); }`,
        "./hof.ts": `export function apply(fn: () => number): number { return fn() + 1; }
[apply] = [function (fn: () => number): number { return fn() + 2; }];`,
      },
      {},
    ],
    [
      "keeps the imported-function widening disabled for standalone",
      {
        "./entry.ts": `import { apply } from "./hof.ts";
function fortyOne(): number { return 41; }
export function main(): number { return apply(fortyOne); }`,
        "./hof.ts": "export function apply(fn: () => number): number { return fn() + 1; }",
      },
      { main: [] },
    ],
  ]);
});
