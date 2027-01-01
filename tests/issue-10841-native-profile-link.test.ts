// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildCommand } from "../src/native/build-executable.js";
import * as clang from "../src/native/clang.js";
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
  const parts = vi.spyOn(units, "programFiles");
  const run = vi.spyOn(clang, "run").mockImplementation((_, args, diagnostics) => {
    writeFileSync(args[args.indexOf("-o") + 1]!, "executable");
    return diagnostics ? "profile warning" : undefined;
  });
  async function flags(kind: "use" | "generate" = "use") {
    const result = await buildCommand(binary, join(dir, "out"), {
      profile: kind === "use" ? { kind, file } : { kind },
    });
    expect(result.warnings).toBe(kind === "use" ? "profile warning" : undefined);
    return run.mock.calls.at(-1)![1];
  }

  const single = { "program.ll": "", "data.ll": "", "entry.ll": "" };
  parts
    .mockReturnValueOnce(single)
    .mockReturnValueOnce({ "program.ll": "", "program-1.ll": "" })
    .mockReturnValue({ ...single, "code-1.ll": "" });
  expect(await flags()).not.toContain("-flto=thin");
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
