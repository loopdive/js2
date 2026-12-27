// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#680) Generators: values, parameters, when the body runs, and methods.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#680: generators", () => {
  scriptRowsAgreeWithNode([
    [
      "yields and returns numbers",
      `
function* gen() {
    yield 1;
    yield 2;
    return 3;
}
function run() {
    const g = gen();
    const a = g.next();
    const b = g.next();
    const c = g.next();
    const d = g.next();
    return a.value * 1000 + b.value * 100 + c.value * 10 + (c.done ? 4 : 0) + (d.done ? 1 : 0);
}
return run();`,
    ],
    [
      "keeps its parameters",
      `
function* gen(start) {
    yield start;
    yield start + 1;
    return start + 2;
}
function run() {
    const g = gen(5);
    const a = g.next();
    const b = g.next();
    const c = g.next();
    return a.value * 100 + b.value * 10 + c.value + (c.done ? 1000 : 0);
}
return run();`,
    ],
    [
      "runs its body only on `next`",
      `
let hits = 0;
function tick() {
    hits = hits + 1;
    return hits;
}
function* gen() {
    yield tick();
    yield tick();
}
function run() {
    const g = gen();
    const before = hits;
    const a = g.next();
    const afterOne = hits;
    const b = g.next();
    return before * 10000 + afterOne * 1000 + hits * 100 + a.value * 10 + b.value;
}
return run();`,
    ],
    [
      "is a method of a class",
      `
class C {
    *method() { }
}
function run() {
    return new C().method().next().done;
}
return run();`,
    ],
  ]);
});
