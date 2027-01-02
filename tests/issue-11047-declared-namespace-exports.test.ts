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

  itAnswersAsNode([
    [
      "signatures with names that JavaScript reserves",
      `declare namespace Limits { const most: number; }
       declare function outer(yield: number): void;
       abstract class Counter { abstract add(eval: number): number; }
       class Twice extends Counter { add(a: number): number { return 2 * a; } }
       export function run(): number { return new Twice().add(4); }`,
      { run: [] },
    ],
  ]);

  it.each(["const a = 1; { export { a }; }", '{ declare import a from "./b"; }', "declare const a: number; const a; "])(
    "still refuses %s",
    async (source) => {
      const { success } = await compile(source, { fileName: "entry.ts" });
      expect(success).toBe(false);
    },
  );
});
