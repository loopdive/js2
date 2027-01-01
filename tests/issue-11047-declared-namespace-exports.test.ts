// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#11047 exports of a declared namespace", () => {
  itAnswersAsNode([
    [
      "a class with a namespace of its types",
      {
        "./entry.ts": `
        import { Versions } from "./versions";
        export function last(): number {
          const params: Versions.VersionListParams = { limit: 2 };
          return new Versions().last(params);
        }`,
        "./versions.ts": `
        export interface VersionListParams { limit: number }
        export class Versions { last({ limit }: VersionListParams): number { return limit + 1; } }
        export declare namespace Versions {
          export { type VersionListParams as VersionListParams };
        }`,
      },
      { last: [] },
    ],
  ]);

  it("refuses an export in a block", async () => {
    const { success, errors } = await compile("const a = 1; { export { a }; }", { fileName: "entry.ts" });
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message)).toContain(
      "export declarations may only appear at the top level of a module",
    );
  });
});
