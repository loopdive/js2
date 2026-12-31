// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5222 — an object that a package exports keeps its members in the program
// that imports it, also one level down (`OUTER.Inner.i`, the shape of
// `Temporal.Now.instant`), as an object of the program's own file does.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileMulti, compileProject } from "../src/index.js";
import type { CompileResult } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { instantiateProject } from "./helpers/instantiate-project.js";

/** `NS` holds functions directly, `OUTER.Inner` one level down. */
const PROVIDER_SOURCE = `
export const NS = {
  f() { return 1; },
  g: function () { return 2; },
  h: () => 3,
  k: 4,
};
const Inner = { i() { return 7; }, j: 8 };
export const OUTER = { Inner: Inner, top() { return 9; } };
`;

const CONSUMER_PROBES = `
export function typeofF() { return typeof NS.f; }
export function typeofH() { return typeof NS.h; }
export function readK() { return NS.k; }
export function nsKeys() { return Object.getOwnPropertyNames(NS).sort().join(","); }
export function callF() { return NS.f(); }
export function outerKeys() { return Object.getOwnPropertyNames(OUTER).sort().join(","); }
export function innerKeys() { return Object.getOwnPropertyNames(OUTER.Inner).sort().join(","); }
export function typeofInnerI() { return typeof OUTER.Inner.i; }
export function readInnerJ() { return OUTER.Inner.j; }
export function callInnerI() { return OUTER.Inner.i(); }
export function typeofTop() { return typeof OUTER.top; }
`;

/** What Node answers for every probe. */
const EXPECTED: Record<string, unknown> = {
  typeofF: "function",
  typeofH: "function",
  readK: 4,
  nsKeys: "f,g,h,k",
  callF: 1,
  outerKeys: "Inner,top",
  innerKeys: "i,j",
  typeofInnerI: "function",
  readInnerJ: 8,
  callInnerI: 7,
  typeofTop: "function",
};

async function readAll(result: CompileResult): Promise<Record<string, unknown>> {
  const { instance } = await instantiateProject(result);
  const exports = wrapCompiledExports(result, instance);
  const observed: Record<string, unknown> = {};
  for (const name of Object.keys(EXPECTED)) {
    try {
      observed[name] = (exports[name] as (() => unknown) | undefined)?.();
    } catch (error) {
      observed[name] = `THREW: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return observed;
}

describe("#5222 — members of an imported object survive", () => {
  it("an object from a package keeps its nested members", { timeout: 300_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "issue-5222-"));
    const packageRoot = join(root, "node_modules", "ns5222");
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "ns5222", version: "0.0.0", main: "index.js" }),
    );
    writeFileSync(join(packageRoot, "index.js"), PROVIDER_SOURCE);
    const entry = join(root, "main.js");
    writeFileSync(entry, `import { NS, OUTER } from "ns5222";\n${CONSUMER_PROBES}`);

    const result = await compileProject(entry, {
      allowJs: true,
      skipSemanticDiagnostics: true,
    });
    expect(await readAll(result)).toEqual(EXPECTED);
  });

  it("an object from a file of the program keeps its nested members", { timeout: 300_000 }, async () => {
    const entry = "/main.js";
    const result = await compileMulti(
      {
        "/provider.js": PROVIDER_SOURCE,
        [entry]: `import { NS, OUTER } from "./provider";\n${CONSUMER_PROBES}`,
      },
      entry,
      { allowJs: true, skipSemanticDiagnostics: true },
    );
    expect(await readAll(result)).toEqual(EXPECTED);
  });
});
