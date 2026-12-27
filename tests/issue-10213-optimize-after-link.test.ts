// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10213 — `--optimize-after`: the linked program first, the one that is compiled whole in its place.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPTIMIZE_AFTER, replaceByWholeBuild } from "../src/cli-whole-build.js";

/** Stands for the command: writes what it was asked for as the module, or fails. */
const COMMAND = `
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "broken.js") { console.error("no such thing"); process.exit(1); }
const directory = args[args.lastIndexOf("--out") + 1];
writeFileSync(directory + "/app.wasm", args.filter((arg) => arg !== directory).join(" "));
writeFileSync(directory + "/app.imports.js", "whole");
`;

describe("replaceByWholeBuild", () => {
  const [, script] = process.argv;
  let directory: string;
  let wasmPath: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "issue-10213-"));
    wasmPath = join(directory, "app.wasm");
    writeFileSync(wasmPath, "linked");
    process.argv[1] = join(directory, "command.mjs");
    writeFileSync(process.argv[1], COMMAND);
  });
  afterEach(() => {
    process.argv[1] = script!;
    rmSync(directory, { recursive: true });
  });
  const replace = (args: string[], binary = "linked") =>
    replaceByWholeBuild(args, { directory, wasmPath, binary: new TextEncoder().encode(binary) });
  const files = () => readdirSync(directory).sort();

  it("puts all files of the whole build in the place of the linked ones", async () => {
    const said = await replace(["app.js", "--package-link", "static", OPTIMIZE_AFTER]);
    expect(said).toContain("compiled as a whole");
    expect(readFileSync(wasmPath, "utf8")).toBe("app.js --package-link static --package-link whole-program --out");
    expect(files()).toEqual(["app.imports.js", "app.wasm", "command.mjs"]);
  });

  it("leaves what a later command wrote", async () => {
    expect(await replace(["app.js"], "an older one")).toContain("stays as it is");
    expect(readFileSync(wasmPath, "utf8")).toBe("linked");
    expect(files()).toEqual(["app.wasm", "command.mjs"]);
  });

  it("keeps the linked program where the whole one fails, and says why", async () => {
    await expect(replace(["broken.js"])).rejects.toThrow(/the linked one stays\nno such thing/);
    expect(files()).toEqual(["app.wasm", "command.mjs"]);
  });
});

describe("--optimize-after", () => {
  it.each([
    [[], "requires --package-link static"],
    [["--package-link", "static", "--native"], "cannot be combined with --native"],
  ])("is refused with %j", (more, reason) => {
    const command = ["--import", "tsx", resolve("src/cli.ts"), "app.js", OPTIMIZE_AFTER, ...more];
    const { status, stderr } = spawnSync(process.execPath, command, { encoding: "utf8" });
    expect(stderr).toContain(reason);
    expect(status).toBe(1);
  });
});
