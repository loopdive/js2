// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9478) A Symbol that is known only at run time as a key, compared with Node.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";
import * as original from "./fixtures/issue-9478/symbols.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("./fixtures/issue-9478/symbols.js", import.meta.url));

describe.each(["standalone", "linear"] as const)("#9478 symbols as keys: %s", (target) => {
  const loaded = (async () => {
    const result = await compile(readFileSync(FILE, "utf8"), { fileName: "symbols.js", ir: true, target });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    return wrapCompiledExports(result, instance.exports) as unknown as typeof original;
  })();

  it.each(Object.keys(original) as (keyof typeof original)[])("%s", async (name) => {
    expect((await loaded)[name]()).toEqual(original[name]());
  });
});
