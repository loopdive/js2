// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The first address a program gives away: address zero is null, and the block of a host call's region follows it. */
export const FIRST_ADDRESS = 16;

/** Storage vocabulary independent of a machine instruction set. */
export type LinearStorageKind = "i8" | "i16" | "i32" | "i64" | "f32" | "f64" | "bytes16" | "pointer";

export type LinearSizePlan =
  | { readonly kind: "constant"; readonly bytes: number }
  | {
      readonly kind: "elements";
      readonly baseBytes: number;
      readonly strideBytes: number;
      readonly minimumElements: number;
    }
  | { readonly kind: "runtime"; readonly minimumBytes: number };

export interface LinearFieldPlan {
  readonly name: string;
  readonly offset: number;
  readonly storage: LinearStorageKind;
  /** Reserved bytes in the containing record, which can exceed storage width. */
  readonly slotBytes: number;
  readonly alignment: number;
  readonly containsPointer: boolean;
}

export type LinearPointerMap =
  | { readonly kind: "none" }
  | { readonly kind: "fixed"; readonly offsets: readonly number[] }
  | {
      readonly kind: "elements";
      readonly fixedOffsets: readonly number[];
      readonly elementsOffset: number;
      readonly elementStride: number;
      readonly elementsContainPointers: boolean;
    };

export interface LinearLayoutBase {
  /** Stable semantic identity; never a module/type-table index. */
  readonly id: string;
  readonly alignment: number;
  readonly size: LinearSizePlan;
  readonly pointerMap: LinearPointerMap;
}

export interface LinearRecordLayoutPlan extends LinearLayoutBase {
  readonly kind: "record";
  readonly headerBytes: number;
  readonly typeTagOffset: number;
  readonly payloadSizeOffset: number;
  readonly fields: readonly LinearFieldPlan[];
}

export interface LinearVectorLayoutPlan extends LinearLayoutBase {
  readonly kind: "vector";
  readonly lengthOffset: number;
  readonly capacityOffset: number;
  readonly elementsOffset: number;
  readonly elementStorage: LinearStorageKind;
  readonly elementStride: number;
  readonly minimumCapacity: number;
}

export interface LinearStringLayoutPlan extends LinearLayoutBase {
  readonly kind: "string";
  readonly payloadSizeOffset: number;
  readonly payloadPrefixBytes: number;
  readonly lengthOffset: number;
  readonly elementsOffset: number;
  readonly elementStorage: "i8" | "i16";
  readonly elementStride: 1 | 2;
}

/** JS2's current linear address width. Kept here rather than in an emitter. */
export const LINEAR_POINTER_BYTES = 4;

export const LINEAR_RECORD_TAG_OFFSET = 0;

export const LINEAR_RECORD_PAYLOAD_SIZE_OFFSET = 4;

/**
 * Shared forwarding-record representation for relocated linear arrays.
 *
 * A grown array rewrites its old record header to this tag plus the pointer
 * to the replacement record. Keep this contract beside the canonical linear
 * layout offsets so every artifact adapter and the direct linear runtime read
 * and write the same representation.
 */
export const LINEAR_ARRAY_FORWARDING = Object.freeze({
  tag: 0x06,
  tagOffset: LINEAR_RECORD_TAG_OFFSET,
  pointerOffset: LINEAR_RECORD_PAYLOAD_SIZE_OFFSET,
  pointerBytes: LINEAR_POINTER_BYTES,
});

export function linearStringLayoutId(): string {
  return "string:utf8-bytes-v1";
}

export function linearScalarStorageKey(storage: LinearStorageKind): string {
  return `scalar:${storage}`;
}

export function linearVectorLayoutIdForElementKey(elementKey: string): string {
  return `vector:${elementKey}`;
}
