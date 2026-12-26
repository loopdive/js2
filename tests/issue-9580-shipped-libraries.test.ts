// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9580) The command line takes a compiled library that ships with it before it asks the cache directory. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { openLibraryStore, shippedLibraryFile } from "../src/cli-library-store.js";

describe("the library store of the command line", () => {
  const directory = mkdtempSync(join(tmpdir(), "js2-shipped-"));
  afterAll(() => rmSync(directory, { recursive: true }));

  it("reads what ships beside the command line, and keeps the rest in the cache directory", () => {
    mkdirSync(join(directory, "libraries"));
    writeFileSync(join(directory, shippedLibraryFile("shipped")), brotliCompressSync(Buffer.from("compiled before")));
    const store = openLibraryStore(join(directory, "cache"), directory);
    expect(Buffer.from(store.read("shipped")!).toString()).toBe("compiled before");
    expect(store.read("other")).toBeUndefined();
    store.write("other", Buffer.from("compiled now"));
    expect(Buffer.from(store.read("other")!).toString()).toBe("compiled now");
  });
});
