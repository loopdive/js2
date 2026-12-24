// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
export interface PrototypeKeyNormalizationResources {
  readonly anyStr: number;
  readonly boxNumTypeIdx: number;
  readonly symbolTypeIdx: number;
  readonly unboxNumberIdx: number;
  readonly numberToStringIdx: number;
}
export function buildPrototypeKeyNormalizationBody(deps: PrototypeKeyNormalizationResources): NeutralInstr[] {
  const { anyStr, boxNumTypeIdx, symbolTypeIdx } = deps;
  // locals: 1=any(anyref)
  const miss = (): NeutralInstr[] => [{ op: "value.null" }, { op: "return" }];
  return [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.tee", index: 1 },
    { op: "object.is", type: anyStr },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "local.get", index: 0 }, { op: "return" }],
    },
    ...(symbolTypeIdx >= 0
      ? ([
          { op: "local.get", index: 1 },
          { op: "object.is", type: symbolTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [{ op: "local.get", index: 0 }, { op: "return" }],
          },
        ] satisfies NeutralInstr[])
      : []),
    ...(boxNumTypeIdx >= 0
      ? ([
          { op: "local.get", index: 1 },
          { op: "object.is", type: boxNumTypeIdx },
          { op: "local.get", index: 1 },
          { op: "object.is", type: SMALL_INTEGER },
          { op: "i32.or" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 0 },
              { op: "call", funcIdx: deps.unboxNumberIdx },
              { op: "call", funcIdx: deps.numberToStringIdx },
              { op: "return" },
            ],
          },
        ] satisfies NeutralInstr[])
      : []),
    ...miss().slice(0, 1), // bare null-extern in tail position
  ];
}
