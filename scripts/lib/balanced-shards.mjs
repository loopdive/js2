// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** What a file without a recorded time is taken to cost: most test files run for a few seconds. */
const DEFAULT_SECONDS = 3;

/**
 * Split `files` into `total` shards of about equal running time: the longest file first, each onto the shard with the
 * least work so far. Every file lands in exactly one shard, and every shard computes the same split.
 */
export function balancedShards(files, total, seconds) {
  const cost = (file) => seconds[file] ?? DEFAULT_SECONDS;
  const shards = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  const longestFirst = [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  for (const file of longestFirst) {
    const lightest = shards.reduce((best, shard) => (shard.load < best.load ? shard : best));
    lightest.load += cost(file);
    lightest.files.push(file);
  }
  return shards.map((shard) => shard.files);
}
