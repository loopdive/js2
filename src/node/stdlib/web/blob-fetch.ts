// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Fetch a Blob from the current Node loader, keeping its handle alive through revocation. */
import { fetchFailure, setBlobTransport } from "../../../stdlib/web/fetch.js";
import { fetchedResponse } from "../../../stdlib/web/response.js";
import { blobChunks, resolveNodeBlob } from "./node-blob.js";
import { ReadableStream } from "../../../stdlib/web/streams.js";

function blobRange(range: string, size: number): [number, number] {
  const parts = /^bytes[ \t]*=[ \t]*(\d*)[ \t]*-[ \t]*(\d*)$/.exec(range);
  // Node 24 compares the endpoints before expanding a missing end, so only 0- is open-ended.
  if (!parts || !(parts[1] || parts[2]) || Number(parts[1]) > Number(parts[2]))
    return fetchFailure("failed to fetch the data URL");
  const end = size - 1;
  if (!parts[1]) return [size - Number(parts[2]), end];
  const start = Number(parts[1]);
  if (start >= size) return fetchFailure("Range start is greater than the blob's size.");
  return [start, parts[2] ? Math.min(Number(parts[2]), end) : end];
}

setBlobTransport(async (request, url) => {
  if (url.search) fetchFailure("NetworkError when attempting to fetch resource.");
  const blob = resolveNodeBlob(url.href);
  if (request.method !== "GET" || !blob) return fetchFailure("invalid method");
  const range = request.headers.get("range");
  const headers: Record<string, string> = { "content-type": blob.type };
  let body = blob;
  if (range !== null) {
    const [start, end] = blobRange(range, blob.size);
    body = blob.slice(start, end + 1);
    headers["content-range"] = "bytes " + start + "-" + end + "/" + blob.size;
  }
  headers["content-length"] = String(body.size);
  const next = blobChunks(body);
  await Promise.resolve();
  request.signal.throwIfAborted();
  const stream = new ReadableStream({
    pull(controller) {
      request.signal.throwIfAborted();
      const chunk = next();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  return fetchedResponse(url.href, stream, {
    headers,
    status: range === null ? 200 : 206,
    statusText: range === null ? "OK" : "Partial Content",
  });
});
