// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9275 — the library behind `console.log` calls `parseInt`, which costs a program that writes computed keys nothing.

import { beforeAll, expect, it } from "vitest";
import { drainAndCaptureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { compile } from "../src/index.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

// The self-checks would keep the test worker silent for longer than vitest waits.
beforeAll(() => setPreparedValidation(false));

it("#9275 reads a global function the console library calls, and the library keeps it where the program replaces it", async () => {
  const source = `const table = {}; function set(target, key, value) { target[key] = value; }
    set(table, "f", parseInt); console.log(typeof table.f, { a: 1 });
    set(globalThis, "parseInt", () => 7); set(table, "f", parseInt); console.log("%i", "12.5", table.f("1"));`;
  const { success, binary, errors } = await compile(source, { ir: true, fileName: "test.js", allowJs: true });
  expect(success, errors[0]?.message).toBe(true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  const lines: string[] = [];
  drainAndCaptureNativeStdout(exports, [], (line: string) => lines.push(line));
  expect(lines).toEqual(["function { a: 1 }", "12 7"]);
}, 120_000);
