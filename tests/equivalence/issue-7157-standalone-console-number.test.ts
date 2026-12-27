// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7157 — host-free `console.log` dropped number and boolean arguments: the
// legacy lowering (taken for multi-argument calls and for any module-init the
// IR does not claim, e.g. once the JSON helpers or an untyped function are in
// the module) appended nothing for a scalar, so `console.log(1)` printed an
// empty line and `console.log("a", 1)` printed "a ". WASI printed booleans as
// 1/0 and truncated fractions. Each program's output must equal V8's, with every
// argument converted by `String(x)` and joined by one space.
import { format } from "node:util";
import { describe, expect, it } from "vitest";
import { runWasiModule } from "../helpers/wasi-command.js";
import { compile } from "./standalone-helpers.js";

const PROGRAMS: Record<string, string> = {
  "number alone": `console.log(1);`,
  "string then number": `console.log("a", 1);`,
  "JSON helpers linked": `console.log(1);\nconsole.log("a", 1);\nconsole.log(JSON.stringify({}));`,
  "untyped function linked": `function f(x) { return x === 1 }\nconsole.log(f(1));\nconsole.log(1);`,
  "special numbers": `console.log(1.5, -0, NaN, Infinity);`,
  booleans: `console.log(true);\nconsole.log(1 === 1, false);`,
  "number in a template": "const n = 42;\nconsole.log(`n=${n}`, `${1.5}`);",
  "multi-argument joins": `console.log("a", 1, true, "b");\nconsole.log(-5, 0.1 + 0.2, 1e21, 123456789012);`,
  "untyped arithmetic": `function g(x) { return x + 1 }\nconsole.log(g(1), g(2.5));\nconsole.log(g(1));`,
  "int32 values": `let i = 3 | 0;\nconsole.log(i, i * 2);`,
  bigint: `console.log(1n, "x", -8n);`,
  "single arguments": `console.log(1.5);\nconsole.log(NaN);\nconsole.log(true);\nconsole.log(JSON.stringify({}));\nconsole.log(1);`,
};

function runV8(src: string): string[] {
  const out: string[] = [];
  new Function("console", src)({ log: (...a: unknown[]) => out.push(...format(...a).split("\n")) });
  return out;
}

type Lane = "standalone" | "standalone-off" | "wasi";

async function compileOn(src: string, lane: Lane) {
  const result = await compile(src, {
    fileName: "probe.js",
    deferTopLevelInit: true,
    ...(lane === "standalone" ? { target: "standalone" as const } : {}),
    ...(lane === "standalone-off" ? { target: "standalone" as const, hostBridge: "off" as const } : {}),
    ...(lane === "wasi" ? { target: "wasi" as const } : {}),
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  return result;
}

async function runWasm(src: string, lane: Lane): Promise<string[]> {
  const result = await compileOn(src, lane);
  if (lane === "wasi") return (await runWasiModule(result.binary)).out.split("\n").slice(0, -1);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  const exp = instance.exports as Record<string, (i?: number) => number>;
  exp.__module_init?.();
  const len = exp.__stdout_prepare!() | 0;
  let sink = "";
  for (let i = 0; i < len; i++) sink += String.fromCharCode(exp.__stdout_char!(i) & 0xffff);
  return sink.split("\n").slice(0, -1);
}

describe("#7157 console.log of numbers and booleans", () => {
  for (const [name, src] of Object.entries(PROGRAMS)) {
    it(`standalone: ${name}`, async () => {
      expect(await runWasm(src, "standalone")).toEqual(runV8(src));
    });
    // Without the host bridge the sink has no readout exports: the module must
    // still validate and run.
    it(`standalone hostBridge off: ${name}`, async () => {
      const result = await compileOn(src, "standalone-off");
      const { instance } = await WebAssembly.instantiate(result.binary, {});
      (instance.exports as Record<string, () => void>).__module_init?.();
    });
    it(`wasi: ${name}`, async () => {
      expect(await runWasm(src, "wasi")).toEqual(runV8(src));
    });
  }
});
