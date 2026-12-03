// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7739 — an own-key miss on a realm object the catalog models only as an identity (`identityOnly`: the constructors,
// %RegExp.prototype%, %Date.prototype%, the global object) is unknown, so the kernel aborts. The abort now fires in a
// function named for that object (`…:unmodelled-own-key:<catalog id>`), so a trap's innermost frame names it.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it.each([
  ["an unmodelled RegExp.prototype key", "var f = /a/.compile;", "%RegExp.prototype%"],
  [
    "a call through an identity-only constructor value",
    "function id(x) { return x; } id(Number).call(undefined, 7);",
    "%Number%",
  ],
  ["the same for Array", "function id(x) { return x; } id(Array).call(undefined, 3);", "%Array%"],
  ["ToString of a constructor", "var s = String(Number);", "%Number%"],
  ["ToString of Array", "var s = String(Array);", "%Array%"],
])(
  "%s ends at the named abort of its row",
  async (_, source, row) => expect(await abortsAtRunTime(source)).toMatch(new RegExp(`:unmodelled-own-key:${row}$`)),
  SLOW,
);
