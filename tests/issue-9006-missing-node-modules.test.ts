// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9006 — a program that needs a Node module nobody provides is told so, and the CLI writes no module that cannot start.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { nodeModuleOfHostImport } from "../src/codegen/registry/leaked-host-imports.js";
import { compile } from "../src/index.js";

const PROGRAMS = {
  util: 'import { inspect } from "node:util"; console.log(inspect({ a: 1 }));',
  events: 'import { EventEmitter } from "node:events"; new EventEmitter().on("x", () => console.log("hi"));',
  buffer: 'import { Buffer } from "node:buffer"; console.log(Buffer.from("x").length);',
  crypto: 'import { createHash } from "node:crypto"; console.log(createHash("sha1").update("x").digest("hex"));',
};

function cli(source: string, ...flags: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "issue-9006-"));
  const input = join(directory, "input.ts");
  writeFileSync(input, source);
  const out = join(directory, "new", "folder");
  const run = spawnSync("npx", ["tsx", resolve("src/cli.ts"), input, "-O0", "--no-wat", "-o", out, ...flags], {
    encoding: "utf8",
  });
  return { status: run.status, errors: run.stderr, output: run.stdout, wrote: existsSync(join(out, "input.wasm")) };
}

describe("#9006 — Node modules that nothing provides", () => {
  it.each(Object.entries(PROGRAMS))("standalone names node:%s", async (name, source) => {
    const { errors } = await compile(source, { target: "standalone" });
    const missing = errors.filter(({ code }) => code === "missing-node-module");
    expect(missing.length).toBeGreaterThan(0);
    for (const { message } of missing) expect(message).toContain(`module '${name}'`);
  });

  it.each(Object.entries(PROGRAMS))("wasi refuses node:%s", async (name, source) => {
    const { success, errors } = await compile(source, { target: "wasi" });
    expect(success).toBe(false);
    expect(errors.some(({ message }) => message.includes(`module '${name}'`))).toBe(true);
  });

  it("does not take the program's own names for Node's", () => {
    expect(nodeModuleOfHostImport("createHash", [])).toBeUndefined();
    expect(nodeModuleOfHostImport("Widget_render", [])).toBeUndefined();
    expect(nodeModuleOfHostImport("events_Widget_new", [])).toBeUndefined();
    expect(nodeModuleOfHostImport("createHash", [{ localName: "x", moduleName: "crypto", namedBindings: ["createHash"] }])).toBe("crypto"); // prettier-ignore
  });

  it("the CLI writes nothing, unless the caller provides the imports", () => {
    const refused = cli(PROGRAMS.util);
    expect(refused.status).toBe(1);
    expect(refused.wrote).toBe(false);
    expect(refused.errors).toContain("Node's module 'util' is not available");

    const allowed = cli(PROGRAMS.util, "--allow-host-imports");
    expect(allowed.status).toBe(0);
    expect(allowed.wrote).toBe(true);
    expect(allowed.errors).toContain("starts only where these imports are provided: env.inspect");
    expect(allowed.output).not.toContain("To run:");
  }, 120_000);

  it("the CLI names an import that the program declares itself", () => {
    const { status, errors, output } = cli("declare function host(x: number): number; export const f = () => host(1);");
    expect(status).toBe(0);
    expect(errors).toContain("starts only where these imports are provided: env.host");
    expect(errors).not.toContain("were dropped");
    expect(output).not.toContain("To run:");
  }, 60_000);
});
