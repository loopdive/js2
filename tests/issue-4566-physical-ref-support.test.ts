// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { irSupportTypeRef } from "../src/ir/abi-bindings.js";
import { createIrSourceId } from "../src/ir/identity.js";
import { type IrLowerResolver, lowerIrTypeToValType } from "../src/ir/lower.js";

const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: "issue-4566-physical-ref-support.ts" });
const mapRef = irSupportTypeRef(sourceId, "native-map-carrier", "__ir_native_map_carrier");

describe("#4566 physical reference preparation", () => {
  it("lowers the symbolic Program-ABI type instead of the stale physical index", () => {
    const resolver: IrLowerResolver = {
      resolveFunc: () => {
        throw new Error("unexpected function resolution");
      },
      resolveGlobal: () => {
        throw new Error("unexpected global resolution");
      },
      resolveType: (ref) => {
        expect(ref).toBe(mapRef);
        return 23;
      },
      internFuncType: () => {
        throw new Error("unexpected function-type interning");
      },
    };
    expect(
      lowerIrTypeToValType(
        { kind: "val", val: { kind: "ref_null", typeIdx: 7 }, typeRef: mapRef },
        resolver,
        "symbolicMap",
      ),
    ).toEqual({ kind: "ref_null", typeIdx: 23 });
  });
});
