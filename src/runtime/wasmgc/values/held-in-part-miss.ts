// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10206) A prototype or constructor that the realm holds in part has every key of the language but those the program cannot
 * name. That it lacks a key is proven where the key is none of these, which its hash tells.
 */
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, isHeldObject, localGet as get } from "./emit-idioms.js";

const i32 = { kind: "val", type: { kind: "i32" } } as const;

/** The hash of each of `names`, as `hashKey` answers it: without the bit that marks a kept one. */
export const keyHashes = (names: readonly string[]): readonly number[] =>
  names.map((name) => nativeStringLiteralHash(name) & 0x7fffffff);

/** Whether the word in `local` is one of `constants`, by halves. */
export function isOneOf(local: number, constants: readonly number[]): NeutralInstr[] {
  const search = (sorted: readonly number[]): NeutralInstr[] => {
    if (sorted.length <= 1) return sorted.length === 0 ? [n(0)] : [get(local), n(sorted[0]!), { op: "i32.eq" }];
    const middle = sorted.length >> 1;
    return [
      get(local),
      n(sorted[middle]!),
      { op: "i32.lt_s" },
      { op: "if", blockType: i32, then: search(sorted.slice(0, middle)), else: search(sorted.slice(middle)) },
    ];
  };
  return search([...new Set(constants)].sort((a, b) => a - b));
}

/**
 * `(object, key) -> i32`: whether `object` is held in part and the text `key` is none of the keys that the realm left out.
 * Whether its table has the key is the caller's question. A 0 proves nothing: two names may have one hash.
 */
export function buildHeldInPartMiss(
  d: Pick<
    BuiltinFunctionPrototypeOperands,
    "partialObjectShapes" | "partialConstructors" | "globalObject" | "propertyStringType" | "hashKey"
  >,
): BuiltinFunctionDefinition {
  const hash = 2;
  const held = (singleton: number): NeutralInstr => ({ op: "global.get", index: singleton });
  const rows = [
    // The keys of the global object are not `hiddenKeys`.
    ...d.partialObjectShapes
      .filter(({ singleton }) => singleton !== d.globalObject?.object)
      .map(({ singleton, hiddenHashes }) => ({ value: [held(singleton)], hashes: hiddenHashes })),
    ...d.partialConstructors.flatMap((row) =>
      "hashes" in row
        ? [{ value: [held(row.singleton), { op: "value.from_object" } as const], hashes: row.hashes }]
        : [],
    ),
  ];
  return {
    locals: [{ name: "hash", type: { kind: "i32" } }],
    body: [
      get(1),
      { op: "value.to_object" },
      { op: "object.is", type: d.propertyStringType },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [n(0), { op: "return" }] },
      get(1),
      { op: "call", funcIdx: d.hashKey },
      { op: "local.set", index: hash },
      ...rows.flatMap(({ value, hashes }): NeutralInstr[] => [
        ...isHeldObject([get(0)], value),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [...isOneOf(hash, hashes), { op: "i32.eqz" }, { op: "return" }],
        },
      ]),
      n(0),
    ],
  };
}
