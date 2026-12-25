// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Turns functions that only mark a place into imports.
 *
 * A Prepared program has no way to import a function. So the source declares a function that contains a number found
 * nowhere else, and this step replaces it.
 */

import { emitLinked, linkedExports } from "./emit.js";
import { layoutWithImports, type Placeholder } from "./layout.js";
import { parseObject } from "./reader.js";

export interface MarkedImport extends Omit<Placeholder, "function"> {
  /** The f64 constant in the body of the placeholder. */
  marker: number;
}

export function importMarkedFunctions(
  name: string,
  binary: Uint8Array,
  imports: readonly MarkedImport[],
  keep: (exportName: string) => boolean,
): Uint8Array {
  const parsed = parseObject(name, binary);
  const placeholders = imports.flatMap(({ marker, ...target }): Placeholder[] => {
    const bytes = Array.from(new Uint8Array(new Float64Array([marker]).buffer));
    const found = parsed.code.flatMap(({ body }, index) => (includesBytes(body, bytes) ? [index] : []));
    if (found.length > 1) throw new Error(`"${name}" has ${found.length} functions that stand for ${target.name}`);
    return found.map((index) => ({ function: index, ...target })); // none when nothing calls it
  });
  const layout = layoutWithImports(parsed, placeholders);
  return emitLinked(
    [parsed],
    layout,
    linkedExports([parsed], layout).filter(({ name: exported }) => keep(exported)),
  );
}

function includesBytes(body: Uint8Array, bytes: readonly number[]): boolean {
  for (let start = body.indexOf(bytes[0]!); start >= 0; start = body.indexOf(bytes[0]!, start + 1)) {
    if (bytes.every((byte, i) => body[start + i] === byte)) return true;
  }
  return false;
}
