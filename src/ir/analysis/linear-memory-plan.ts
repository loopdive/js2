// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Target-neutral linear-memory planning (#3298).
//
// This module is the middle-end authority for allocation class, record/vector/
// string layout, pointer maps, lifetime, roots, safepoints, barriers, and
// relocatable static-storage requirements. It deliberately contains no Wasm
// instructions or module indices, Porffor representation values, renderer
// records, concrete runtime symbol names, or artifact fragments.

import {
  linearScalarStorageKey,
  linearVectorLayoutIdForElementKey,
} from "../../shared/contracts/linear-memory-layout.js";
export {
  LINEAR_POINTER_BYTES,
  LINEAR_RECORD_TAG_OFFSET,
  LINEAR_RECORD_PAYLOAD_SIZE_OFFSET,
  LINEAR_ARRAY_FORWARDING,
  linearStringLayoutId,
} from "../../shared/contracts/linear-memory-layout.js";
import type { LinearStringLayoutPlan } from "../../shared/contracts/linear-memory-layout.js";
export type { LinearStringLayoutPlan } from "../../shared/contracts/linear-memory-layout.js";

import { type AllocKind, type AllocSiteId, type IrClassShape, type IrObjectShape, type IrType } from "../nodes.js";
import { irFnctorShapeKey } from "../type-key.js";
import type {
  LinearStorageKind,
  LinearLayoutBase,
  LinearRecordLayoutPlan,
  LinearVectorLayoutPlan,
  LinearAllocationSitePlan,
} from "./contracts/linear-memory-layout.js";
export type {
  LinearStorageKind,
  LinearAllocationClass,
  LinearSizePlan,
  LinearFieldPlan,
  LinearPointerMap,
  LinearRecordLayoutPlan,
  LinearVectorLayoutPlan,
  LinearRuntimeOperation,
  LinearRootPlan,
  LinearSafepointPlan,
  LinearBarrierPlan,
  LinearLifetime,
  LinearAllocationDecision,
  LinearAllocationSitePlan,
} from "./contracts/linear-memory-layout.js";
export const LINEAR_STACK_ARENA_BYTES = 64 * 1024;

export interface LinearOpaqueLayoutPlan extends LinearLayoutBase {
  readonly kind: "opaque";
  readonly allocationKind: AllocKind;
}

export type LinearLayoutPlan =
  | LinearRecordLayoutPlan
  | LinearVectorLayoutPlan
  | LinearStringLayoutPlan
  | LinearOpaqueLayoutPlan;

/** Relocatable bytes. The artifact adapter chooses the final address/order. */
export interface LinearDataSegmentPlan {
  readonly id: string;
  readonly alignment: number;
  readonly bytes: readonly number[];
}

/** Symbolic static storage. The artifact adapter chooses the global index. */
export interface LinearGlobalStoragePlan {
  readonly id: string;
  readonly allocationClass: "static";
  readonly storage: LinearStorageKind;
  readonly sizeBytes: number;
  readonly alignment: number;
  readonly containsPointer: boolean;
  readonly mutable: boolean;
  readonly initializer: "zero";
}

export interface LinearMemoryPlanSnapshot {
  readonly policy: string;
  readonly layouts: readonly LinearLayoutPlan[];
  readonly allocations: readonly LinearAllocationSitePlan[];
  readonly dataSegments: readonly LinearDataSegmentPlan[];
  readonly globals: readonly LinearGlobalStoragePlan[];
}

/** Immutable, indexed view over the serializable target-neutral plan. */
export class LinearMemoryPlan {
  readonly policy: string;
  readonly layouts: readonly LinearLayoutPlan[];
  readonly allocations: readonly LinearAllocationSitePlan[];
  readonly dataSegments: readonly LinearDataSegmentPlan[];
  readonly globals: readonly LinearGlobalStoragePlan[];

  private readonly layoutsById: ReadonlyMap<string, LinearLayoutPlan>;
  private readonly allocationsById: ReadonlyMap<number, LinearAllocationSitePlan>;
  private readonly dataSegmentsById: ReadonlyMap<string, LinearDataSegmentPlan>;
  private readonly globalsById: ReadonlyMap<string, LinearGlobalStoragePlan>;

  constructor(snapshot: LinearMemoryPlanSnapshot) {
    const frozen = freezePlanValue(snapshot);
    this.policy = frozen.policy;
    this.layouts = frozen.layouts;
    this.allocations = frozen.allocations;
    this.dataSegments = frozen.dataSegments;
    this.globals = frozen.globals;
    this.layoutsById = indexUnique(this.layouts, (layout) => layout.id, "layout");
    this.allocationsById = indexUnique(this.allocations, (allocation) => allocation.id as number, "allocation site");
    this.dataSegmentsById = indexUnique(this.dataSegments, (segment) => segment.id, "data segment");
    this.globalsById = indexUnique(this.globals, (global) => global.id, "global storage");

    for (const allocation of this.allocations) {
      if (!this.layoutsById.has(allocation.layoutId)) {
        throw new Error(
          `linear-memory allocation site ${allocation.id as number} references missing layout '${allocation.layoutId}'`,
        );
      }
      if (allocation.dataSegmentId !== undefined && !this.dataSegmentsById.has(allocation.dataSegmentId)) {
        throw new Error(
          `linear-memory allocation site ${allocation.id as number} references missing data segment '${allocation.dataSegmentId}'`,
        );
      }
    }
    Object.freeze(this);
  }

