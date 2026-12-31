// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #2952 — for-in over a value of unknown shape finds own and inherited keys. */
import { it } from "vitest";
import { expectAnswerAsNode } from "./helpers/answers-as-node.js";

it.each([
  ["an empty object", "{}"],
  ["an own key", "{ own: 1 }"],
  ["an inherited key", "Object.create({ inherited: 1 })"],
])("for-in over %s", (_what, value) =>
  expectAnswerAsNode(
    `function hasProp(obj: any): boolean {
      for (var _ in obj) return true;
      return false;
    }
    export function test() { return hasProp(${value}); }`,
    "test",
  ),
);
