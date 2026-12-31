// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Identities refer to the heap before relocation. Zero is a valid object number on the GC backend. */
export interface StartupRecords {
  objects(): Iterable<number>;
  type(object: number): number;
  key(index: number): number | undefined;
  reference(object: number, field: number): number | undefined;
  integer(object: number, field: number): number | undefined;
  elements(array: number): Iterable<number>;
}

/** Additional slots are references to existing cells, preceded by an optional i32 invalidation flag. */
export interface StartupExtension {
  readonly type: number;
  readonly offset: number;
  readonly cells: readonly (number | undefined)[];
}

export type StartupProjection = (records: StartupRecords) => ReadonlyMap<number, StartupExtension>;
