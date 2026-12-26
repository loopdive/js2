// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9649) `js2 --cache`: a program that did not change is not compiled again. */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type BuildRequest, buildProgram, type RunRequest, runProgram } from "../src/run/run-program.js";
import { openProgramCache } from "../src/run/program-cache.js";
import { withStoredBuilds } from "../src/run/stored-builds.js";

const directory = mkdtempSync(join(tmpdir(), "js2-cache-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let folders = 0;
/** A cache of its own, with the number of compiles it asked for. */
function cached(beforeCompile = (): void => {}) {
  const folder = join(directory, `cache-${folders++}`);
  const asked: string[] = [];
  const compile = (request: RunRequest) => {
    asked.push(request.file);
    beforeCompile();
    return buildProgram(request);
  };
  const run = async (file: string, options: Partial<BuildRequest> = {}) => {
    let out = "";
    let err = "";
    const request: RunRequest = { file, module: false, libraries: [], prefer: "quick-build", ...options };
    const output = { out: (text: string) => (out += text), err: (text: string) => (err += text) };
    const code = await runProgram(request, output, { build: withStoredBuilds(compile, openProgramCache(folder)) });
    return { out, err, code };
  };
  return { folder, run, compiles: () => asked.length };
}
function write(name: string, text: string): string {
  const file = join(directory, name);
  writeFileSync(file, text);
  return file;
}

describe("#9649 stored programs", { timeout: 120_000 }, () => {
  it("compiles a program again when a file or an option changes, and only then", async () => {
    const { run, compiles } = cached();
    write("part.js", "export const part = 1;");
    const file = write("main.js", `import { part } from "./part.js"; console.log(part);`);
    const module = { module: true };
    expect(await run(file, module)).toEqual({ out: "1\n", err: "", code: 0 });
    expect(await run(file, module)).toEqual({ out: "1\n", err: "", code: 0 });
    expect(compiles()).toBe(1);
    write("part.js", "export const part = 2;");
    expect((await run(file, module)).out).toBe("2\n");
    expect(compiles()).toBe(2);
    expect((await run(file, { ...module, prefer: undefined })).out).toBe("2\n");
    expect(compiles()).toBe(3);
  });

  it("reports an exception of a stored program as at the first run, and keeps no program with a syntax error", async () => {
    const { run, compiles } = cached();
    const throws = write("throws.js", `throw new TypeError("x");`);
    expect(await run(throws)).toEqual(await run(throws));
    expect(compiles()).toBe(1);
    const wrong = write("wrong.js", "let a; let a;");
    expect(await run(wrong)).toEqual(await run(wrong));
    expect(compiles()).toBe(3);
  });

  it("does not keep a program whose file changed while it was compiled", async () => {
    const file = write("changing.js", "console.log(1);");
    const { run, folder } = cached(() => void write("changing.js", "console.log(2);"));
    expect((await run(file)).out).toBe("2\n");
    expect(readdirSync(folder)).toEqual([]);
  });

  it("compiles again over a damaged file, and removes what nobody ran for a month", async () => {
    const { run, compiles, folder } = cached();
    const file = write("damaged.js", "console.log(1);");
    await run(file);
    const [name] = readdirSync(folder);
    writeFileSync(join(folder, name!), "damaged");
    writeFileSync(join(folder, "old"), "");
    utimesSync(join(folder, "old"), 0, 0);
    expect((await run(file)).out).toBe("1\n");
    expect(compiles()).toBe(2);
    expect(readdirSync(folder)).toEqual([name]);
  });

  it("runs nothing from a folder that others can write to", async () => {
    const { run, folder } = cached();
    mkdirSync(folder);
    chmodSync(folder, 0o777);
    await expect(run(write("open.js", "console.log(1);"))).rejects.toThrow("not private");
  });
});
