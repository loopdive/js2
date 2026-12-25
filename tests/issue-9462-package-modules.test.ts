// #9462 — the npm packages that the website offers as WebAssembly: the committed files do what their page shows.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { PACKAGES } from "../scripts/package-modules/packages.mjs";

interface PackageRow {
  name: string;
  bytes: number;
  functions: { name: string; example: unknown[]; result?: unknown }[];
}

const FOLDER = resolve(import.meta.dirname, "../website/public/packages");
const { packages }: { packages: PackageRow[] } = JSON.parse(readFileSync(resolve(FOLDER, "index.json"), "utf8"));
const load = (name: string) => import(/* @vite-ignore */ pathToFileURL(resolve(FOLDER, `${name}.mjs`)).href);

describe("#9462 packages to download", () => {
  it("has built every package and function of the list", () => {
    const listed = PACKAGES.map(({ name, functions }) => [name, Object.keys(functions)]);
    const built = packages.map((pkg) => [pkg.name, pkg.functions.map((fn) => fn.name)]);
    expect(built).toEqual(listed);
  });

  it.each(packages)("$name: no imports, and Node's results", async ({ name, bytes: size, functions: listed }) => {
    const bytes = readFileSync(resolve(FOLDER, `${name}.wasm`));
    expect(bytes.length).toBe(size);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(bytes))).toEqual([]);
    const functions = await load(name);
    for (const { name: fn, example, result } of listed)
      if (result !== undefined) expect(functions[fn](...example), fn).toEqual(result);
  });

  it("gives uuid the clock and randomness of its host", async () => {
    const { v4, v7, version } = await load("uuid");
    expect(v4()).not.toBe(v4());
    expect([version(v4()), version(v7())]).toEqual([4, 7]);
    expect(Math.abs(Number.parseInt(v7().replace("-", "").slice(0, 12), 16) - Date.now())).toBeLessThan(5000);
  });

  it("throws the package's error and goes on", async () => {
    const { parse } = await load("acorn");
    expect(() => parse("let = ;", { ecmaVersion: 2022 })).toThrow(
      expect.objectContaining({ name: "SyntaxError", message: "Unexpected token (1:6)" }),
    );
    expect(parse("1n", { ecmaVersion: 2022 }).body[0].expression).toMatchObject({ value: null, bigint: "1" });
  });

  it("starts afresh after a full stack", async () => {
    const { parse } = await load("acorn");
    expect(() => parse("(".repeat(200_000), { ecmaVersion: 2022 })).toThrow(RangeError);
    expect(parse("a", { ecmaVersion: 2022 }).body).toHaveLength(1);
  });
});
