// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) The function store of the command line: individual large functions and pages of small answers.

import { createHash } from "node:crypto";
import { openCacheDirectory } from "./cli-cache-directory.js";
import type { FunctionStore } from "./ir/function-objects/function-stage.js";

export function openFunctionStore(cacheDir: string, commandLine?: string): FunctionStore {
  return openCacheDirectory(cacheDir, "functions", commandLine);
}

const PAGE_LIMIT = 256 * 1024;
const QUESTION_LIMIT = 16 * 1024;
const DIGEST = 32;

/** A page holds the answers whose question hashes start with one hex digit. Keep insertion order for eviction. */
class Page {
  readonly answers = new Map<string, Uint8Array>();
  size = 0;
  dirty = false;

  constructor(
    readonly key: Buffer,
    saved: Uint8Array | undefined,
  ) {
    if (!saved || saved.length <= DIGEST || saved.length > PAGE_LIMIT + DIGEST) return;
    const bytes = Buffer.from(saved.buffer, saved.byteOffset, saved.length);
    const data = bytes.subarray(DIGEST);
    if (!this.checksum(data).equals(bytes.subarray(0, DIGEST))) return;
    // Each record has a fixed-size question hash, a byte count and the answer itself.
    while (this.size < data.length) {
      const start = this.size + DIGEST + 4;
      if (start > data.length) break;
      const end = start + data.readUInt32LE(start - 4);
      if (end > data.length) break;
      this.answers.set(data.toString("hex", this.size, start - 4), data.subarray(start, end));
      this.size = end;
    }
  }

  private checksum(data: Uint8Array) {
    return createHash("sha256").update(this.key).update(data).digest();
  }

  put(hash: string, answer: Uint8Array) {
    const cost = DIGEST + 4 + answer.length;
    if (cost > PAGE_LIMIT) return;
    const drop = (key: string) => {
      this.size -= DIGEST + 4 + this.answers.get(key)!.length;
      this.answers.delete(key);
    };
    if (this.answers.has(hash)) drop(hash);
    while (this.size + cost > PAGE_LIMIT) drop(this.answers.keys().next().value!);
    this.answers.set(hash, Buffer.from(answer));
    this.size += cost;
    this.dirty = true;
  }

  save(store: FunctionStore) {
    if (!this.dirty) return;
    const bytes = Buffer.alloc(DIGEST + this.size);
    let at = DIGEST;
    for (const [hash, answer] of this.answers) {
      at += bytes.write(hash, at, DIGEST, "hex");
      at = bytes.writeUInt32LE(answer.length, at);
      bytes.set(answer, at);
      at += answer.length;
    }
    bytes.set(this.checksum(bytes.subarray(DIGEST)));
    store.write(this.key, bytes);
    this.dirty = false;
  }
}

/** A CLI build can produce thousands of tiny answers. Read and replace at most sixteen pages per build.
 * A concurrent writer may evict answers, never substitute another function's answer. Large bodies stay separate. */
export function batchFunctionStore(store: FunctionStore) {
  const pages = new Map<string, Page>();
  function page(hash: string) {
    const digit = hash[0]!;
    let found = pages.get(digit);
    if (!found) {
      const key = Buffer.from(`page:${digit}`);
      pages.set(digit, (found = new Page(key, store.read(key))));
    }
    return found;
  }
  const hashOf = (question: Uint8Array) => createHash("sha256").update(question).digest("hex");
  return {
    read(question: Uint8Array) {
      if (question.length > QUESTION_LIMIT) return store.read(question);
      const hash = hashOf(question);
      const saved = page(hash).answers.get(hash);
      return saved && Buffer.from(saved);
    },
    write(question: Uint8Array, answer: Uint8Array) {
      if (question.length > QUESTION_LIMIT) return store.write(question, answer);
      const hash = hashOf(question);
      page(hash).put(hash, answer);
    },
    flush() {
      for (const group of pages.values()) group.save(store);
    },
  };
}
