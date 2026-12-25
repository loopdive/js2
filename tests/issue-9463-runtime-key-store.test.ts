// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9463) A property whose name the program makes at run time: what the short way of creating it may not skip.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";
import * as original from "./fixtures/issue-9463/keys.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("./fixtures/issue-9463/keys.js", import.meta.url));

describe.each(["standalone", "linear"] as const)("#9463 properties named at run time: %s", (target) => {
  const loaded = (async () => {
    const result = await compile(readFileSync(FILE, "utf8"), { fileName: "keys.js", ir: true, target });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    return wrapCompiledExports(result, instance.exports) as unknown as typeof original;
  })();

  it.each(Object.keys(original) as (keyof typeof original)[])("%s", async (name) => {
    const text = "one two three 7 one 10 2 __proto constructor two";
    expect((await loaded)[name](text)).toEqual(original[name](text));
  });
});
