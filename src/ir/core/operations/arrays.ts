// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { READ, READ_I32, STORED, WRITE, type Operations } from "./operation.js";

type ArrayKind =
  | `vec.${"len" | "get" | "set" | "set_length" | "new_fixed"}`
  | `buffer.${"value" | "get" | "set" | "fill" | "copy" | "matches"}`
  | `memory.${"load" | "store" | "bulk" | "grow"}`;

/** Growable arrays, number buffers, and the memory that a program addresses itself. */
export const ARRAY_OPERATIONS: Operations<ArrayKind> = {
  "vec.len": { operands: { vec: READ }, reads: ["vector length"], backends: ["linear", "porffor"] },
  "vec.get": {
    operands: { vec: READ, index: READ_I32 },
    reads: ["vector elements"],
    backends: ["linear", "porffor"],
  },
  "vec.set": {
    operands: { vec: WRITE, index: READ_I32, newValue: STORED },
    result: "none",
    writes: ["vector elements"],
    backends: ["linear", "porffor"],
  },
  "vec.set_length": {
    operands: { vec: WRITE, length: READ_I32 },
    result: "none",
    writes: ["vector length"],
    backends: ["linear", "porffor"],
  },
  "vec.new_fixed": { operands: { elements: STORED }, creates: true, backends: ["linear", "porffor"] },

  "buffer.value": { operands: {}, backends: [] },
  "buffer.get": { operands: { index: READ_I32 }, reads: { buffer: "buffer" }, backends: [] },
  "buffer.set": {
    operands: { index: READ_I32, newValue: READ },
    result: "none",
    writes: { buffer: "buffer" },
    backends: [],
  },
  "buffer.fill": {
    operands: { index: READ_I32, value: READ, count: READ_I32 },
    result: "none",
    writes: { buffer: "buffer" },
    backends: [],
  },
  "buffer.copy": {
    operands: { index: READ_I32, sourceIndex: READ_I32, count: READ_I32 },
    result: "none",
    reads: { buffer: "source" },
    writes: { buffer: "buffer" },
    backends: [],
  },
  "buffer.matches": { operands: { index: READ_I32, value: READ_I32 }, reads: { buffer: "buffer" }, backends: [] },

  "memory.load": { operands: { address: READ_I32 }, reads: "addressed", backends: ["linear"] },
  "memory.store": {
    operands: { address: READ_I32, newValue: READ },
    result: "none",
    writes: "addressed",
    backends: ["linear"],
  },
  "memory.bulk": {
    operands: { address: READ_I32, source: READ_I32, length: READ_I32 },
    result: "none",
    reads: "copied",
    writes: "addressed",
    backends: ["linear"],
  },
  "memory.grow": {
    operands: { pages: READ_I32 },
    result: "i32",
    reads: "addressed",
    writes: "addressed",
    backends: ["linear"],
  },
};
