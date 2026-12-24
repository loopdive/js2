// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A literal eval written into its caller where the program may replace the global `eval`. The call reads the global
 * once (§13.3.6.1): where it still holds the realm's `eval` the text runs, and otherwise the call is that of any other
 * function (step 6.a), with the call's own arguments. The realm's function is the value the global held before the
 * program's first statement.
 */
import { ts } from "../../ts-api.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const BUILT_IN = `${WRITTEN_NAME_PREFIX}eval`;
const CALLEE = `${WRITTEN_NAME_PREFIX}callee`;

/** `inlined`, or the call of what the global `eval` holds instead. */
export const guardedEvalCall = (call: ts.CallExpression, inlined: string): string =>
  `((${CALLEE}) => ${CALLEE} === ${BUILT_IN} ? ${inlined} : ${CALLEE}(${call.arguments
    .map((argument) => argument.getText())
    .join(", ")}))(eval)`;

/** What gives the script `file`, the first to run, the realm's `eval`, after its directives. */
export function builtInEvalCapture(file: ts.SourceFile): TextEdit {
  const first = file.statements.find(
    (statement) => !(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)),
  );
  return insertion(first?.getStart(file) ?? file.end, `const ${BUILT_IN} = eval; `);
}
