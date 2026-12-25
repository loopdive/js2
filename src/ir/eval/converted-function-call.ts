// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A `Function` call whose arguments are no constants, as code that converts them (§20.2.1.1.1 steps 8-10) and then calls
 * `Function` with the constant texts they are expected to be. Other texts reach `Function` as a value, which has no
 * source for them.
 *
 * The expected texts are guesses (`known-function-texts.ts`, `guessed-texts.ts`). The written code compares the converted
 * arguments with them, so a wrong one costs nothing.
 */
import { constantTexts } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import { guessedTexts } from "./guessed-texts.js";
import { knownFunctionPieces } from "./known-function-texts.js";
import { argumentTexts } from "./function-site-texts.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const CALLEE = `${WRITTEN_NAME_PREFIX}function`;
const TEXT = `${WRITTEN_NAME_PREFIX}text`;

/** Undefined where `site` is no such call of the built-in `Function`. */
export function convertedFunctionCall(
  site: ts.CallExpression | ts.NewExpression,
  isBuiltin: (name: ts.Identifier) => boolean,
  make: (texts: readonly string[]) => string,
): string | undefined {
  const passed = site.arguments ?? [];
  if (!isBuiltInFunction(site.expression, isBuiltin) || passed.some(ts.isSpreadElement)) return undefined;
  const constants = constantTexts(passed) ?? argumentTexts(site, true);
  if (constants) return make(constants);
  const numbered = (name: string) => passed.map((_, index) => `${name}_${index}`);
  const [values, texts] = [numbered(`${WRITTEN_NAME_PREFIX}value`), numbered(TEXT)];
  const areTexts = (expected: readonly string[]) =>
    texts.map((text, index) => `${text} === ${JSON.stringify(expected[index])}`).join(" && ");
  const guess = guessedTexts(passed, site);
  const known = knownFunctionPieces(site).map((expected) => `if (${areTexts(expected)}) return ${make(expected)};\n`);
  const guessed = guess ? `${areTexts(guess)} ? ${make(guess)} : ` : "";
  const otherwise = `${guessed}((${CALLEE}) => ${CALLEE}(${texts.join(", ")}))(Function)`;
  const convert = `((${texts.join(", ")}) => ${known.length ? `{\n${known.join("")}return ${otherwise};\n}` : otherwise})`;
  const converted = values.map((value) => `\`\${${value}}\``).join(", ");
  const given = passed.map((argument) => argument.getText()).join(", ");
  return `((${values.join(", ")}) => ${convert}(${converted}))(${given})`;
}

/** Whether `site` is the call that {@link convertedFunctionCall} wrote for a text of `knownFunctionPieces`. */
export const isKnownTextCall = (site: ts.Node): boolean =>
  ts.findAncestor(site, ts.isIfStatement)?.expression.getText().startsWith(TEXT) === true;
