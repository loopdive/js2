// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-entry-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function source(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const main = source(
  "parallel/main.cjs",
  `
const fixture = require("../support/fixture.cjs");
if (fixture !== "/support") throw Error("wrong directory");
process.exitCode = 16;
`,
);
const child = source(
  "fixtures/job.cjs",
  `
if (__filename !== "/fixtures/job.cjs" || process.argv[1] !== __filename) throw Error("wrong path");
process.exitCode = 17;
`,
);
source("support/fixture.cjs", "module.exports = __dirname;");
const options = { target: "standalone", environment: "wasi", platform: "node" } as const;

it("permits sibling paths only with a common project root and rejects entries outside it", () => {
  expect(resolveProject(main, options).rootDir).toBe(dirname(main));
  const graph = resolveProject(main, { ...options, resolve: { projectRoot: root } });
  expect(graph.rootDir).toBe(root);
  expect(graph.failures).toEqual([]);
  expect(graph.program.files["./support/fixture.cjs"]).toContain('"/support"');
  const link = join(dirname(main), "escape.cjs");
  symlinkSync(child, link);
  const outside = resolveProject(link, { ...options, resolve: { projectRoot: dirname(main) } });
  expect(outside.failures[0]?.message).toContain("resolve.projectRoot");
});

it("refuses duplicate paths, outside entries and unsupported flags before building", async () => {
  await expect(nodeCommands(root, main, ["parallel/../parallel/main.cjs"])).rejects.toThrow("distinct");
  await expect(nodeCommands(dirname(main), main, [child])).rejects.toThrow("distinct");
  const flagged = source("flagged.cjs", "// Flags: --no-warnings\n");
  await expect(nodeCommands(root, flagged, [])).rejects.toThrow("--no-warnings");
});

it("pairs both command backends with the right guest files", { timeout: 180000 }, async () => {
  const programs = await nodeCommands(root, main, [child]);
  expect(programs.map(({ target }) => target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of programs) {
    expect(command.args).toEqual(["/parallel/main.cjs"]);
    expect([...command.childPrograms.keys()]).toEqual(["/fixtures/job.cjs"]);
    expect(runCommand(binary, command)).toBe(16);
    const file = "/fixtures/job.cjs";
    expect(runCommand(command.childPrograms.get(file)!, { args: [file] })).toBe(17);
  }
});
