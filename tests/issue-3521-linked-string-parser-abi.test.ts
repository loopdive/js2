// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { NeutralEmitter } from "../src/ir/backend/neutral-emitter.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { lowerIrFunctionBody, wasmValueTypeConverter, type IrLowerResolver } from "../src/ir/lower.js";
import type { IrType } from "../src/ir/nodes.js";
import { compileMulti } from "../src/index.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
const irIdentities = createTestIrFunctionIdentityFactory("issue-3521-linked-string-parser-abi");
const STRING: IrType = { kind: "string" };
const ANY_STRING_TYPE_IDX = 17;

describe("#3521 linked Parser string ABI", () => {
  it.each([
    { branch: "decimal", input: "12_3", octal: false, expected: 123 },
    { branch: "octal", input: "17", octal: true, expected: 15 },
  ])(
    "lowers the exact linked Parser edge and preserves the $branch runtime result",
    async ({ input, octal, expected }) => {
      const result = await compileMulti(
        {
          "./entry.mjs": `
          function Parser(input) {
            this.input = input;
          }
          function stringToNumber(str, isLegacyOctalNumericLiteral) {
            if (isLegacyOctalNumericLiteral) return parseInt(str, 8);
            return parseFloat(str.replace(/_/g, ""));
          }
          function readNumber(parser) {
            var octal = ${octal};
            return stringToNumber(parser.input.slice(0, parser.input.length), octal);
          }
          export function run() {
            return readNumber(new Parser("${input}"));
          }
        `,
          "./empty.mjs": "export const unused = 0;",
        },
        "./entry.mjs",
        { allowJs: true, target: "standalone", skipSemanticDiagnostics: true },
      );

      expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
      expect(WebAssembly.validate(result.binary)).toBe(true);

      const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
      (result.importObject as { __setExports?: (exports: WebAssembly.Exports) => void }).__setExports?.(
        instance.exports,
      );
      expect((instance.exports.run as () => number)()).toBe(expected);
    },
  );

  it("enforces the canonical nullable native-string parameter carrier and entry refinement", () => {
    const builder = new IrFunctionBuilder(irIdentities.next("readNumberPhysicalParam"), [STRING]);
    const input = builder.addParam("input", STRING);
    builder.openBlock();
    builder.terminate({ kind: "return", values: [input] });
    const fn = builder.finish();

    const resolver = (typeIdx: number): IrLowerResolver => ({
      resolveFunc: () => 0,
      resolveGlobal: () => 0,
      resolveType: () => 0,
      internFuncType: () => 0,
      resolveString: () => ({ kind: "ref", typeIdx: ANY_STRING_TYPE_IDX }),
      resolveParamPhysicalType: () => ({
        type: { kind: "ref_null", typeIdx },
        refineNonNull: true,
      }),
    });

    const exactResolver = resolver(ANY_STRING_TYPE_IDX);
    const exact = lowerIrFunctionBody(
      fn,
      exactResolver,
      new NeutralEmitter(),
      wasmValueTypeConverter("wasmgc", exactResolver, fn.name),
    );
    expect(exact.params[0]?.slots).toEqual([{ kind: "ref_null", typeIdx: ANY_STRING_TYPE_IDX }]);
    expect(exact.results).toEqual([[{ kind: "ref", typeIdx: ANY_STRING_TYPE_IDX }]]);
    expect(exact.body).toEqual([{ op: "local.get", index: 0 }, { op: "object.non_null" }, { op: "return" }]);

    const staleResolver = resolver(ANY_STRING_TYPE_IDX + 1);
    expect(() =>
      lowerIrFunctionBody(
        fn,
        staleResolver,
        new NeutralEmitter(),
        wasmValueTypeConverter("wasmgc", staleResolver, fn.name),
      ),
    ).toThrow(/canonical native-string carrier\/refinement/);
  });

  it("runs the same through a named Parser", async () => {
    const result = await compileMulti(
      {
        "./entry.mjs": `
          function ParserControl(input) {
            this.input = input;
          }
          function stringToNumberControl(str, isLegacyOctalNumericLiteral) {
            if (isLegacyOctalNumericLiteral) return parseInt(str, 8);
            return parseFloat(str.replace(/_/g, ""));
          }
          function readNumberControl(parser) {
            var octal = false;
            return stringToNumberControl(parser.input.slice(0, parser.input.length), octal);
          }
          export function runControl() {
            const parser = new ParserControl("12_3");
            return readNumberControl(parser);
          }
        `,
        "./empty.mjs": "export const unused = 0;",
      },
      "./entry.mjs",
      { allowJs: true, target: "standalone", skipSemanticDiagnostics: true },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);

    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    (result.importObject as { __setExports?: (exports: WebAssembly.Exports) => void }).__setExports?.(instance.exports);
    expect((instance.exports.runControl as () => number)()).toBe(123);
  });
});
