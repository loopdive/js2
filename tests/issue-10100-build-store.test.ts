// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10100) A finished build is kept and answers the next build of the same program. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "../src/ir-option/project-build.js";
import { openBuildStore } from "../src/cli-build-store.js";
import { shippedLibraryFile } from "../src/cli-library-store.js";
import { compile, type CompileOptions, compileProject, type CompileResult } from "../src/index.js";
import { type BuildStore, useBuildStore } from "../src/ir-option/build-store.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checksItself = preparedValidationEnabled();
let directory: string;

beforeEach(() => {
  setPreparedValidation(false);
  directory = mkdtempSync(join(tmpdir(), "js2-builds-"));
  writeFileSync(join(directory, "cli.js"), "");
});

afterEach(() => {
  useBuildStore(undefined);
  setPreparedValidation(checksItself);
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true });
});

/** A store as the next process opens it, which counts the builds that it has answered. */
function nextProcess(usesLibraries = false) {
  const store = openBuildStore(join(directory, "cache"), { usesLibraries, commandLine: join(directory, "cli.js") });
  const counted = { answers: 0 };
  const read: BuildStore["read"] = (request) => {
    const build = store.read(request);
    if (build) counted.answers++;
    return build;
  };
  useBuildStore({ ...store, read });
  return counted;
}

const TEXT = "export function twice(x: number): number { return x * 2; }";
const build = (text = TEXT, options: CompileOptions = {}) => compile(text, { optimize: false, ...options });

const keptFiles = (): string[] =>
  readdirSync(join(directory, "cache"), { recursive: true, encoding: "utf8", withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => join(parentPath, name));

/** Everything a caller reads, without the getter for the host's functions. */
const contentOf = ({ importObject: _, ...content }: CompileResult) => content;

describe("the build store", { timeout: 60_000 }, () => {
  it("answers the same program with the whole result", async () => {
    const fresh = await build();
    nextProcess();
    await build();
    const counted = nextProcess();
    const kept = await build();
    expect(counted.answers).toBe(1);
    expect(contentOf(kept)).toEqual(contentOf(fresh));
    const { instance } = await WebAssembly.instantiate(kept.binary as BufferSource, kept.importObject);
    expect((instance.exports.twice as (x: number) => number)(21)).toBe(42);
  });

  it("sets up the compiler only when a resolved project needs compiling", async () => {
    const entry = join(directory, "main.ts");
    const prepare = vi.fn(async () => {});
    const run = async () => {
      nextProcess();
      const result = await buildProject(entry, { optimize: false }, prepare);
      expect(result.success).toBe(true);
      return result.binary;
    };
    writeFileSync(entry, TEXT);
    const fresh = await run();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(await run()).toEqual(fresh);
    expect(prepare).toHaveBeenCalledTimes(1);
    writeFileSync(entry, TEXT.replace("2", "3"));
    expect(await run()).not.toEqual(fresh);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("asks again after a change of the text, an option, a switch, wasm-opt or the shipped libraries", async () => {
    nextProcess();
    await build();
    const isKept = async (usesLibraries?: boolean, ...request: Parameters<typeof build>) => {
      const counted = nextProcess(usesLibraries);
      await build(...request);
      return counted.answers === 1;
    };
    expect(await isKept()).toBe(true);
    expect(await isKept(false, TEXT.replace("2", "3"))).toBe(false);
    expect(await isKept(false, TEXT, { sourceMap: true })).toBe(false);
    vi.stubEnv("JS2WASM_IR_GVN", "0");
    expect(await isKept()).toBe(false);
    vi.unstubAllEnvs();
    mkdirSync(join(directory, "bin"));
    writeFileSync(join(directory, "bin", "wasm-opt"), "#!/bin/sh\n", { mode: 0o755 });
    vi.stubEnv("PATH", join(directory, "bin"));
    expect(await isKept()).toBe(false);
    vi.unstubAllEnvs();
    expect(await isKept(true)).toBe(false);
    expect(await isKept(true)).toBe(true);
    mkdirSync(join(directory, "libraries"));
    writeFileSync(join(directory, shippedLibraryFile("a")), "");
    expect(await isKept(true)).toBe(false);
  });

  it("asks again after a change of an imported file, and where an import finds another file", async () => {
    const entry = join(directory, "main.ts");
    writeFileSync(entry, `import { two } from "./two";\nexport function four(): number { return two + 2; }`);
    writeFileSync(join(directory, "two.js"), "export const two = 2;");
    const answers = async () => {
      const counted = nextProcess();
      const { binary, importObject, success } = await compileProject(entry, { optimize: false, allowJs: true });
      expect(success).toBe(true);
      const { instance } = await WebAssembly.instantiate(binary as BufferSource, importObject);
      return [counted.answers, (instance.exports.four as () => number)()];
    };
    expect(await answers()).toEqual([0, 4]);
    expect(await answers()).toEqual([1, 4]);
    writeFileSync(join(directory, "two.js"), "export const two = 3;");
    expect(await answers()).toEqual([0, 5]);
    writeFileSync(join(directory, "two.ts"), "export const two = 7;");
    expect(await answers()).toEqual([0, 9]);
  });

  it("keeps no failed build, and none that the optimizer gave up", async () => {
    nextProcess();
    expect((await build("export const = 1;")).success).toBe(false);
    mkdirSync(join(directory, "bin"));
    writeFileSync(join(directory, "bin", "wasm-opt"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${join(directory, "bin")}:${process.env.PATH}`);
    const given = await build(TEXT, { optimize: 1 });
    expect(given.success).toBe(true);
    expect(given.errors.map(({ code }) => code)).toContain("optimizer-warning");
    expect(() => keptFiles()).toThrow("ENOENT");
  });

  it("compiles again where the file is damaged", async () => {
    nextProcess();
    await build();
    for (const file of keptFiles()) writeFileSync(file, "x");
    const counted = nextProcess();
    expect((await build()).success).toBe(true);
    expect(counted.answers).toBe(0);
    await build();
    expect(counted.answers).toBe(1);
  });

  it("compares a kept build with a new one where the compiler checks itself", async () => {
    nextProcess();
    const { binary } = await build();
    setPreparedValidation(true);
    nextProcess();
    expect((await build()).binary).toEqual(binary);
    const other = await build(TEXT.replace("2", "3"));
    useBuildStore({ read: () => other, write: () => {} });
    await expect(build()).rejects.toThrow("has other bytes");
  });
});
