// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10250) What a command writes about an error that only its constructor names, as test262's `Test262Error`.
import { describe, expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

describe.each([
  ["WasmGC", { target: "wasi" }],
  ["linear memory", { target: "linear", environment: "wasi" }],
] as const)("#10250 an uncaught error on %s", (_memory, compile) => {
  it.each([
    ["an error that has no name", `function Own(m) { this.message = m; } throw new Own("m");`, "Own: m\n"],
    ["one without a message, too", `function Own() { this.message = ""; } throw new Own();`, "Own\n"],
    ["an error whose name is empty", `const e = new Error("m"); e.name = ""; throw e;`, "m\n"],
    ["the name that a class inherits", `class Own extends Error {} throw new Own("m");`, "Error: m\n"],
    ["a value that has neither", `throw 5;`, "Uncaught exception\n"],
    [
      "an error whose constructor cannot be read",
      `throw { get constructor() { throw new Error("inner"); }, message: "m" };`,
      "Uncaught exception\n",
    ],
  ])("%s", async (_what, source, err) => {
    expect(await runWasiCommand(source, { compile })).toEqual({ out: "", err, status: 1 });
  });
});
