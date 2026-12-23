// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

it("raises restricted global lexical conflicts during standalone Script instantiation", async () => {
  for (const source of [
    "let undefined;",
    "const NaN = 3;",
    "let Infinity;",
    "throw new TypeError(); let NaN;",
    "let {a:NaN} = {a:1};",
  ]) {
    expect(() => runInNewContext(source)).toThrow(/already been declared/);
    expect(await runPrepared(source, runnerOptions()), source).toBe("threw");
  }
}, 120000);

it("does not apply the global restriction to local bindings", async () => {
  for (const source of [
    "{ let NaN = 1; if (NaN !== 1) throw 1; }",
    "function f(){let Infinity = 2; return Infinity;} if(f()!==2)throw 1;",
  ]) {
    expect(() => runInNewContext(source)).not.toThrow();
    expect(await runPrepared(source, runnerOptions()), source).toBe("returned");
  }
}, 120000);

it("retains the selection refusal without a startup unit", async () => {
  const result = await compile("class undefined {}", runnerOptions());
  expect(result.errors.map((error) => error.code)).toContain("restricted-global-lexical");
});
