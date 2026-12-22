// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Restore registration order after detaching a prepend-built reaction list.
 * Callback nodes are immutable. Copy only multi-node lists, preserving their
 * functions/captures and leaving the common single-reaction path allocation-free.
 */
export function buildRegistrationOrderedCallbacks(
  callbackTypeIdx: TypeHandle,
  callbacksLocal: number,
  callbackLocal: number,
  reversedLocal: number,
): NeutralInstr[] {
  const castHead = (): NeutralInstr[] => [
    { op: "local.get", index: callbacksLocal },
    { op: "value.to_object" },
    { op: "object.as", type: callbackTypeIdx },
  ];
  return [
    { op: "local.get", index: callbacksLocal },
    { op: "object.is_null" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...castHead(),
        { op: "record.get", type: callbackTypeIdx, field: 4 },
        { op: "object.is_null" },
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            { op: "value.null" },
            { op: "local.set", index: reversedLocal },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: callbacksLocal },
                    { op: "object.is_null" },
                    { op: "br_if", depth: 1 },
                    ...castHead(),
                    { op: "local.set", index: callbackLocal },
                    ...[0, 1, 2, 3].flatMap((fieldIdx): NeutralInstr[] => [
                      { op: "local.get", index: callbackLocal },
                      { op: "record.get", type: callbackTypeIdx, field: fieldIdx },
                    ]),
                    { op: "local.get", index: reversedLocal },
                    { op: "record.new", type: callbackTypeIdx },
                    { op: "value.from_object" },
                    { op: "local.set", index: reversedLocal },
                    { op: "local.get", index: callbackLocal },
                    { op: "record.get", type: callbackTypeIdx, field: 4 },
                    { op: "local.set", index: callbacksLocal },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "local.get", index: reversedLocal },
            { op: "local.set", index: callbacksLocal },
          ],
        },
      ],
    },
  ];
}
