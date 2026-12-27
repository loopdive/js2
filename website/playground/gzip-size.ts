// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** `null` in a browser that cannot compress. */
export async function gzipSize(data: Uint8Array): Promise<number | null> {
  if (typeof CompressionStream !== "function") return null;
  const compressed = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return (await new Response(compressed).arrayBuffer()).byteLength;
}
