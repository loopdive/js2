// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8552) The operations on an array index: each contract takes an integer index as a Number, and answers what its
 * general contract answers for the index's text as the property key.
 */
export const INDEX_OPERATIONS = {
  get: { contract: "js.object.get-index", general: "js.object.get" },
  has: { contract: "js.object.has-index", general: "js.object.has" },
  set: { contract: "js.object.set-index", general: "js.object.set" },
  create: { contract: "js.object.create-index", general: "js.object.define-data" },
  delete: { contract: "js.object.delete-index", general: "js.object.delete" },
} as const;
export type IndexOperation = keyof typeof INDEX_OPERATIONS;

const CONTRACTS: ReadonlySet<string> = new Set(Object.values(INDEX_OPERATIONS).map(({ contract }) => contract));
/** Whether `feature` takes an index where other contracts take a property key. */
export const takesIndex = (feature: string): boolean => CONTRACTS.has(feature);
