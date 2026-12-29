// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const program = `
  const mode = process.argv[2];
  const set = process.setUncaughtExceptionCaptureCallback;
  const has = process.hasUncaughtExceptionCaptureCallback;
  function capture(error) {
    console.log("capture", error.message, has(), arguments.length, this.captureFn === capture);
    if (mode === "fatal") throw new Error("capture failed");
    set(null);
    console.log("released", has());
  }
  console.log("initial", has());
  set(null);
  if (mode !== "install" && mode !== "repeat") set(capture);
  if (mode === "validate") {
    for (const value of [42, undefined, {}, capture]) {
      try { set(value); } catch (e) { console.log(e.name, e.code, e.message, has()); }
    }
    set(null);
    set(null);
    set(capture);
  }
  if (mode !== "alone") {
    process.on("uncaughtExceptionMonitor", (e, origin) => {
      console.log("monitor", e.message, origin);
      if (mode === "release") set(null);
      if (mode === "install") set(capture);
    });
    process.once("uncaughtException", (e, origin) => {
      console.log("listener", e.message, origin);
      if (mode === "repeat") process.nextTick(() => {
        set(capture);
        throw e;
      });
    });
  }
  if (mode === "rejection") Promise.reject(new Error("rejected"));
  else setImmediate(() => { throw new Error("thrown"); });
`;

it.each(["wasi", "linear"] as const)(
  "matches Node's exception capture on %s",
  async (target) => {
    const { binary } = await commands(program, { target, ir: true, skipSemanticDiagnostics: true });
    for (const mode of ["validate", "alone", "release", "install", "repeat", "rejection", "fatal"]) {
      const args = ["program.cjs", mode];
      const { stdout, status, stderr } = spawnSync(
        process.execPath,
        ["--input-type=commonjs", "-e", program, ...args],
        { encoding: "utf8" },
      );
      expect(status, mode).toBe(mode === "fatal" ? 7 : 0);
      expect(stdout).toContain(mode === "release" ? "listener thrown" : "capture ");
      if (mode === "validate") expect(stdout).toContain("ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET");
      if (mode === "rejection") expect(stdout).toContain("monitor rejected unhandledRejection");
      if (mode === "repeat") expect(stdout.match(/monitor thrown/g)).toHaveLength(2);
      const result = await runWasiModule(binary, { args });
      expect(result.out, mode).toBe(stdout);
      expect(result.status, mode).toBe(status);
      if (mode === "fatal") {
        expect(stderr).toContain("capture failed");
        expect(result.err).toContain("capture failed");
      } else expect([stderr, result.err], mode).toEqual(["", ""]);
    }
  },
  300_000,
);
