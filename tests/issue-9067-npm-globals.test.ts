// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) A package and all it loads, put together in one file and audited, with the place of each finding.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { auditSource } from "../scripts/npm-globals/audit-source.mts";
import { linkPackage } from "../scripts/npm-globals/link.mts";

const directory = mkdtempSync(join(tmpdir(), "npm-globals-"));
afterAll(() => rmSync(directory, { recursive: true }));

async function auditPackage(name: string, files: Record<string, string>) {
  const root = join(directory, "node_modules", name);
  mkdirSync(root, { recursive: true });
  for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ name, main: "index.js" }), ...files }))
    writeFileSync(join(root, file), text);
  const { text, placeOf } = await linkPackage(name, directory);
  return auditSource(text)
    .filter(({ kind }) => kind !== "use")
    .map(({ kind, at }) => ({ kind, ...placeOf(at.getStart()) }));
}

describe("#9067 — the audit of a package", () => {
  it("follows an object from one file to another", async () => {
    const findings = await auditPackage("shares", {
      "index.js": 'const lib = require("./lib");\nlib.list.x = 1;',
      "lib.js": "exports.list = Array.prototype;",
    });
    expect(findings).toEqual([{ kind: "change", file: "shares/index.js", line: 2 }]);
  });

  it("takes what a CommonJS file exports for its own", async () => {
    const files = { "index.js": 'const lib = require("./lib");\nlib.x = 1;', "lib.js": "module.exports = {};" };
    expect(await auditPackage("owns", files)).toEqual([]);
  });

  it("knows a module of the host by the name it is bound to", async () => {
    const files = { "index.js": 'const fs = require("fs");\nfs.readFile = 1;' };
    expect(await auditPackage("host", files)).toEqual([{ kind: "change", file: "host/index.js", line: 2 }]);
  });

  it("does not take it for given that there is a window", async () => {
    const files = { "index.js": 'if (typeof window === "undefined") globalThis.lib = 1;' };
    expect(await auditPackage("window", files)).toEqual([{ kind: "change", file: "window/index.js", line: 1 }]);
  });

  it("refuses a package whose files it cannot connect", async () => {
    const files = {
      "index.js": 'const lib = require("./lib.mjs");\nlib.p.x = 1;',
      "lib.mjs": "export const p = Array.prototype;",
    };
    await expect(auditPackage("mixed", files)).rejects.toThrow("is not written out");
  });
});
