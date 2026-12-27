// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164 — the generated sweeps over the ways an array can escape or be written
// (the issue's story is in issue-7164-externref-vec-length-growth.test.ts).
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";
import {
  callbackRows,
  callbackSource,
  sampled,
  TARGET_FORMS,
  targetSource,
} from "./issue-7164-length-update-sweep-cases.js";

// An array behind every receiver shape (`(g)`, `g!`, `as`, `satisfies`,
// `.reverse()` / `.fill()` / `.copyWithin()`, `?:`, `||`, `??`, `&&`, comma,
// `h = g`, `g['m']`) and every wrapper on the method reference (`(g.m)(cb)`,
// `(0, g.m)(cb)`, …), handed to every callback method whose callback updates
// `length` through its array parameter. Every 41st row covers every shape,
// method and form.
describe("#7164 callback-array escape sweep", () => {
  programsAgreeWithNode(
    sampled(callbackRows(), 41).map((row) => [row.key, callbackSource(row.wrapper, row.method, row.form)]),
  );
});

// An element or `length` as a for-of / for-in target, in a destructuring
// pattern, behind a wrapper or a receiver-returning call.
describe("#7164 assignment-target sweep", () => {
  programsAgreeWithNode(Object.keys(TARGET_FORMS).map((form) => [form, targetSource(form)]));
});
