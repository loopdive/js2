// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { resolveProject } from "../src/project-resolution.js";
import { runCommand } from "../src/threads.js";
import { nodeCommandsApart } from "./helpers/child-compile.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-link-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, source: string) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  return path;
}
write(
  "node_modules/self/package.json",
  JSON.stringify({
    name: "self",
    exports: { ".": "./index.mjs", "./invalid": 1234, "./private": null, "./lazy": "./lazy.cjs" },
  }),
);
write("node_modules/self/index.mjs", 'import "./side.mjs"; import "../../good.mjs"; export * from "./nested.mjs";');
write("node_modules/self/side.mjs", 'throw Error("evaluated before linking");');
write("node_modules/self/nested.mjs", 'import "./index.mjs"; import "self/invalid";');
write("node_modules/self/lazy.cjs", 'module.exports = () => require("self/private");');
write("middle.mjs", 'export * from "self/private";');
write("inner/package.json", JSON.stringify({ imports: { "#secret": null } }));
write("inner/hidden.mjs", 'import "#secret";');
write("missing.mjs", 'import "./absent.mjs";');
write("survivor.mjs", 'export const load = () => import("./middle.mjs");');
write("good.mjs", "export const value = 17;");

it("rejects before evaluation and keeps independent dynamic and CommonJS edges lazy", { timeout: 300000 }, async () => {
  const entry = write(
    "entry.mjs",
    `
    let reads = 0;
    const attributes = { get with() { reads++; return {}; } };
    async function check(promise, code, part, expectedName = "Error") {
      try { await promise; } catch (e) {
        if (e.name === expectedName && e.code === code && e.message.includes(part)) return;
        throw e;
      }
      throw Error("unexpected fulfillment");
    }
    await check(import("self", attributes), "ERR_INVALID_PACKAGE_TARGET", "./invalid");
    await check(import("self"), "ERR_INVALID_PACKAGE_TARGET", "./invalid");
    const survivor = await import("./survivor.mjs");
    await check(survivor.load(), "ERR_PACKAGE_PATH_NOT_EXPORTED", "./private");
    await check(import("./missing.mjs"), "ERR_MODULE_NOT_FOUND", "absent.mjs");
    await check(import("./inner/hidden.mjs"), "ERR_PACKAGE_IMPORT_NOT_DEFINED", "#secret", "TypeError");
    const lazy = await import("self/lazy");
    const good = await import("./good.mjs");
    if (reads === 1 && typeof lazy.default === "function" && good.value === 17) process.exitCode = 27;
  `,
  );
  const native = spawnSync(process.execPath, [entry], { cwd: root, encoding: "utf8" });
  expect(native.status, native.stderr).toBe(27);
  const variants = await nodeCommandsApart(root, "entry.mjs", []);
  expect(variants.map(({ target }) => target)).toEqual(["standalone", "linear"]);
  for (const { binary, command } of variants) expect(runCommand(binary, command)).toBe(native.status);
});

function graph(source: string) {
  return resolveProject(write("entry-graph.mjs", source), {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    resolve: { projectRoot: root },
  });
}

it("drops a failed dynamic subtree without losing a shared successful dependency", () => {
  const { program, fileKeys } = graph('const id = choose ? "self" : "./good.mjs"; import(id);');
  expect(fileKeys.has(join(root, "good.mjs"))).toBe(true);
  expect(fileKeys.has(join(root, "node_modules/self/side.mjs"))).toBe(false);
  const text = Object.values(program.files).join("\n");
  expect(text).toContain("ERR_INVALID_PACKAGE_TARGET");
  expect(text).not.toContain(root);
});

it("leaves a static importer of the same file visible to the normal linker", () => {
  const { fileKeys } = graph('import "./middle.mjs"; import("./middle.mjs");');
  expect(fileKeys.has(join(root, "middle.mjs"))).toBe(true);
});
