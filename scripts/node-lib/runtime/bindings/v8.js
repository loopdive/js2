// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// What V8 tells of itself. Another engine may run the program, and none tells it these.
Object.assign(module.exports, {
  // Where Node's file finds each figure in the three lists.
  kTotalHeapSizeIndex: 0,
  kTotalHeapSizeExecutableIndex: 1,
  kTotalPhysicalSizeIndex: 2,
  kTotalAvailableSize: 3,
  kUsedHeapSizeIndex: 4,
  kHeapSizeLimitIndex: 5,
  kDoesZapGarbageIndex: 6,
  kMallocedMemoryIndex: 7,
  kPeakMallocedMemoryIndex: 8,
  kNumberOfNativeContextsIndex: 9,
  kNumberOfDetachedContextsIndex: 10,
  kTotalGlobalHandlesSizeIndex: 11,
  kUsedGlobalHandlesSizeIndex: 12,
  kExternalMemoryIndex: 13,

  kSpaceSizeIndex: 0,
  kSpaceUsedSizeIndex: 1,
  kSpaceAvailableSizeIndex: 2,
  kPhysicalSpaceSizeIndex: 3,

  kCodeAndMetadataSizeIndex: 0,
  kBytecodeAndMetadataSizeIndex: 1,
  kExternalScriptSourceSizeIndex: 2,
  kCPUProfilerMetaDataSizeIndex: 3,

  heapStatisticsBuffer: new Float64Array(14),
  heapSpaceStatisticsBuffer: new Float64Array(4),
  heapCodeStatisticsBuffer: new Float64Array(4),
  kHeapSpaces: [],
  detailLevel: { DETAILED: 0, BRIEF: 1 },
});
absent(module.exports, [
  "GCProfiler",
  "cachedDataVersionTag",
  "getCppHeapStatistics",
  "isStringOneByteRepresentation",
  "setFlagsFromString",
  "setHeapSnapshotNearHeapLimit",
  "startCpuProfile",
  "stopCpuProfile",
  "updateHeapCodeStatisticsBuffer",
  "updateHeapSpaceStatisticsBuffer",
  "updateHeapStatisticsBuffer",
]);
