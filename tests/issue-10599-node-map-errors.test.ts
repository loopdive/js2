// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { nodeCommands } from "../scripts/node-tests/wasi-command.mts";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-map-errors-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const supported = process.allowedNodeEnvironmentFlags.has("--experimental-package-map");
const entry = join(root, "entry.cjs");
writeFileSync(
  entry,
  `
function unused() { return require("never"); }
let first;
try { require.resolve("one"); } catch (e) { first = e; }
if (!(first instanceof SyntaxError) || first.code !== "ERR_PACKAGE_MAP_INVALID" ||
    first.message !== 'Invalid package-map.json at "/bad.json": invalid JSON' ||
    !(first.cause instanceof SyntaxError)) throw Error("wrong initial failure");
let second;
try { require("two"); } catch (e) { second = e; }
if (second.name !== "Error" || second.code !== "ERR_PACKAGE_MAP_EXTERNAL_FILE" ||
    second.message !== 'Cannot resolve "two" from "/entry.cjs": file is not within any package defined in /bad.json')
  throw Error("wrong cached map");
try { require("two"); } catch (e) {
  if (e !== second && e.toString() === "Error [ERR_PACKAGE_MAP_EXTERNAL_FILE]: " + second.message)
    process.exitCode = 17;
}
`,
);

it("rejects guest errors outside a CommonJS command", () => {
  const project = resolveProject(entry, {
    resolve: { projectRoot: root, packageMap: () => ({ code: "ERR_PACKAGE_MAP_EXTERNAL_FILE", message: "external" }) },
  });
  expect(project.failures.some((e) => e.message.includes("ERR_PACKAGE_MAP_EXTERNAL_FILE"))).toBe(true);
});

it.skipIf(!supported)("consumes a parse error in execution order once per command", { timeout: 120000 }, async () => {
  writeFileSync(join(root, "bad.json"), "{");
  const commands = await nodeCommands(root, entry, [], "bad.json");
  expect(commands.map((c) => c.target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of commands) {
    expect(Buffer.from(binary).includes(root)).toBe(false);
    expect(runCommand(binary, command)).toBe(17);
    expect(runCommand(binary, command)).toBe(17);
  }
});

it.skipIf(!supported)(
  "keeps missing keys distinct from ordinary misses in the same map",
  { timeout: 120000 },
  async () => {
    writeFileSync(
      join(root, "map.json"),
      JSON.stringify({ packages: { app: { url: "./", dependencies: { bad: "unknown" } } } }),
    );
    writeFileSync(
      join(root, "keys.cjs"),
      `
    let count = 0;
    try { require("bad"); } catch (e) { if (e.code === "ERR_PACKAGE_MAP_KEY_NOT_FOUND") count++; }
    try { require("other"); } catch (e) { if (e.code === "MODULE_NOT_FOUND" && e.requireStack[0] === "/keys.cjs") count++; }
    process.exitCode = count;
  `,
    );
    for (const { binary, command } of await nodeCommands(root, "keys.cjs", [], "map.json"))
      expect(runCommand(binary, command)).toBe(2);
  },
);

it.skipIf(!supported)("handles a resolve-only lookup after cache observation", { timeout: 120000 }, async () => {
  writeFileSync(join(root, "late.json"), JSON.stringify({ packages: {} }));
  writeFileSync(
    join(root, "late.cjs"),
    `
    if (!require.cache[__filename]) throw Error("missing main");
    try { require.resolve("missing", { paths: ["/"] }); }
    catch (e) { if (e.code === "ERR_PACKAGE_MAP_EXTERNAL_FILE") process.exitCode = 19; }
  `,
  );
  for (const { binary, command } of await nodeCommands(root, "late.cjs", [], "late.json"))
    expect(runCommand(binary, command)).toBe(19);
});
