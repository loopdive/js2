// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The files of Node's library that the compiler ships (`generated/node-files.ts`). */
import { FILES, MODULE_IDS, RUNTIME, STAND_INS } from "./generated/node-files.js";
import { LibraryFiles } from "./library-file.js";
import { wasiRuntime } from "../../wasi/node-library.js";

class ShippedLibrary extends LibraryFiles {
  /** `runtime` answers js2's part of Node by its name. */
  constructor(readonly runtime: LibraryFiles["runtime"]) {
    super();
  }

  protected text(id: string, standIn: boolean): string | undefined {
    return (standIn ? STAND_INS : FILES)[id];
  }

  bindingNames(): string[] {
    return Object.keys(RUNTIME).flatMap((name) =>
      name.startsWith("bindings/") ? [name.slice("bindings/".length)] : [],
    );
  }

  ids(): readonly string[] {
    return MODULE_IDS;
  }

  primordialsSource(): string {
    return FILES["internal/per_context/primordials"]!;
  }
}

const runtime = (name: string): string | undefined => RUNTIME[name];

export const SHIPPED_LIBRARY: LibraryFiles = new ShippedLibrary(runtime);
/** For a WASI command. */
export const WASI_LIBRARY: LibraryFiles = new ShippedLibrary(wasiRuntime(runtime));
