// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { SOURCE_BINDING, sourceProvider } from "../src/shared/contracts/module-source.js";

const ABSTRACT = `class AbstractModuleSource {
  constructor() { throw new TypeError("AbstractModuleSource is no constructor"); }
  get [Symbol.toStringTag]() { return undefined; }
}`;

// INTERPRETING.md specifies a host-defined source module under this specifier.
// Supply a validated, empty WebAssembly module, with a single source identity per graph.
const PROVIDER = sourceProvider("<module source>");
const BYTES = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

export function moduleSourceHarness(hasProvider: boolean, module: boolean): string {
  if (!hasProvider || !module) return `$262.AbstractModuleSource = ${ABSTRACT};\n`;
  return `import { AbstractModuleSource as __js2SourceBase } from "${PROVIDER}";
$262.AbstractModuleSource = __js2SourceBase;
`;
}

export function supplyModuleSource(files: Record<string, string>, module: boolean): void {
  if (!WebAssembly.validate(BYTES)) throw new Error("Invalid WebAssembly source module");
  const base = module ? `export ${ABSTRACT}` : "const AbstractModuleSource = globalThis.$262.AbstractModuleSource;";
  files[`./${PROVIDER}`] = `${base}
class ModuleSource {
  #bytes = new Uint8Array([${BYTES.join(",")}]);
  get [Symbol.toStringTag]() { return "ModuleSource"; }
}
Object.setPrototypeOf(ModuleSource.prototype, AbstractModuleSource.prototype);
export const ${SOURCE_BINDING} = new ModuleSource();
`;
}
