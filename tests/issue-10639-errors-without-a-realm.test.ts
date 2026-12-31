// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10639) What a command writes about an uncaught error, in a program that holds no more of the runtime than it uses.
import { describe, expect, it } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

describe.each([
  ["WasmGC", { target: "wasi" }],
  ["linear memory", { target: "linear", environment: "wasi" }],
] as const)("#10639 an uncaught error of a small program on %s", (_memory, compile) => {
  it.each([
    ["a thrown text", `throw "plain";`, "plain\n"],
    ["an array's RangeError", `new Array(-1);`, "RangeError: Invalid array length\n"],
    ["a buffer's RangeError", `new ArrayBuffer(-1);`, "RangeError: Invalid index\n"],
    ["a URIError", `decodeURIComponent("%");`, "URIError: URI malformed\n"],
    ["a value that is neither text nor object", `throw 5;`, "Uncaught exception\n"],
  ])("%s", async (_what, source, err) => {
    expect(await runWasiCommand(`console.log("a"); ${source}`, { compile })).toEqual({ out: "a\n", err, status: 1 });
  });
});
