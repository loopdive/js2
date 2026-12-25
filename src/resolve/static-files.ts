// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Relative imports of files that are no script: JSON, which becomes a module here, and Python (#9504). */
import * as path from "path";
import { isPythonFile } from "../compiler/python-specifiers.js";
import type { ModuleResolutionDiagnostic } from "../resolve.js";

const STATIC_FILE = /^\.\.?\/.*\.(json|py)$/;

export interface StaticFileHost {
  readonly diagnostics: ModuleResolutionDiagnostic[];
  canonicalize(filePath: string): string;
  /** Throws for a file that is not there. */
  read(filePath: string): string;
}

export const isStaticFile = (specifier: string): boolean => STATIC_FILE.test(specifier);

export class StaticFiles {
  private readonly jsonSources = new Map<string, string>();

  constructor(private readonly host: StaticFileHost) {}

  /** The file that `specifier` names; null and a diagnostic if it is missing or no JSON. */
  resolve(specifier: string, containingFile: string): string | null {
    const filePath = this.host.canonicalize(path.resolve(path.dirname(containingFile), specifier));
    const isPython = isPythonFile(filePath);
    const fail = (what: string): null => {
      const message = `${isPython ? "Python import" : "Static JSON require"} '${specifier}' from '${containingFile}' ${what}`;
      this.host.diagnostics.push({ message, file: containingFile, line: 1, column: 1, severity: "error" });
      return null;
    };
    let raw: string;
    try {
      raw = this.host.read(filePath);
    } catch {
      return fail(`could not read '${filePath}': file not found`);
    }
    if (isPython) return filePath;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      return fail(`could not parse '${filePath}': ${error instanceof Error ? error.message : String(error)}`);
    }
    const binding = `__js2wasm_json_module_value_${this.jsonSources.size}`;
    this.jsonSources.set(filePath, `const ${binding} = ${JSON.stringify(value)};\nexport default ${binding};\n`);
    return filePath;
  }

  /** The JavaScript module for a JSON file. */
  jsonSource(filePath: string): string | undefined {
    return this.jsonSources.get(filePath);
  }
}
