// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5206: `Intl` is the global object of that name, unless the program has an `Intl` of its own.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { allAnswers } from "./helpers/both-answers.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

describe("#5206 the `Intl` global", () => {
  it("lets a user binding shadow the ambient namespace", async () => {
    const { js2, node } = await allAnswers(`
      const shadow: any = { DateTimeFormat: "shadowed" };
      export function test(): string {
        const Intl: any = shadow;
        return String(Intl.DateTimeFormat);
      }`);
    expect(js2).toEqual(node);
  });

  it("is an object", async () => {
    const { js2, node } = await allAnswers(`export function test(): string { return typeof (Intl as any); }`);
    expect(js2).toEqual(node);
  });

  it("is an object on WASI, without an import for it", async () => {
    const result = await compile(
      `export function test(): number { return typeof (Intl as any) === "object" ? 1 : 0; }`,
      {
        target: "wasi",
      },
    );
    expect(result.imports.filter(({ module }) => module !== "wasi_snapshot_preview1")).toEqual([]);
    const { instance } = await instantiateOnWasi(result.binary as BufferSource);
    expect((instance.exports.test as () => number)()).toBe(1);
  });
});
