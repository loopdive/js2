// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A `Function` call whose arguments are no constants, as code that converts them (§20.2.1.1.1 steps 8-10) and then calls
 * `Function` with the constant texts they are expected to be. Other texts reach `Function` as a value, which has no
 * source for them.
 *
 * The expected texts are guesses (`guessed-texts.ts`). The written code compares the converted
 * arguments with them, so a wrong one costs nothing.
 */
import { constantTexts } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import { whereExpected } from "./expected-texts.js";
import { callOfFunction, uncallableFunction } from "./function-at-script-start.js";
import { guessedTexts } from "./guessed-texts.js";
import { argumentTexts, rejectsFunctionTexts } from "./function-site-texts.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const CALLEE = `${WRITTEN_NAME_PREFIX}function`;

/** Undefined where `site` is no such call of the built-in `Function`. */
export function convertedFunctionCall(
  site: ts.CallExpression | ts.NewExpression,
  isBuiltin: (name: ts.Identifier) => boolean,
  make: (texts: readonly string[]) => string | undefined,
): string | undefined {
  const passed = site.arguments ?? [];
  if (!isBuiltInFunction(site.expression, isBuiltin) || passed.some(ts.isSpreadElement)) return undefined;
  const constants = constantTexts(passed) ?? argumentTexts(site, true);
  if (constants) return make(constants) ?? callOfFunction(constants);
  const names = (of: string) => passed.map((_, index) => `${WRITTEN_NAME_PREFIX}${of}_${index}`);
  const [values, texts] = [names("value"), names("converted")];
  const expected = whereExpected(guessedTexts(passed, site), {
    is: (guess) => texts.map((text, index) => `${text} === ${JSON.stringify(guess[index])}`).join(" && "),
    run: (guess) => make(guess) ?? uncallableFunction(guess),
    isRejected: rejectsFunctionTexts,
  });
  const otherwise = `((${CALLEE}) => ${CALLEE}(${texts.join(", ")}))(Function)`;
  const convert = `((${texts.join(", ")}) => ${expected}${otherwise})`;
  const converted = values.map((value) => `\`\${${value}}\``).join(", ");
  const given = passed.map((argument) => argument.getText()).join(", ");
  return `((${values.join(", ")}) => ${convert}(${converted}))(${given})`;
}
