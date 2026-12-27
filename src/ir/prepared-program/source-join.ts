// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import type { IrProgramSourcePreparation } from "./program-source.js";

/** (#9504) Code of another source language, for which functions of the program keep a place. */
export interface SourceJoin {
  /** Adds the code to the lowered sources, before anything looks at the whole program. */
  join(sources: IrProgramSourcePreparation): IrProgramSourcePreparation;
  /** (#9609) Whether `join` gives the function another body, so that no second one may be made of this one. */
  replacesBody(fn: ts.Node): boolean;
}
