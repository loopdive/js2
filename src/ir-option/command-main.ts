// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9157) The function a WASI command starts with once its modules have run. */
import type { MultiTypedAST } from "../checker/index.js";
import { ts } from "../ts-api.js";

/** Whether the entry exports a function `main` that takes and answers nothing, at once or in a promise. */
export function startsWithMain({ entryFile, checker }: MultiTypedAST): boolean {
  const module = checker.getSymbolAtLocation(entryFile);
  const main = module && checker.getExportsOfModule(module).find(({ name }) => name === "main");
  const [signature, ...overloads] = main ? checker.getTypeOfSymbol(main).getCallSignatures() : [];
  if (!signature || overloads.length > 0 || signature.parameters.length > 0) return false;
  const answer = checker.getAwaitedType(signature.getReturnType());
  return answer !== undefined && (answer.flags & ts.TypeFlags.VoidLike) !== 0;
}
