// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  proveTypedStringAppend,
  proveTypedStringMethod,
  type TypedValueEvidence,
} from "../src/ir/analysis/string-evidence.js";
import { irVal, type IrType } from "../src/ir/nodes.js";
import { IR_STRING_RUNTIME, utf16CharAt, utf16CharCodeAt } from "../src/ir/string-runtime.js";
const STRING: IrType = { kind: "string" };
const F64: IrType = irVal({ kind: "f64" });
const I32: IrType = irVal({ kind: "i32" });

const stringEvidence = (
  carrierType: IrType,
  stringEncoding: "ascii" | "utf8-guaranteed" | "wtf16",
  semanticSource: "checker" | "producer",
): TypedValueEvidence => ({ semanticType: "string", carrierType, stringEncoding, semanticSource });
const numberEvidence: TypedValueEvidence = {
  semanticType: "number",
  carrierType: F64,
  semanticSource: "checker",
};

describe("#3502 backend-neutral string contract", () => {
  it("uses semantic checker/producer evidence instead of the linear carrier", () => {
    const asciiSlot = stringEvidence(I32, "ascii", "checker");
    const asciiProducer = stringEvidence(I32, "ascii", "producer");
    const unicodeProducer = stringEvidence(I32, "utf8-guaranteed", "producer");

    expect(proveTypedStringAppend(asciiSlot, asciiProducer)).toEqual({
      intrinsic: "concat",
      resultType: STRING,
      resultEncoding: "ascii",
    });
    expect(proveTypedStringAppend(asciiSlot, unicodeProducer)?.resultEncoding).toBe("utf8-guaranteed");
    expect(proveTypedStringAppend(asciiSlot, numberEvidence)).toBeNull();
    expect(proveTypedStringAppend(numberEvidence, asciiProducer)).toBeNull();

    expect(proveTypedStringMethod(asciiSlot, "charAt", [])).toMatchObject({
      intrinsic: "char-at",
      omittedIndex: true,
      resultType: STRING,
      receiverEncoding: "ascii",
      resultEncoding: "ascii",
    });
    expect(proveTypedStringMethod(asciiSlot, "charAt", [I32])).toMatchObject({
      intrinsic: "char-at",
      omittedIndex: false,
      indexInputType: I32,
    });
    expect(proveTypedStringMethod(unicodeProducer, "charAt", [F64])?.resultEncoding).toBe("wtf16");
    expect(proveTypedStringMethod(asciiSlot, "charCodeAt", [F64])).toMatchObject({
      intrinsic: "char-code-at",
      resultType: F64,
    });
    expect(proveTypedStringMethod(numberEvidence, "charAt", [F64])).toBeNull();
    expect(proveTypedStringMethod(asciiSlot, "slice", [F64])).toBeNull();
    expect(proveTypedStringMethod(asciiSlot, "charAt", [STRING])).toBeNull();
    expect(proveTypedStringMethod(asciiSlot, "charAt", [F64, F64])).toBeNull();
  });

  it("makes UTF-16 indexing, defaults, and bounds match Node", () => {
    const values = ["", "Az", "é世", "😀", "A😀B", "\ud800", "\udc00", "\ud800A\udc00"];
    const positions: Array<number | undefined> = [
      undefined,
      Number.NaN,
      -Infinity,
      -1,
      -0,
      0,
      0.9,
      1,
      1.9,
      2,
      Infinity,
    ];

    for (const value of values) {
      for (const position of positions) {
        const expectedChar = position === undefined ? value.charAt() : value.charAt(position);
        const expectedCode = position === undefined ? value.charCodeAt() : value.charCodeAt(position);
        expect(utf16CharAt(value, position), `${JSON.stringify(value)}.charAt(${String(position)})`).toBe(expectedChar);
        expect(
          Object.is(utf16CharCodeAt(value, position), expectedCode),
          `${JSON.stringify(value)}.charCodeAt(${String(position)})`,
        ).toBe(true);
      }
    }

    expect(IR_STRING_RUNTIME["char-at"].index).toEqual({
      conversion: "ToIntegerOrInfinity",
      unit: "utf16-code-unit",
      omitted: 0,
      outOfBounds: "empty-string",
    });
    expect(IR_STRING_RUNTIME["char-code-at"].index?.outOfBounds).toBe("nan");
  });
});
