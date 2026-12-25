// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The files of Node's library that the compiler ships (`generated/node-files.ts`). */
import { FILES, MODULE_IDS, RUNTIME, STAND_INS } from "./generated/node-files.js";
import { LibraryFiles } from "./library-file.js";

class ShippedLibrary extends LibraryFiles {
  protected text(id: string, standIn: boolean): string | undefined {
    return (standIn ? STAND_INS : FILES)[id];
  }

  runtime(name: string): string | undefined {
    return RUNTIME[name];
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

export const SHIPPED_LIBRARY: LibraryFiles = new ShippedLibrary();
