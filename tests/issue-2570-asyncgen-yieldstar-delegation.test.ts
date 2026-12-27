// #2570 — lazy/suspending async-generator runtime: `yield*` DELEGATION.
//
// The issue's repro: an eager generator runtime drains `yield* inner()` to
// completion BEFORE the consumer's first `.next()`, so side effects of the
// delegated iterator run at construction time — violating the spec's lazy,
// one-step-per-`next()` semantics (`log.length === 0` must hold right after
// `outer()`).
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2570 async-generator yield* delegation (lazy, suspending)", () => {
  itAnswersAsNode([
    [
      "THE issue repro: nothing runs before the first next(); side effects interleave one step per next()",
      `let log: number[] = [];
export async function* inner(): AsyncGenerator<number> {
  log.push(1);
  yield 10;
  log.push(2);
  yield 20;
  log.push(3);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}
export async function steps() {
  const from = outer();
  const seen: number[] = [log.length];
  for await (const value of from) seen.push(value, log.length);
  return seen.concat(log);
}`,
      { steps: [] },
    ],
    [
      "GENUINE two-level suspension: a pending inner awaited yield suspends the OUTER frame; the drain resumes both",
      `export async function* inner(): AsyncGenerator<number> {
  yield await Promise.resolve(1).then((v: number) => v + 10);
  yield await Promise.resolve(2).then((v: number) => v + 10);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}
export async function all() {
  const seen: number[] = [];
  try {
    for await (const value of outer()) seen.push(value);
  } catch (reason) {
    seen.push(-reason);
  }
  return seen;
}`,
      { all: [] },
    ],
    [
      "composes: plain yields around TWO delegate segments, inner params/args",
      `export async function* inner(base: number): AsyncGenerator<number> {
  yield base;
  yield base + 1;
}
export async function* outer(): AsyncGenerator<number> {
  yield 1;
  yield* inner(100);
  yield 2;
  yield* inner(200);
  yield 3;
}
export async function all() {
  const seen: number[] = [];
  try {
    for await (const value of outer()) seen.push(value);
  } catch (reason) {
    seen.push(-reason);
  }
  return seen;
}`,
      { all: [] },
    ],
    [
      "rejection propagates: a rejected inner next() REJECTS the outer's current next()-promise",
      `export async function* inner(): AsyncGenerator<number> {
  yield await Promise.reject(99);
}
export async function* outer(): AsyncGenerator<number> {
  yield* inner();
}
export async function all() {
  const seen: number[] = [];
  try {
    for await (const value of outer()) seen.push(value);
  } catch (reason) {
    seen.push(-reason);
  }
  return seen;
}`,
      { all: [] },
    ],
  ]);
});
