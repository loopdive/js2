// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4707 — module Proxy iterator carrier", () => {
  itAnswersAsNode([
    [
      "a Proxy of an array that escapes",
      `var target = []; var proxy = new Proxy(target, {});
       var tag = Object.prototype.toString.call(proxy);
       export function test() { proxy.push(4); return [tag, Array.isArray(proxy), target.length].join(); }`,
      { test: [] },
    ],
    [
      "a Proxy returned as an iterator",
      `var iterator = { next: function () { return { value: 1, done: true }; } };
       var proxy = new Proxy(iterator, {});
       function getIterator() { return proxy; }
       export function test() { const { value, done } = getIterator().next(); return [value, done].join(); }`,
      { test: [] },
    ],
  ]);
});
