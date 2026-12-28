// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { componentWit } from "@bytecodealliance/jco";
import { expect, it } from "vitest";
import { wasiFormat } from "../src/shared/contracts/wasi-version.js";
import { runWasiModule } from "./helpers/wasi-command.js";

it("packages the pixel command for the browser and each WASI download", async () => {
  const dir = await mkdtemp(join(tmpdir(), "js2-pixel-"));
  try {
    await promisify(execFile)(process.execPath, ["--import", "tsx", "website/demos/component-model/build.mjs", dir]);
    const read = (file: string) => readFile(join(dir, file));
    const core = await read("pixel-p1.wasm");
    const wit = await componentWit(await read("pixel.wasm"));
    expect(wit).toBe((await read("pixel.wit")).toString());
    expect(wit).toContain("export wasi:cli/run@0.2.");
    expect(await componentWit(await read("pixel-p3.wasm"))).toContain("wasi:cli/run@" + wasiFormat("latest"));
    expect(await read("pixel.core.wasm")).toEqual(core);

    // process.argv[1] is the filename. A different download name must not change the picture.
    const picture = async (file: string, name: string) => {
      const { out, err, status } = await runWasiModule(core, { args: [file, name] });
      expect({ err, status }).toEqual({ err: "", status: 0 });
      const lines = out.trimEnd().split("\n");
      expect(lines).toHaveLength(11);
      for (const line of lines) {
        expect(line).toMatch(/^[.+#@]{11}$/);
        expect(line).toBe([...line].reverse().join(""));
      }
      return out;
    };
    const nova = await picture("pixel.wasm", "Nova");
    expect(await picture("other.wasm", "Nova")).toBe(nova);
    expect(await picture("pixel.wasm", "Welt 🌌")).not.toBe(nova);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
