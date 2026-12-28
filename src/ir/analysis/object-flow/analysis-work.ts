// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9974) What the analysis spends its work on, counted for a report. Counts are the same in each run, unlike times.
import type ts from "typescript";
import { type Known, objectsOf } from "./known.js";
import type { AbstractObject, Key } from "./objects.js";

/**
 * Measured on Acorn, Lodash, esbuild and the plugins of prettier (2026-12-27): 3 to 7 µs for an expression that is
 * evaluated, 1 to 2 µs for a function that a call follows.
 */
const EVALUATION = 3;
const CALL = 1;

const NOWHERE: ReadonlySet<ts.Node> = new Set();

export class AnalysisWork {
  /** By the expression that is evaluated or calls. */
  readonly byExpression = new Map<ts.Node, number>();
  /** Of the accessors that reads and stores run, by the code that gives them to an object. */
  readonly byDefinition = new Map<ts.Node, number>();
  /** What defines the accessors that an object has under one name: several places can define the same one. */
  readonly #definitions = new Map<Known, Map<AbstractObject, Set<ts.Node>>>();
  readonly #unspelled = new Set<ts.Node>();

  /** Another analysis of the program follows, which counts alone: what the last one did shows nothing of the program. */
  startOver(): void {
    for (const counted of [this.byExpression, this.byDefinition, this.#definitions, this.#unspelled]) counted.clear();
  }

  evaluates(at: ts.Node): void {
    add(this.byExpression, at, EVALUATION);
  }

  callsFrom(at: ts.Node, callee: Known): void {
    add(this.byExpression, at, objectsOf(callee).length * CALL);
  }

  /** `at` reads or stores a property, which runs `accessors`: the work is that of their definitions, and not of `at`. */
  runs(accessors: Known, at: ts.Node): void {
    const definitions = this.#definitions.get(accessors);
    for (const accessor of objectsOf(accessors)) {
      const places = definitions?.get(accessor) ?? NOWHERE;
      for (const place of places) add(this.byDefinition, place, CALL / places.size);
      if (places.size > 0) add(this.byExpression, at, -CALL);
    }
  }

  /** `at` puts `accessors` into `cell`, all that an object has under `key`. */
  defines(cell: Known, accessors: Known, key: Key, at: ts.Node): void {
    if (typeof key !== "string") this.#unspelled.add(at);
    if (!this.#definitions.has(cell)) this.#definitions.set(cell, new Map());
    const definitions = this.#definitions.get(cell)!;
    for (const accessor of objectsOf(accessors)) {
      if (!definitions.has(accessor)) definitions.set(accessor, new Set());
      definitions.get(accessor)!.add(at);
    }
  }

  /** Whether the analysis knows each name under which `at` defines accessors. */
  knowsNames(at: ts.Node): boolean {
    return !this.#unspelled.has(at);
  }
}

function add(counts: Map<ts.Node, number>, key: ts.Node, work: number): void {
  counts.set(key, (counts.get(key) ?? 0) + work);
}
