// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildCommand } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
import * as commands from "../src/native/command-sources.js";
import * as units from "../src/native/program-units.js";
import { assemble } from "./native-helpers.js";

it("optimizes across command parts only for a saved profile and a matching Apple toolchain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2 thin link-"));
  onTestFinished(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const binary = await assemble('(module (memory (export "memory") 1) (func (export "_start")))');
  const file = join(dir, "calls.profdata");
  writeFileSync(file, "test profile");
  const tool = { compiler: "clang", version: "Apple clang version 21.0.0" };
  const select = vi.spyOn(clang, "selectClang").mockReturnValue(tool);
  const target = vi.spyOn(clang, "madeFor").mockReturnValue("arm64-apple-darwin");
  const { programFiles } = units;
  const parts = vi.spyOn(units, "programFiles");
  const run = vi.spyOn(clang, "run").mockImplementation((_, args, diagnostics) => {
    writeFileSync(args[args.indexOf("-o") + 1]!, "executable");
    return diagnostics ? "profile warning" : undefined;
  });
  async function flags(kind: "use" | "generate" = "use", bytes = binary) {
    const result = await buildCommand(bytes, join(dir, "out"), {
      profile: kind === "use" ? { kind, file } : { kind },
    });
    expect(result.warnings).toBe(kind === "use" ? "profile warning" : undefined);
    return run.mock.calls.at(-1)![1];
  }

  const two = await assemble('(module (memory (export "memory") 1) (func $a) (func (export "_start") call $a))');
  // Force the large command layout with one function per unit.
  parts.mockImplementationOnce((module, layout, limit, weights) => programFiles(module, layout, limit, weights, 1));
  expect(await flags("use", two)).not.toContain("-flto=thin");
  parts.mockImplementation((module, _layout, limit, weights) => programFiles(module, "incremental", limit, weights, 1));
  expect(await flags()).not.toContain("-flto=thin");
  expect(await flags("use", two)).toContain("-flto=thin");
  expect(await flags("generate", two)).not.toContain("-flto=thin");

  const single = { "program.ll": "", "data.ll": "", "entry.ll": "" };
  parts.mockRestore();
  vi.spyOn(units, "programFiles").mockImplementation((module) => programFiles(module, "incremental"));
  vi.spyOn(commands, "commandSources")
    .mockReturnValueOnce(single)
    .mockReturnValue({ ...single, "code-1.ll": "" });
  expect(await flags()).not.toContain("-flto=thin");
  expect(await flags("generate")).not.toContain("-flto=thin");
  select.mockReturnValueOnce({ ...tool, compiler: "clang -fuse-ld=lld" });
  expect(await flags()).not.toContain("-flto=thin");
  select.mockReturnValueOnce({ ...tool, version: "clang version 21.0.0" });
  expect(await flags()).not.toContain("-flto=thin");
  target.mockReturnValueOnce("aarch64-unknown-linux-gnu");
  expect(await flags()).not.toContain("-flto=thin");
  expect(await flags()).toEqual(expect.arrayContaining(["-flto=thin", "-fprofile-use=" + file, "-ffp-contract=off"]));
});
