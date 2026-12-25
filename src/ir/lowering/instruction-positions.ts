// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9194) Hands the place of an IR instruction to the code emitted for it. Only a compile that wants a source map
// records places with a file (`lowering-trace.ts`); without one nothing is copied.

import { atPosition, type Positioned } from "../../wasm/model/instructions.js";
import type { IrSiteId } from "../core/nodes.js";

/** How much a sink holds, for {@link placeEmitted}. A sink that is no array holds no positioned code. */
export const emittedCount = (sink: unknown): number => (Array.isArray(sink) ? sink.length : 0);

/** Gives what `sink` took since it held `from` instructions the place `site`; an operand's code keeps its own. */
export function placeEmitted(sink: unknown, from: number, site: IrSiteId | undefined): void {
  if (site?.file === undefined || !Array.isArray(sink)) return;
  const position = { file: site.file, line: site.line - 1, column: site.column };
  for (let index = from; index < sink.length; index++) sink[index] = atPosition(sink[index] as Positioned, position);
}
