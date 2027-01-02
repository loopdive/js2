// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11087: a top-level `let x;` whose later stores are all of one type. */
import { describe, it } from "vitest";
import { agrees } from "./helpers/sealed-programs.js";

describe("#11087 a top-level `let` without a value", { timeout: 120_000 }, () => {
  it.each([
    ["is stored and never read", "let a; a = 1;"],
    ["gets a number", "let a; a = 1; out += a;"],
    ["gets a boolean", "let a; a = false; out += a;"],
    ["gets its value in a block", "let a; { a = 1; } out += a;"],
    ["gets its value with another", "let a, b; b = a = 1; out += a + b;"],
    ["is read before its first store", "let a; function f() { return a; } out += f(); a = 1; out += f();"],
    ["is read before its declaration", "try { f(); } catch (e) { out += e.name; } let a; function f() { a = 1; }"],
    ["is in the head of a `for`", "for (let a; !a; a = 1) out += a;"],
    ["is in the head of a `for-of`", "for (let a of [1, 2]) out += a;"],
  ])("%s", async (_, code) => {
    await agrees(`var out = ""; ${code} function test() { return out; }`);
  });
});
