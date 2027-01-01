// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isMemoryImage } from "./memory-image.js";
import { NativeUnsupportedError, type NativeModule, type Initializer } from "./decode-module.js";

// LLVM expands constant copies into loads and stores. Scheduling all of them in one block is costly for large images.
const RECORD = "{ ptr, ptr, i32, i32 }";

export function initializeData(module: NativeModule, address: (offset: Initializer) => string) {
  const segments = module.data.flatMap(({ memory, offset, bytes: { length } }, i) => {
    if (!offset) return [];
    const at = BigInt.asUintN(32, BigInt(address(offset)));
    if (at + BigInt(length) > BigInt(module.memories[memory]!.min) * 65536n)
      throw new NativeUnsupportedError("a data segment outside its memory");
    return length ? [{ i, memory, at, length }] : [];
  });
  if (segments.length <= 8)
    return {
      declarations: [],
      copies: segments.flatMap(({ i, memory, at, length }) => [
        `  %base${i} = load ptr, ptr @memory${memory}`,
        `  %at${i} = getelementptr i8, ptr %base${i}, i64 ${at}`,
        !module.memories[memory]!.shared && isMemoryImage(length)
          ? `  call void @js2_memory_image(ptr %at${i}, ptr @data${i}, i64 ${length})`
          : `  call void @llvm.memcpy.p0.p0.i64(ptr %at${i}, ptr @data${i}, i64 ${length}, i1 false)`,
      ]),
    };

  // Overlapping segments must be copied in declaration order, even across memories.
  const entries = segments.map(
    ({ i, memory, at, length }) => `${RECORD} { ptr @memory${memory}, ptr @data${i}, i32 ${at}, i32 ${length} }`,
  );
  return {
    declarations: [`@segments = private constant [${entries.length} x ${RECORD}] [\n${entries.join(",\n")}\n]`],
    copies: [
      "entry:",
      "  br label %copy",
      "copy:",
      "  %i = phi i64 [0, %entry], [%next, %copy]",
      `  %slot = getelementptr ${RECORD}, ptr @segments, i64 %i`,
      `  %segment = load ${RECORD}, ptr %slot`,
      `  %memory = extractvalue ${RECORD} %segment, 0`,
      `  %source = extractvalue ${RECORD} %segment, 1`,
      `  %offset = extractvalue ${RECORD} %segment, 2`,
      `  %size = extractvalue ${RECORD} %segment, 3`,
      "  %base = load ptr, ptr %memory",
      "  %address = zext i32 %offset to i64",
      "  %dest = getelementptr i8, ptr %base, i64 %address",
      "  %length = zext i32 %size to i64",
      "  call void @llvm.memcpy.p0.p0.i64(ptr %dest, ptr %source, i64 %length, i1 false)",
      "  %next = add i64 %i, 1",
      `  %done = icmp eq i64 %next, ${entries.length}`,
      "  br i1 %done, label %finished, label %copy",
      "finished:",
    ],
  };
}
