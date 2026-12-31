// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

// Both APIs in Node's parallel/test-process-exit-code-validation.js. Start the
// children here so the compiled program needs no child_process permissions.
const program = `
  process.exitCode = 37;
  const mode = process.argv[2];
  console.log("arity", process.exit.length);
  if (mode === "omit") process.exit();
  if (mode === "reset") process.exit(undefined);
  if (mode === "negative") process.exit("-2");
  if (mode === "null") process.exit(null);
  if (mode === "wide") process.exit(4294967299);
  (function () {
    "use strict";
    try { delete process.exitCode; } catch (error) { console.log(error.message); }
  })();
  console.log("after delete", process.exitCode);
  for (const code of ["", "1 one", "two", {}, [], true, false, 2n, 2.1, Infinity, NaN,
                      "2.1", "can't", "a long string that has more than 28 characters",
                      -9007199254740992, 9007199254740992, Symbol("value"), function foo(){},
                      { valueOf(){ throw Error("coerced"); } }, {constructor: null}, Object.create(null)]) {
    try {
      if (mode === "exit") process.exit(code);
      else process.exitCode = code;
      console.log("accepted invalid code");
    } catch (error) {
      console.log(error.name, error.code, error.message, process.exitCode);
    }
  }
  for (const code of [1, "2", undefined, null, 0, "0", " ", "0x13", -3, 4294967295, 9007199254740991]) {
    process.exitCode = code;
    console.log(typeof process.exitCode, process.exitCode);
  }
  process.exitCode = "259";
`;

it.each(["wasi", "linear"] as const)(
  "matches Node's exit values and errors on %s",
  async (target) => {
    const { binary } = await commands(program, { target, ir: true, skipSemanticDiagnostics: true });
    for (const mode of ["set", "exit", "omit", "reset", "negative", "null", "wide"]) {
      const args = ["program.cjs", mode];
      const { stdout, stderr, status } = spawnSync(
        process.execPath,
        ["--input-type=commonjs", "-e", program, ...args],
        { encoding: "utf8" },
      );
      expect(stderr).toBe("");
      if (mode === "set" || mode === "exit") {
        expect(stdout).toContain("Cannot delete property 'exitCode' of #<process>");
        expect(stdout).toContain("after delete 37");
        expect(stdout.match(/ERR_/g)).toHaveLength(21);
        expect(status).toBe(3);
      }
      expect(await runWasiModule(binary, { args }), mode).toEqual({ out: stdout, err: "", status });
    }
  },
  120_000,
);
