// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9990 — js2 finds imported files with its own copy of TypeScript's module resolution.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import typescript from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { ModuleResolver } from "../src/resolve.js";
import { ts } from "../src/ts-api.js";

const FILES = {
  "app/main.ts": "",
  "app/lib/words.ts": "",
  "app/shared/deep/numbers.ts": "",
  "app/tsconfig.json": `{ // read as JSON with comments
    "extends": ["../base.json", "presets/tsconfig"],
  }`,
  "base.json": JSON.stringify({ compilerOptions: { baseUrl: "./app", paths: { "never/*": ["./nowhere/*"] } } }),
  "app/node_modules/presets/tsconfig.json": JSON.stringify({
    compilerOptions: { paths: { "@/*": ["./lib/*"], numbers: ["./missing", "./shared/deep/numbers"] } },
  }),
  "app/node_modules/plain/package.json": JSON.stringify({ name: "plain", main: "./code/start.js" }),
  "app/node_modules/plain/code/start.js": "",
  "app/node_modules/typed/package.json": JSON.stringify({
    name: "typed",
    typesVersions: { ">=5": { "*": ["ts5/*"] } },
  }),
  "app/node_modules/typed/ts5/index.d.ts": "",
  "app/node_modules/typed/ts5/part.d.ts": "",
};

describe("#9990 js2's own module resolution", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "own-resolution-")));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const app = join(root, "app");
  const main = join(app, "main.ts");
  afterAll(() => rmSync(root, { recursive: true }));

  it("follows the paths that a tsconfig.json inherits, the last file first", () => {
    const resolver = new ModuleResolver(app, { target: "standalone" });
    expect(resolver.resolve("@/words", main)).toBe(join(app, "lib/words.ts"));
    expect(resolver.resolve("numbers", main)).toBe(join(app, "shared/deep/numbers.ts"));
    expect(resolver.resolve("never/words", main)).toBeNull();
  });

  it("ignores a tsconfig.json that is no JSON", () => {
    const folder = join(root, "broken");
    mkdirSync(folder);
    writeFileSync(join(folder, "tsconfig.json"), "{ compilerOptions: ");
    writeFileSync(join(folder, "near.ts"), "");
    const resolver = new ModuleResolver(folder, { target: "standalone" });
    expect(resolver.resolve("./near", join(folder, "main.ts"))).toBe(join(folder, "near.ts"));
  });

  it.each([
    "./lib/words",
    "./lib/words.js",
    "plain",
    "plain/code/start.js",
    "typed",
    "typed/part",
    "absent",
    "./absent",
  ])("looks for %s in the places where the package looks", (specifier) => {
    const options = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Node10, allowJs: true };
    const answers = [ts, typescript].map((from) => from.resolveModuleName(specifier, main, options, typescript.sys));
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]!.resolvedModule === undefined).toBe(specifier.endsWith("absent"));
  });
});
