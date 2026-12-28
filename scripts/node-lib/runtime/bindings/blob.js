// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's internal/blob has copied each view and encoded each string. A handle owns those private
// bytes or shares the handles of earlier Blobs. Even a slice of a very large composite takes O(1).
class Handle {
  #parts;
  #start;
  #length;
  constructor(parts, length, start) {
    this.#parts = parts;
    this.#length = length;
    this.#start = start;
  }

  slice(start, end) {
    return new Handle(this.#parts, end - start, (this.#start ?? 0) + start);
  }

  #cursor(from, to, whole) {
    const start = this.#start ?? 0;
    // An unsliced Blob still checks empty files for changes. A slice includes only overlapping bytes.
    return {
      parts: this.#parts,
      index: 0,
      from: start + from,
      to: start + to,
      whole: whole && this.#start === undefined,
    };
  }

  getReader() {
    // Each cursor walks a range relative to its next part. Descend only into overlapping ranges.
    const stack = [this.#cursor(0, this.#length, true)];
    return {
      // The readers here never return STATUS_BLOCK, so there is no deferred wakeup to register.
      setWakeup() {},
      pull(callback) {
        while (stack.length > 0) {
          const cursor = stack[stack.length - 1];
          const part = cursor.parts[cursor.index];
          if (part === undefined || (!cursor.whole && cursor.to <= 0)) {
            stack.pop();
            continue;
          }
          const length = part instanceof Handle ? part.#length : part.length;
          const from = Math.max(0, cursor.from);
          const to = Math.min(length, cursor.to);
          if (part instanceof FilePart && (from < to || (cursor.whole && length === 0))) {
            const bytes = part.read(from, Math.min(to, from + 65536));
            if (bytes === undefined) return callback(-1);
            if (bytes.byteLength > 0) {
              cursor.from = from + bytes.byteLength;
              return callback(1, bytes);
            }
          }
          cursor.index++;
          cursor.from -= length;
          cursor.to -= length;
          if (part instanceof Handle && (cursor.whole || from < to)) stack.push(part.#cursor(from, to, cursor.whole));
          else if (from >= to) continue;
          else return callback(1, new Uint8Array(part.subarray(from, to)).buffer);
        }
        callback(0);
      },
    };
  }
}

// Use the same file operations in the private filesystem and on WASI. A read owns the descriptor
// only while it copies the requested range, including when a stream gets cancelled between pulls.
class FilePart {
  constructor(path) {
    const { statSync } = requireBuiltin("fs");
    this.path = typeof path === "string" ? path : new Uint8Array(path);
    this.stat = statSync(path);
    this.length = this.stat.size;
  }

  read(from, to) {
    const { openSync, fstatSync, readSync, closeSync } = requireBuiltin("fs");
    try {
      const fd = openSync(this.path, "r");
      try {
        const { dev, ino, size, mtimeMs } = fstatSync(fd);
        if (dev !== this.stat.dev || ino !== this.stat.ino || size !== this.length || mtimeMs !== this.stat.mtimeMs)
          return undefined;
        const buffer = new Uint8Array(to - from);
        const count = readSync(fd, buffer, 0, buffer.length, from);
        if (count === 0 && buffer.length !== 0) return undefined;
        return count === buffer.length ? buffer.buffer : buffer.buffer.slice(0, count);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      // Node converts the reader's error status to a NotReadableError.
      if (error.code === undefined) throw error;
      return undefined;
    }
  }
}

module.exports.createBlob = (parts, length) => new Handle(parts, length);
module.exports.createBlobFromFilePath = (path) => {
  const part = new FilePart(path);
  return [new Handle([part], part.length), part.length];
};
module.exports.concat = (buffers) => {
  // A reader has already copied its bytes, so a single chunk can go straight to the caller.
  if (buffers.length === 1) return buffers[0];
  const result = new Uint8Array(buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0));
  let offset = 0;
  for (const buffer of buffers) {
    result.set(new Uint8Array(buffer), offset);
    offset += buffer.byteLength;
  }
  return result.buffer;
};

// The registry belongs to this instance of Node's loader. Node supplies the UUID and the URL parser.
const objects = new Map();
module.exports.storeDataObject = (id, handle, length, type) => objects.set(id, [handle, length, type]);
module.exports.getDataObject = (id) => objects.get(id);
module.exports.revokeObjectURL = (text) => {
  const { URL } = requireBuiltin("internal/url");
  // Like Blob::RevokeObjectURL, take the id after the only colon in the parsed pathname.
  const parts = URL.parse(text)?.pathname.split(":");
  if (parts?.length === 2) objects.delete(parts[1]);
};
