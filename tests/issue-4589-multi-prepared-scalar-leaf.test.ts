// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4589 multi-source Prepared scalar-leaf cutover", () => {
  itAnswersAsNode([
    [
      "is default-on, bypasses the poisoned direct body, and restores it with the kill switch",
      {
        "./entry.ts": `import type { Marker } from "./dep";
type KeepDependencyInProgram = Marker;
export function entryPure(x: number): number {
  return x + 4;
}`,
        "./dep.ts": `export interface Marker { readonly tag: "marker"; }`,
      },
      { entryPure: [-2.5] },
    ],
    [
      "pins canonical route counts, hashes, and kill-switch runtime parity",
      {
        "./entry.ts": `import { depPure as renamedPure } from "./dep";

let initialized: number = 40;

function initHelper(x: number): number {
  return x + 2;
}

initialized = initHelper(initialized);

export function entryPure(x: number): number {
  return x + 4;
}

export function callRenamed(x: number): number {
  return renamedPure(x);
}

export function readInit(): number {
  return initialized;
}`,
        "./dep.ts": `export function depPure(x: number): number {
  return x * 3;
}`,
      },
      { readInit: [], entryPure: [-2.5], callRenamed: [-2.5] },
    ],
    [
      "withdraws before skip for 'ambiguous graph candidates'",
      {
        "./entry.ts": `export function entryPure(x: number): number { return x + 4; }
export function otherPure(x: number): number { return x - 4; }`,
        "./dep.ts": `export interface Marker { readonly tag: "marker"; }`,
      },
      { entryPure: [-2.5], otherPure: [-2.5] },
    ],
    [
      "withdraws before skip for 'derived remainder support'",
      {
        "./entry.ts": "export function entryPure(x: number): number { return x % 2; }",
        "./dep.ts": `export interface Marker { readonly tag: "marker"; }`,
      },
      { entryPure: [-2.5] },
    ],
    [
      "withdraws before skip for 'class-bearing source'",
      {
        "./entry.ts": `export class Box {}
export function entryPure(x: number): number { return x + 4; }`,
        "./dep.ts": `export interface Marker { readonly tag: "marker"; }`,
      },
      { entryPure: [-2.5] },
    ],
    [
      "withdraws when another source re-exports the candidate",
      {
        "./entry.ts": `import type { Marker } from "./dep";
type KeepDependencyInProgram = Marker;
export function entryPure(x: number): number {
  return x + 4;
}`,
        "./dep.ts": `export interface Marker { readonly tag: "marker"; }`,
        "./bridge.ts": `export { entryPure } from "./entry";`,
      },
      { entryPure: [-2.5] },
    ],
  ]);
});
