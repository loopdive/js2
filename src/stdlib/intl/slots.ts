// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the internal slots of the Intl types, as in ../temporal/slots.ts: a map per type.
import { createSlotMap } from "../shared/intrinsics.js";
import type { LocaleId } from "./locale-id.js";

export interface LocaleSlots {
  readonly id: LocaleId;
  readonly tag: string;
}

export const localeSlots = createSlotMap<LocaleSlots>();

export interface SegmenterSlots {
  readonly locale: string;
  readonly granularity: string;
}

export const segmenterSlots = createSlotMap<SegmenterSlots>();
