// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164 — the generated sweeps over an array that grew (the issue's story is
// in issue-7164-externref-vec-length-growth.test.ts).
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";
import { sampled, SWEEP, SWEEP_PRELUDE, sweepRows, sweepSource } from "./issue-7164-length-update-sweep-cases.js";

// Every array-producing method and every call form, applied to a grown array;
// each result is summarised per index as presence (`P` own / `H` absent) plus
// value class (`u` undefined, `O` a non-null object, `v` anything else).
describe("#7164 generated sweep", () => {
  programsAgreeWithNode(
    Object.entries(SWEEP).map(([name, expr]) => [
      name,
      `${SWEEP_PRELUDE}\nexport function test(): string { const g: any[] = []; g.push("y"); g.length = 3; return sum(${expr}); }`,
    ]),
  );
});

// Every form of a length update (`= n`, `++`, `--`, prefix forms, `+= k`,
// `-= k`) × element type × setup (with and without a plain `length =`
// elsewhere; after push / pop / shrink) × receiver (local, parameter, property
// chain). Every 23rd row covers every form × element pair.
describe("#7164 length-update sweep", () => {
  programsAgreeWithNode(
    sampled(sweepRows(), 23).map((row) => [
      row.key,
      sweepSource(row.form, row.element, row.setup, row.eqElsewhere, row.receiver),
    ]),
  );
});
