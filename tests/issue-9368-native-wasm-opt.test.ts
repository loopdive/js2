// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9368: js2 brings Binaryen's native wasm-opt along and prefers it to the JavaScript build, not to the user's own.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { prepareWasmOptPath, resolveWasmOptPath, wasmOptSupportsCompactImports } from "../src/wasm-opt-path.js";

const require_ = createRequire(import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8"));
const platform = `@wasm-opt/${process.platform}-${process.arch}`;
const nativePackage = join("node_modules", ...platform.split("/"));
const hasNative = existsSync(new URL(`../${nativePackage}/package.json`, import.meta.url));

const systemPath = process.env.PATH;
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "js2-wasm-opt-path-"));
});
afterEach(() => {
  process.env.PATH = systemPath;
  rmSync(directory, { recursive: true, force: true });
});

/** PATH with the system's programs and a script named wasm-opt that runs binaryen's JavaScript build. */
function pathWith(wasmOptDirectory: string): string {
  const script = `#!/bin/sh\nexec "${process.execPath}" "${require_.resolve("binaryen/package.json").replace("package.json", "bin/wasm-opt")}" "$@"\n`;
  mkdirSync(wasmOptDirectory, { recursive: true });
  const file = join(wasmOptDirectory, "wasm-opt");
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  process.env.PATH = `${wasmOptDirectory}:/usr/bin:/bin`;
  return file;
}

describe.skipIf(process.platform === "win32")("#9368 which wasm-opt runs", () => {
  it("shares the CLI package probe with the optimizer, including the feature check", async () => {
    symlinkSync(process.execPath, join(directory, "node"));
    process.env.PATH = directory;
    const commands = require_("node:child_process") as typeof import("node:child_process");
    const sync = vi.spyOn(commands, "execFileSync");
    const asyncProbe = vi.spyOn(commands, "execFile");
    try {
      await prepareWasmOptPath();
      const path = resolveWasmOptPath()!;
      expect(path).toContain(join("node_modules", hasNative ? platform : "binaryen"));
      wasmOptSupportsCompactImports(commands.execFileSync, path);
      await prepareWasmOptPath();
      expect(asyncProbe).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();
    } finally {
      sync.mockRestore();
      asyncProbe.mockRestore();
    }
  });

  it("ignores an outstanding package probe when PATH changes", async () => {
    symlinkSync(process.execPath, join(directory, "node"));
    process.env.PATH = directory;
    const pending = prepareWasmOptPath();
    const own = pathWith(join(directory, "bin"));
    await pending;
    expect(resolveWasmOptPath()).toBe(own);
  });

  it("the user's own on PATH comes first", () => {
    const own = pathWith(join(directory, "bin"));
    expect(resolveWasmOptPath()).toBe(own);
  });

  it("the user's own also behind node_modules/.bin, and without a `which` command", () => {
    const own = pathWith(join(directory, "bin"));
    pathWith(join(directory, "node_modules", ".bin"));
    process.env.PATH = `${join(directory, "node_modules", ".bin")}:${join(directory, "bin")}`;
    expect(resolveWasmOptPath()).toBe(own);
  });

  it("one that an npm package put on PATH comes after the native build", () => {
    const shim = pathWith(join(directory, "node_modules", ".bin"));
    const path = resolveWasmOptPath();
    if (hasNative) expect(path).toContain(platform);
    else expect(path).toBe(shim);
  });

  it("a link into a global node_modules directory counts as one, too", () => {
    const target = pathWith(join(directory, "lib", "node_modules", "binaryen", "bin"));
    const bin = join(directory, "bin");
    mkdirSync(bin);
    symlinkSync(target, join(bin, "wasm-opt"));
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    const path = resolveWasmOptPath();
    if (hasNative) expect(path).toContain(platform);
    else expect(path).toBe(join(bin, "wasm-opt"));
  });

  it("the one beside js2 when nothing is on PATH and beside the program (#9826)", () => {
    symlinkSync(process.execPath, join(directory, "node")); // binaryen's program is a script for it
    process.env.PATH = directory;
    const elsewhere = vi.spyOn(process, "cwd").mockReturnValue(directory);
    try {
      expect(resolveWasmOptPath()).toContain(join("node_modules", hasNative ? platform : "binaryen"));
    } finally {
      elsewhere.mockRestore();
    }
  });
});

describe("#9368 the native build", () => {
  it("is pinned to one version on every platform", () => {
    const versions = Object.entries(manifest.optionalDependencies).filter(([name]) => name.startsWith("@wasm-opt/"));
    expect(versions.map(([, version]) => version)).toEqual(
      versions.map(() => expect.stringMatching(/^\d+\.\d+\.\d+$/)),
    );
    expect(new Set(versions.map(([, version]) => version)).size).toBe(1);
  });

  it.skipIf(!hasNative || process.platform === "win32")(
    "is the Binaryen version of the JavaScript build and writes the same bytes",
    async () => {
      const native = require_(`${platform}/package.json`) as { wasmOpt: { binaryenVersion: string } };
      const javascript = require_("binaryen/package.json") as { version: string };
      expect(native.wasmOpt.binaryenVersion).toBe(javascript.version.split(".")[0]);

      const source = `export function run(n) {
        const words = [];
        for (let i = 0; i < n; i++) words.push("w" + i);
        try { return words.map((word) => word.length).reduce((a, b) => a + b, 0); } catch { return -1; }
      }`;
      const { binary, success } = await compile(source, { fileName: "words.js", allowJs: true });
      expect(success).toBe(true);
      for (const options of [{ level: 3 }, { level: 4 }, { prefer: "compact" }] as const) {
        process.env.PATH = systemPath;
        const fast = await optimizeBinaryAsync(binary, options);
        pathWith(join(directory, "bin"));
        const slow = await optimizeBinaryAsync(binary, options);
        expect(fast.optimized && slow.optimized).toBe(true);
        expect(Buffer.compare(fast.binary, slow.binary)).toBe(0);
      }
    },
    180_000,
  );
});
