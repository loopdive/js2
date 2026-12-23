// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8759 — the file of a realm library: another compiler or text is a miss, a changed byte is refused by name, and of
// several builders one builds.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildRealmLibraryOnce, readRealmLibrary, realmLibraryPath } from "../scripts/test262-realm-library.mjs";

const parent = mkdtempSync(join(tmpdir(), "js2wasm-8759-"));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
const directory = () => mkdtempSync(join(parent, "root-"));
const pathIn = (root: string, text = "library", bundle = "a") =>
  realmLibraryPath("temporal", text, { root, env: { TEST262_BUNDLE_HASH: bundle } });

describe("the path of a realm library", () => {
  it("is stable, and another for another compiler or another text", () => {
    expect(pathIn("/r")).toBe(pathIn("/r"));
    expect(new Set([pathIn("/r"), pathIn("/r", "library", "b"), pathIn("/r", "other")]).size).toBe(3);
  });
});

describe("the content of a realm library", () => {
  it("is read back, and refused by name when it is missing or altered", async () => {
    const path = pathIn(directory());
    expect(() => readRealmLibrary(path)).toThrow("realm library missing");
    await buildRealmLibraryOnce(path, () => Buffer.from("content"));
    expect(readRealmLibrary(path).toString()).toBe("content");
    const file = readFileSync(path);
    file[file.length - 1]! ^= 1;
    writeFileSync(path, file);
    expect(() => readRealmLibrary(path)).toThrow("realm library altered");
  });
});

describe("building a realm library once", () => {
  it("lets one of two processes build, and the other wait for it", async () => {
    const root = directory();
    const path = pathIn(root);
    const module = pathToFileURL(join(import.meta.dirname, "..", "scripts", "test262-realm-library.mjs")).href;
    const program = `import { buildRealmLibraryOnce } from ${JSON.stringify(module)};
const built = await buildRealmLibraryOnce(${JSON.stringify(path)}, () => new Promise((resolve) => setTimeout(resolve, 500, Buffer.from("x"))));
console.log(built);`;
    const run = () =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", program]);
        let output = "";
        child.stdout.on("data", (data) => (output += data));
        child.on("close", (code) => (code === 0 ? resolve(output.trim()) : reject(new Error(`exit ${code}`))));
      });
    expect((await Promise.all([run(), run()])).sort()).toEqual(["false", "true"]);
    expect(readdirSync(dirname(path))).toHaveLength(1);
  });

  it("takes over the lock of a builder that died", async () => {
    const path = pathIn(directory());
    const died = spawnSync(process.execPath, ["-e", ""]).pid;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.lock`, String(died));
    expect(await buildRealmLibraryOnce(path, () => Buffer.from("x"))).toBe(true);
  });

  it("gives the lock back when a build fails", async () => {
    const path = pathIn(directory());
    await expect(buildRealmLibraryOnce(path, () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(existsSync(`${path}.lock`)).toBe(false);
    expect(await buildRealmLibraryOnce(path, () => Buffer.from("x"))).toBe(true);
    expect(await buildRealmLibraryOnce(path, () => Promise.reject(new Error("built twice")))).toBe(false);
  });
});
