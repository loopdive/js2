// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BUILD = resolve(import.meta.dirname, "../examples/notebook-app/build.mts");
/** The page has the modules as texts in base64. */
const MODULE = /"(AGFzbQEAAAA[\w+/=]+)"/g;

// The window itself is Swift, which only a Mac compiles.
describe("#9937 the notebook as a Mac app", () => {
  const target = mkdtempSync(join(tmpdir(), "notebook-app-"));
  let modules: WebAssembly.Module[];

  beforeAll(() => {
    execFileSync(process.execPath, ["--import", "tsx", BUILD, target], { stdio: "pipe" });
    const page = readFileSync(join(target, "Spiral.app/Contents/Resources/notebook.html"), "utf8");
    modules = [...page.matchAll(MODULE)].map(([, text]) => new WebAssembly.Module(Buffer.from(text!, "base64")));
  }, 180_000);
  afterAll(() => rmSync(target, { recursive: true }));

  it("has one finished module for the graphics processor and one without it", () => {
    const usesGraphics = modules.map((module) =>
      WebAssembly.Module.imports(module).some(({ module: from }) => from.includes("webgpu")),
    );
    expect(usesGraphics.sort()).toEqual([false, true]);
  });

  it("names its program for the system", () => {
    const list = readFileSync(join(target, "Spiral.app/Contents/Info.plist"), "utf8");
    expect(list).toContain("<key>CFBundleExecutable</key><string>Spiral</string>");
  });
});
