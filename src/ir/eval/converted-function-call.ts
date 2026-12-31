// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A `Function` call whose arguments are no constants, as code that converts them (§20.2.1.1.1 steps 8-10) and then calls
 * `Function` with the constant texts they are expected to be. Other texts reach `Function` as a value, which has no
 * source for them.
 *
 * The expected texts are guesses (`reached-texts.ts`). The written code compares the converted
 * arguments with them, so a wrong one costs nothing.
 */
import { constantTexts } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import type { EvalRewrite } from "./eval-rewrite.js";
import { bodyWithExpected, whereExpected } from "./expected-texts.js";
import { functionOfGuess, functionOfTexts } from "./function-at-script-start.js";
import type { FunctionKeyword } from "./function-kinds.js";
import { argumentTexts, type FunctionSite, rejectsFunctionTexts } from "./function-site-texts.js";
import { thrownSyntaxError } from "./invalid-text.js";
import { reachedTexts } from "./reached-texts.js";
import { WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

const CALLEE = `${WRITTEN_NAME_PREFIX}function`;
const TEXT = `${WRITTEN_NAME_PREFIX}converted`;

/** Undefined where `site` is no such call of the built-in `Function`. */
export function convertedFunctionCall(site: FunctionSite, rewrite: EvalRewrite): string | undefined {
  const passed = site.arguments ?? [];
  if (!isBuiltInFunction(site.expression, rewrite.facts.isBuiltin)) return undefined;
  const constants = constantTexts(passed) ?? argumentTexts(site, true);
  if (!constants) return withConvertedArguments(site, "function", functionOfGuess, "Function", rewrite);
  const isRejected = rejectsFunctionTexts(constants, "function", rewrite.facts.isValidScript);
  return (isRejected ? thrownSyntaxError(rewrite) : undefined) ?? functionOfTexts(constants, rewrite);
}

/**
 * Code that converts the arguments of `site` and compares them with the texts that were seen to reach it, whose functions
 * start with `keyword` and are what `run` makes; other ones reach the function `callee`. Of spread arguments it converts
 * only a list as long as one seen. Undefined where none was seen of those.
 */
export function withConvertedArguments(
  site: FunctionSite,
  keyword: FunctionKeyword,
  run: (texts: readonly string[], rewrite: EvalRewrite) => string | undefined,
  callee: string,
  rewrite: EvalRewrite,
): string | undefined {
  const passed = site.arguments ?? [];
  const seen = reachedTexts(site).texts;
  const given = passed.map((argument) => argument.getText()).join(", ");
  const converting = (values: readonly string[]): string => {
    const texts = values.map((_, index) => `${TEXT}_${index}`);
    const known = whereExpected(
      seen.filter(({ length }) => length === values.length),
      {
        is: (pieces) => texts.map((text, index) => `${text} === ${JSON.stringify(pieces[index])}`).join(" && "),
        run: (pieces) => run(pieces, rewrite),
        isRejected: (pieces) => rejectsFunctionTexts(pieces, keyword, rewrite.facts.isValidScript),
        throws: () => thrownSyntaxError(rewrite),
        keyOf: (pieces) => pieces.at(-1) ?? "",
        isBefore: (key) => `${texts.at(-1)} < ${JSON.stringify(key)}`,
      },
    );
    const converted = values.map((value) => `\`\${${value}}\``).join(", ");
    return `((${texts.join(", ")}) => ${bodyWithExpected(known, otherwise(callee, texts.join(", ")))})(${converted})`;
  };
  if (!passed.some(ts.isSpreadElement)) {
    const values = passed.map((_, index) => `${WRITTEN_VALUE}_${index}`);
    return `((${values.join(", ")}) => ${converting(values)})(${given})`;
  }
  const lengths = [...new Set(seen.map(({ length }) => length))].filter((length) => length > 0);
  if (lengths.length === 0) return undefined;
  const arms = lengths.map((length) => {
    const values = Array.from({ length }, (_, index) => `${WRITTEN_VALUE}[${index}]`);
    return `${WRITTEN_VALUE}.length === ${length} ? ${converting(values)} : `;
  });
  return `((${WRITTEN_VALUE}) => ${arms.join("")}${otherwise(callee, `...${WRITTEN_VALUE}`)})([${given}])`;
}

/** The call of the function `callee` with arguments no text was seen for. */
const otherwise = (callee: string, args: string): string => `((${CALLEE}) => ${CALLEE}(${args}))(${callee})`;

/** Whether `site` is the call that {@link convertedFunctionCall} wrote for a guess. */
export const isGuessedTextCall = (site: ts.Node): boolean =>
  ts.findAncestor(site, ts.isIfStatement)?.expression.getText().startsWith(TEXT) === true;
