// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9447: the programs of examples/edge-workloads give the same answers compiled as in Node, and a linked
// Shopify Function is a module that Shopify takes: small enough, and with no import but Shopify's.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build, outputOf, TARGETS } from "../examples/edge-workloads/build.mts";
import { cart } from "../examples/edge-workloads/shopify/inputs.js";
import { REQUESTS } from "../examples/edge-workloads/workers/requests.js";
import { compileProject } from "../src/index.js";
import { wrapExports } from "../src/runtime.js";

type Program = (input: unknown) => unknown;

const CARTS = [cart(0), cart(10), cart(200)];
const WORKLOADS: [string, string, unknown[]][] = [
  ...Object.entries(REQUESTS).map(([name, requests]): [string, string, unknown[]] => [
    `workers/${name}`,
    "handle",
    requests,
  ]),
  ["shopify/volume-discount", "run", CARTS],
  ["shopify/cart-validation", "run", CARTS],
];

// Compiling takes most of the time. `bench.mts` checks the answers of every workload in both outputs.
const ON_LINEAR = new Set(["workers/api", "shopify/cart-validation"]);

describe.each(TARGETS)("examples/edge-workloads, %s", (target) => {
  it.each(WORKLOADS.filter(([name]) => target === "standalone" || ON_LINEAR.has(name)))(
    "%s answers as its source does",
    { timeout: 120_000 },
    async (name, entry, inputs) => {
      const file = fileURLToPath(new URL(`../examples/edge-workloads/${name}.js`, import.meta.url));
      const source = (await import(file)) as Record<string, Program>;
      const compiled = await compileProject(file, { allowJs: true, ir: true, target });
      expect(compiled.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { instance } = await WebAssembly.instantiate(compiled.binary, {});
      const program = (wrapExports(instance) as Record<string, Program>)[entry]!;
      for (const input of inputs) expect(program(input)).toEqual(source[entry]!(input));
    },
  );
});

it("a linked Shopify Function keeps to Shopify's size and imports", { timeout: 120_000 }, async () => {
  await build(["volume-discount"]);
  for (const target of TARGETS) {
    const file = `${outputOf("volume-discount", target)}.wasm`;
    const module = new WebAssembly.Module(readFileSync(file));
    expect(statSync(file).size).toBeLessThan(262_144);
    expect(new Set(WebAssembly.Module.imports(module).map((entry) => entry.module))).toEqual(
      new Set(["shopify_function_v2"]),
    );
    expect(WebAssembly.Module.exports(module).map((entry) => entry.name)).toEqual(["run"]);
  }
});
