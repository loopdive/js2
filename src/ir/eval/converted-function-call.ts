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
import type { EvalRewrite } from "./eval-rewrite.js";
import { whereExpected } from "./expected-texts.js";
import { functionOfGuess, functionOfTexts } from "./function-at-script-start.js";
import { argumentTexts, rejectsFunctionTexts } from "./function-site-texts.js";
import { thrownSyntaxError } from "./invalid-text.js";
import { guessedTexts } from "./guessed-texts.js";
import { WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

const CALLEE = `${WRITTEN_NAME_PREFIX}function`;
const TEXT = `${WRITTEN_NAME_PREFIX}converted`;

/** Undefined where `site` is no such call of the built-in `Function`. */
export function convertedFunctionCall(
  site: ts.CallExpression | ts.NewExpression,
  rewrite: EvalRewrite,
): string | undefined {
  const passed = site.arguments ?? [];
  if (!isBuiltInFunction(site.expression, rewrite.facts.isBuiltin) || passed.some(ts.isSpreadElement)) return undefined;
  const constants = constantTexts(passed) ?? argumentTexts(site, true);
  const isRejected = (made: readonly string[]) => rejectsFunctionTexts(made, rewrite.facts.isValidScript);
  const throws = () => thrownSyntaxError(rewrite);
  if (constants) return (isRejected(constants) ? throws() : undefined) ?? functionOfTexts(constants, rewrite);
  const numbered = (name: string) => passed.map((_, index) => `${name}_${index}`);
  const [values, texts] = [numbered(WRITTEN_VALUE), numbered(TEXT)];
  const expected = whereExpected(guessedTexts(passed, site), {
    is: (guess) => texts.map((text, index) => `${text} === ${JSON.stringify(guess[index])}`).join(" && "),
    run: (guess) => functionOfGuess(guess, rewrite),
    isRejected,
    throws,
  });
  const otherwise = `((${CALLEE}) => ${CALLEE}(${texts.join(", ")}))(Function)`;
  const convert = `((${texts.join(", ")}) => ${expected}${otherwise})`;
  const converted = values.map((value) => `\`\${${value}}\``).join(", ");
  const given = passed.map((argument) => argument.getText()).join(", ");
  return `((${values.join(", ")}) => ${convert}(${converted}))(${given})`;
}

/** Whether `site` is the call that {@link convertedFunctionCall} wrote for a guess. */
export const isGuessedTextCall = (site: ts.Node): boolean =>
  ts.findAncestor(site, ts.isConditionalExpression)?.condition.getText().startsWith(TEXT) === true;
