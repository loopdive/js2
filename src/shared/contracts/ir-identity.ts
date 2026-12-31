// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { CompilerSourceProducer } from "./source-origin.js";

declare const irSourceIdBrand: unique symbol;
declare const irUnitIdBrand: unique symbol;
declare const irClassIdBrand: unique symbol;
declare const irBindingIdBrand: unique symbol;

/** Canonical, program-relative identity for one compiler input source. */
export type IrSourceId = string & { readonly [irSourceIdBrand]: "IrSourceId" };
/** Canonical identity for one executable source or synthetic unit. */
export type IrUnitId = string & { readonly [irUnitIdBrand]: "IrUnitId" };
/** Canonical identity for one class declaration or expression. */
export type IrClassId = string & { readonly [irClassIdBrand]: "IrClassId" };
/** Canonical identity for one program ABI intention. */
export type IrBindingId = string & { readonly [irBindingIdBrand]: "IrBindingId" };

export type IrLexicalOwnerId = IrUnitId | IrClassId;
/** Structural function identity plus its temporary compatibility/reference label. */
export interface IrFunctionIdentity {
  readonly unitId: IrUnitId;
  readonly name: string;
  /** Retained lifted-artifact provenance; absent on ordinary terminal bodies. */
  readonly parentId?: IrUnitId;
  readonly role?: IrSyntheticUnitRole;
  readonly ordinal?: number;
  /** An original nested source body must carry the complete lifted provenance. */
  readonly sourceUnit?: true;
}

export interface IrLiftedFunctionArtifactIdentity extends IrFunctionIdentity {
  readonly parentId: IrUnitId;
  readonly role: IrLiftedBodyRole;
  readonly ordinal: number;
  /** Present when the lifted artifact is an inventoried source body, not a pass-created unit. */
  readonly sourceUnit?: true;
}

/** Exact lowering-side provenance for an inventoried nested source body. */
export interface IrLiftedSourceUnitProvenance {
  readonly id: IrUnitId;
  readonly parentId: IrUnitId;
  readonly role: "lifted-closure";
  readonly ordinal: number;
  readonly sourceUnit: true;
}

/** (#9117) `sealed-body`: the body of one function where a helper makes several with the same text. */
export type IrLiftedBodyRole = "lifted-closure" | "sealed-body";

/** Closed role families for compiler/pass-created executable units. */
export type IrSyntheticUnitRole =
  | `compiler-unit:${CompilerSourceProducer}:${string}`
  | `stdlib-selfhost:${string}`
  | "runtime-support:number-format-radix"
  | "runtime-support:property-read-base"
  | "runtime-support:stack-overflow"
  /** (#9504) Code of another source language that a source imports. */
  | `imported-source:${string}`
  | "ir-async-state"
  | IrLiftedBodyRole
  | "loop-passes"
  | "monomorphization-clone"
  | "parameter-guess"
  | "string-length"
  | "string-tail"
  | "fixed-extras";
export interface CreateDerivedIrUnitIdInput {
  readonly parentId: IrSourceId | IrLexicalOwnerId;
  readonly role: IrSyntheticUnitRole;
  readonly ordinal: number;
}

export interface CreateIrBindingIdInput {
  readonly ownerId: IrSourceId | IrUnitId | IrClassId;
  readonly domain: "callable" | "global" | "type" | "export" | "class" | "support";
  readonly role: string;
  readonly ordinal?: number;
}