  layout(id: string): LinearLayoutPlan | undefined {
    return this.layoutsById.get(id);
  }

  requireLayout(id: string): LinearLayoutPlan {
    const layout = this.layout(id);
    if (!layout) throw new Error(`linear-memory plan has no layout '${id}'`);
    return layout;
  }

  allocation(id: AllocSiteId): LinearAllocationSitePlan | undefined {
    return this.allocationsById.get(id as number);
  }

  dataSegment(id: string): LinearDataSegmentPlan | undefined {
    return this.dataSegmentsById.get(id);
  }

  requireDataSegment(id: string): LinearDataSegmentPlan {
    const segment = this.dataSegment(id);
    if (!segment) throw new Error(`linear-memory plan has no data segment '${id}'`);
    return segment;
  }

  global(id: string): LinearGlobalStoragePlan | undefined {
    return this.globalsById.get(id);
  }

  layoutForObjectShape(shape: IrObjectShape): LinearRecordLayoutPlan | undefined {
    const layout = this.layout(linearObjectLayoutId(shape));
    return layout?.kind === "record" ? layout : undefined;
  }

  layoutForClassShape(shape: IrClassShape): LinearRecordLayoutPlan | undefined {
    const layout = this.layout(linearClassLayoutId(shape));
    return layout?.kind === "record" ? layout : undefined;
  }

  layoutForRefCell(inner: IrType): LinearRecordLayoutPlan | undefined {
    const layout = this.layout(linearRefCellLayoutId(inner));
    return layout?.kind === "record" ? layout : undefined;
  }

  layoutForVector(element: IrType): LinearVectorLayoutPlan | undefined {
    const layout = this.layout(linearVectorLayoutId(element));
    return layout?.kind === "vector" ? layout : undefined;
  }

  allocationsForLayout(layoutId: string): readonly LinearAllocationSitePlan[] {
    return this.allocations.filter((allocation) => allocation.layoutId === layoutId);
  }

  toJSON(): LinearMemoryPlanSnapshot {
    return Object.freeze({
      policy: this.policy,
      layouts: this.layouts,
      allocations: this.allocations,
      dataSegments: this.dataSegments,
      globals: this.globals,
    });
  }
}

/** Clone + freeze the plan's deliberately plain, serializable value graph. */
function freezePlanValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => freezePlanValue(item))) as T;
  }
  const clone: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) clone[key] = freezePlanValue(item);
  return Object.freeze(clone) as T;
}

function indexUnique<T, K>(values: readonly T[], keyOf: (value: T) => K, label: string): ReadonlyMap<K, T> {
  const indexed = new Map<K, T>();
  for (const value of values) {
    const key = keyOf(value);
    if (indexed.has(key)) throw new Error(`linear-memory plan has duplicate ${label} '${String(key)}'`);
    indexed.set(key, value);
  }
  return indexed;
}

export function linearObjectLayoutId(shape: IrObjectShape): string {
  return `record:object:${shape.fields.map((field) => `${JSON.stringify(field.name)}=${linearIrTypeKey(field.type)}`).join(";")}`;
}

export function linearClassLayoutId(shape: IrClassShape): string {
  return `record:class:${JSON.stringify(shape.classId)}`;
}

export function linearRefCellLayoutId(inner: IrType): string {
  return `record:refcell:${linearIrTypeKey(inner)}`;
}

export function linearVectorLayoutId(element: IrType): string {
  return linearVectorLayoutIdForElementKey(linearIrTypeKey(element));
}

export function linearStorageForIrType(type: IrType): LinearStorageKind {
  if (type.kind !== "val") return "pointer";
  switch (type.val.kind) {
    case "i8":
      return "i8";
    case "i16":
      return "i16";
    case "i32":
      return "i32";
    case "i64":
      return "i64";
    case "f32":
      return "f32";
    case "f64":
      return "f64";
    case "v128":
      return "bytes16";
    default:
      return "pointer";
  }
}

function linearIrTypeKey(type: IrType): string {
  switch (type.kind) {
    case "support-ref":
      throw new Error("linear-memory plan does not support compiler support references");
    case "val":
      return linearScalarStorageKey(linearStorageForIrType(type));
    case "string":
      return "string";
    case "vec":
      return `vec:${linearIrTypeKey(type.elementType)}${type.nullable ? "?" : ""}`;
    case "object":
      return `object:${shapeKey(type.shape)}`;
    case "class":
      return `class:${JSON.stringify(type.shape.classId)}`;
    case "closure":
      return `closure:(${type.signature.params.map(linearIrTypeKey).join(",")})->${type.signature.returnType === null ? "void" : linearIrTypeKey(type.signature.returnType)}`;
    case "callable":
      return `callable:(${type.signature.params.map(linearIrTypeKey).join(",")})->${type.signature.returnType === null ? "void" : linearIrTypeKey(type.signature.returnType)}`;
    case "extern":
      return `extern:${JSON.stringify(type.className)}`;
    case "union":
      return `union:${type.members.map(linearIrTypeKey).join("|")}`;
    case "boxed":
      return `boxed:${linearIrTypeKey(type.inner)}`;
    case "fnctor":
      return irFnctorShapeKey(type.shape);
    case "dynamic":
      return "dynamic";
  }
}

function shapeKey(shape: IrObjectShape): string {
  return shape.fields.map((field) => `${JSON.stringify(field.name)}=${linearIrTypeKey(field.type)}`).join(";");
}
