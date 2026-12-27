// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7625 — a binding that names a module namespace through an import must read that namespace object.
//
// `import { ns } from "./mid"`, where mid has `export * as ns from "./dep"` (or `import * as ns …; export { ns }`),
// compiled to `ref.null extern`, so every use threw. Separately, two routes to one module's namespace built two
// objects. Each row compiles a small graph with `compileMulti` and compares `main()` with node's answer for the same
// sources (recorded from node 22 on 2026-11-28), on gc and standalone, with the IR path on and off.
//
// The identity rows return `10 * (a is non-null) + (a === b)` and are decoded into two separate assertions, so a null
// namespace cannot pass by being `===` to another null.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#7625 module namespace import bindings (standalone, IR on)", () => {
  itAnswersAsNode([
    [
      "a_read",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { return ns.g * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_renamed_import",
      {
        "entry.ts": `import { ns as q } from "./mid"; export function main(): number { return q.g * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_renamed_reexport",
      {
        "entry.ts": `import { m2 } from "./mid2"; export function main(): number { return m2.g * 10 + 3; }`,
        "mid2.ts": `export { ns as m2 } from "./mid";`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_export_star_carries",
      {
        "entry.ts": `import { ns } from "./mid2"; export function main(): number { return ns.g * 10 + 3; }`,
        "mid2.ts": `export * from "./mid";`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_as_value",
      {
        "entry.ts": `import { ns } from "./mid"; function take(o: any): number { return o.g; } export function main(): number { return take(ns) * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_keys",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { const k = Object.keys(ns); return k.length * 10 + (k[0] === "g" ? 3 : 0); }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "n2 (import * as ns; export { ns })",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { return ns.g * 10 + 3; }`,
        "mid.ts": `import * as ns from "./dep"; export { ns };`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "n3 (dep exports only a const)",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { return ns.g * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export const g = 7;",
      },
      { main: [] },
    ],
    [
      "n4 (dep exports only a function)",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { return ns.f() * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export function f(): number { return 7; }",
      },
      { main: [] },
    ],
    [
      "n1 guard (nested m.ns)",
      {
        "entry.ts": `import * as m from "./mid"; export function main(): number { return m.ns.g * 10 + 3; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "n5 guard (typeof ns)",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { return typeof ns === "object" ? 1 : 0; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export const g = 7;",
      },
      { main: [] },
    ],
    [
      "a_id_nonnull_vs_nested",
      {
        "entry.ts": `import * as d from "./dep"; import * as m from "./mid"; export function main(): number { const a: any = d; const b: any = m.ns; return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_id_nonnull_two_files",
      {
        "entry.ts": `import * as d from "./dep"; import { e } from "./other"; export function main(): number { const a: any = d; const b: any = e(); return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "other.ts": `import * as d2 from "./dep"; export function e(): any { return d2; }`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "a_id_named_vs_star",
      {
        "entry.ts": `import { ns } from "./mid"; import * as d from "./dep"; export function main(): number { const a: any = ns; const b: any = d; return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "d.f() beside a module augmentation",
      {
        "entry.ts": `import * as d from "./dep"; declare module "./dep" { export function h(): number; } export function main(): number { return d.f() * 10 + 3; }`,
        "dep.ts": "export function f(): number { return 7; }",
      },
      { main: [] },
    ],
    [
      "default import of `export { ns as default }`",
      {
        "entry.ts": `import d from "./mid"; export function main(): number { return d.g * 10 + 3; }`,
        "mid.ts": `import * as ns from "./dep"; export { ns as default };`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "default import of `export { ns as default }`: identity",
      {
        "entry.ts": `import d from "./mid"; import * as s from "./dep"; export function main(): number { const a: any = d; const b: any = s; return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "mid.ts": `import * as ns from "./dep"; export { ns as default };`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "default import of `export default ns`",
      {
        "entry.ts": `import d from "./mid"; export function main(): number { return d.g * 10 + 3; }`,
        "mid.ts": `import * as ns from "./dep"; export default ns;`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "default import of `export default ns`: identity",
      {
        "entry.ts": `import d from "./mid"; import * as s from "./dep"; export function main(): number { const a: any = d; const b: any = s; return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "mid.ts": `import * as ns from "./dep"; export default ns;`,
        "dep.ts": "export let g = 7;",
      },
      { main: [] },
    ],
    [
      "ns.bump(); ns.g",
      {
        "entry.ts": `import { ns } from "./mid"; export function main(): number { ns.bump(); return ns.g * 10 + 1; }`,
        "mid.ts": `export * as ns from "./dep";`,
        "dep.ts": "export let g = 7; export function bump(): void { g = 8; }",
      },
      { main: [] },
    ],
    [
      "self-cycle: import { ns } of dep's own namespace: known gap (node: 73)",
      {
        "entry.ts": `import { ns } from "./dep"; export function main(): number { return ns.g * 10 + 3; }`,
        "dep.ts": `export * as ns from "./dep"; export let g = 7;`,
      },
      { main: [] },
    ],
    [
      "self-cycle: identity: known gap (node: 11)",
      {
        "entry.ts": `import { ns } from "./dep"; import * as d from "./dep"; export function main(): number { const a: any = ns; const b: any = d; return (a !== null && a !== undefined ? 10 : 0) + (a === b ? 1 : 0); }`,
        "dep.ts": `export * as ns from "./dep"; export let g = 7;`,
      },
      { main: [] },
    ],
  ]);
});
