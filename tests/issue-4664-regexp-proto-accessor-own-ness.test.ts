// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4664) RegExp.prototype accessor descriptors live in the same mutable
// companion as the prototype's data methods. The companion, not the immutable
// member CSV, is authoritative after delete/redefinition. The getter closure
// also carries an internal receiver slot, so reflective invocation must use the
// receiver-aware method-0 dispatcher.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

async function compileStandalone(source: string, extra: Record<string, unknown> = {}) {
  const result = await compile(source, {
    fileName: "issue-4664.ts",
    target: "standalone",
    ...extra,
  });
  expect(result.success, result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n")).toBe(true);
  return result;
}

async function runNumber(source: string): Promise<number> {
  const result = await compileStandalone(source);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports.test as () => number)();
}

describe("#4664 RegExp.prototype accessor companion authority", () => {
  // #8896 gap: `Object.getOwnPropertyNames(RegExp.prototype)` traps after a `delete` of one of its accessors.
  it.fails.each(["global", "ignoreCase", "multiline"])(
    "keeps every own-property view coherent after deleting and redefining %s",
    { timeout: 30_000 },
    async (member) => {
      expect(
        await runNumber(`
          export function test(): number {
            const proto: any = RegExp.prototype;
            const key: any = "${member}".slice(0);
            const before: any = Object.getOwnPropertyDescriptor(proto, key);
            let score = 0;

            if (Object.prototype.hasOwnProperty.call(proto, key)) score |= 1;
            if (before !== undefined &&
                typeof before.get === "function" &&
                before.set === undefined &&
                before.enumerable === false &&
                before.configurable === true) score |= 2;
            if (proto[key] === undefined) score |= 4;

            if (delete proto[key]) score |= 8;
            if (!Object.prototype.hasOwnProperty.call(proto, key)) score |= 16;
            if (Object.getOwnPropertyDescriptor(proto, key) === undefined) score |= 32;

            const names: any = Object.getOwnPropertyNames(proto);
            let found = false;
            for (let i = 0; i < names.length; i++) {
              if (names[i] === key) found = true;
            }
            if (!found) score |= 64;
            if (proto[key] === undefined) score |= 128;

            Object.defineProperty(proto, key, {
              value: "restored",
              writable: true,
              enumerable: true,
              configurable: true
            });
            if (proto[key] === "restored" && Object.prototype.hasOwnProperty.call(proto, key)) score |= 256;

            delete proto[key];
            Object.defineProperty(proto, key, {
              get: function(): any { return this === proto ? "accessor" : "wrong receiver"; },
              configurable: true
            });
            if (proto[key] === "accessor") score |= 512;
            return score;
          }
        `),
      ).toBe(1023);
    },
  );
});

describe("#4664 RegExp.prototype accessor companion authority", () => {
  itAnswersAsNode([
    [
      "keeps a post-delete dynamic reader genuinely on the IR path",
      `function reader(receiver: any, key: any): any {
  return receiver[key];
}
export function run(): number {
  const proto: any = RegExp.prototype;
  delete proto.global;
  const invoke: any = reader;
  return invoke(proto, "global") === undefined ? 1 : 0;
}`,
      { run: [] },
    ],
    [
      "emits no accessor companion for an unrelated RegExp instance read",
      "export function test(): number { return /x/g.global ? 1 : 0; }",
      { test: [] },
    ],
  ]);
});
