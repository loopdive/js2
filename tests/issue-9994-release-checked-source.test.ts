// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, describe, expect, it, vi } from "vitest";
import * as compiler from "../src/compiler.js";
import { FILES_ON_IMAGE, NODE_IMAGE, NODE_LIBRARY, NODE_ON_IMAGE } from "../src/compiler/node-image.js";
import { failResult } from "../src/compiler/output.js";
import * as store from "../src/ir-option/compiled-library-store.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { JOBS_EXPORTS } from "../src/value-bridge-handles.js";
import { compile } from "../src/index.js";
import * as images from "../src/ir-option/on-stored-image.js";
import * as prepared from "../src/test262/test262-prepared-entry.js";

describe("IR checker handoff", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the original warning locations and independent results across one shared preparation", async () => {
    const image = vi.spyOn(images, "compileOnStoredImage");
    const prepare = vi.spyOn(prepared, "compileMulti");
    const optimize = vi.spyOn(compiler, "applyOptimize");
    const result = await compile(
      "\n  export const answer: number = 42; let text = ''; for (const word of ['a','b']) text += word.toUpperCase(); if (text !== 'AB') throw new Error(text);",
      {
        fileName: "entry.ts",
        ir: true,
        target: "standalone",
        hostBridge: "off",
        besideLinear: true,
        optimize: false,
        wasmBranchProfile: { schema: "wasmgc-branch-hints-v1", functions: [] },
      },
    );

    expect(result.success).toBe(true);
    expect(result.linear?.success).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(1);
    // Inspect the data passed across the boundary without depending on GC scheduling.
    expect(image.mock.calls[0]?.[0]).toBe("entry.ts");
    expect(optimize.mock.calls.map(([, , anchor]) => anchor)).toEqual([
      { line: 2, column: 3 },
      { line: 2, column: 3 },
    ]);

    // The checker points to the binding. The optimizer points to the start of the statement.
    expect(result.errors).toMatchObject([
      {
        severity: "warning",
        message: expect.stringContaining("does not export 'answer'"),
        file: "entry.ts",
        line: 2,
        column: 16,
      },
      {
        severity: "warning",
        message: expect.stringContaining("branch profile was not applied"),
        line: 2,
        column: 3,
      },
    ]);
    expect(result.linear!.errors).toEqual(result.errors);
    for (const [index, warning] of result.errors.entries()) expect(result.linear!.errors[index]).not.toBe(warning);
  }, 60_000);

  it("keeps the Node image separate from a retry on the program's own sources", async () => {
    vi.spyOn(store, "hasLibraryStore").mockReturnValue(true);
    const lookup = vi.spyOn(store, "storedLibrary").mockReturnValue({
      prefix: { types: [], internedSignatures: [], resources: [], declaredFuncRefs: [] },
      module: new Uint8Array(),
      links: { functions: [], globals: [], brought: [] },
    });
    const image = vi.spyOn(images, "compileOnStoredImage");
    // Exercise the real checker, library selection and retry. Stop at Prepared instead of building a Node library.
    const rejected = failResult([{ message: "unsupported on the image", severity: "error", line: 1, column: 1 }]);
    const prepare = vi.spyOn(prepared, "compileMulti").mockResolvedValue(rejected);
    await compile('import { sep } from "node:path"; console.log(sep);', {
      ir: true,
      fileName: "entry.ts",
      target: "standalone",
      optimize: false,
    });

    expect(image.mock.calls[0]?.slice(0, 2)).toEqual(["entry.ts", NODE_LIBRARY]);
    expect(lookup).toHaveBeenCalledWith(NODE_LIBRARY);
    expect(prepare).toHaveBeenCalledTimes(2);
    const [files, entry, onImage] = prepare.mock.calls[0]!;
    const [retry, again, plain] = prepare.mock.calls[1]!;
    expect(again).toBe(entry);
    expect(files[LIBRARY_FILE]).toBe(FILES_ON_IMAGE[LIBRARY_FILE]);
    expect(retry[LIBRARY_FILE]).toBeTruthy();
    expect(retry[LIBRARY_FILE]).not.toBe(files[LIBRARY_FILE]);
    expect(files[entry]).toBe(retry[entry]! + JOBS_EXPORTS);
    expect(onImage?.needsImage).toBe(true);
    expect(onImage?.libraryImages?.[0]?.source).toBe(NODE_IMAGE);
    expect(onImage?.realmLibraries).toEqual([NODE_ON_IMAGE]);
    expect(plain?.needsImage).toBeUndefined();
    expect(plain?.libraryImages).toBeUndefined();
    expect(plain?.realmLibraries).toBeUndefined();
  }, 60_000);

  it("returns syntax errors before selecting an image or preparing the program", async () => {
    const image = vi.spyOn(images, "compileOnStoredImage");
    const prepare = vi.spyOn(prepared, "compileMulti");
    const result = await compile("export const bad: number = ;", { ir: true, fileName: "bad.ts" });

    expect(result.success).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ severity: "error", file: "bad.ts", line: 1 }));
    expect(image).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
});
