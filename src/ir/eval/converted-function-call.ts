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
import { argumentTexts, type FunctionSite } from "./function-site-texts.js";
import { reachedTexts } from "./reached-texts.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const CALLEE = `${WRITTEN_NAME_PREFIX}function`;
const TEXT = `${WRITTEN_NAME_PREFIX}argument`;

/** Undefined where `site` is no such call of the built-in `Function`. */
export function convertedFunctionCall(
  site: FunctionSite,
  isBuiltin: (name: ts.Identifier) => boolean,
  make: (texts: readonly string[]) => string,
): string | undefined {
  const passed = site.arguments ?? [];
  if (!isBuiltInFunction(site.expression, isBuiltin) || passed.some(ts.isSpreadElement)) return undefined;
  const constants = constantTexts(passed) ?? argumentTexts(site, true);
  return constants ? make(constants) : withConvertedArguments(site, reachedTexts(site).texts, make, "Function");
}

/**
 * Code that converts the arguments of `site` and compares them with each of `expected`, whose function `make` spells;
 * other ones reach the function `other`. Undefined where an argument is a spread one.
 */
export function withConvertedArguments(
  site: FunctionSite,
  expected: readonly (readonly string[])[],
  make: (texts: readonly string[]) => string | undefined,
  other: string,
): string | undefined {
  const passed = site.arguments ?? [];
  if (passed.some(ts.isSpreadElement)) return undefined;
  const numbered = (name: string) => passed.map((_, index) => `${name}_${index}`);
  const [values, texts] = [numbered(`${WRITTEN_NAME_PREFIX}value`), numbered(TEXT)];
  const known = expected.flatMap((pieces) => {
    const made = pieces.length === texts.length ? make(pieces) : undefined;
    const isTexts = texts.map((text, index) => `${text} === ${JSON.stringify(pieces[index])}`).join(" && ");
    return made === undefined ? [] : [`if (${isTexts}) return ${made};\n`];
  });
  const otherwise = `((${CALLEE}) => ${CALLEE}(${texts.join(", ")}))(${other})`;
  const convert = `((${texts.join(", ")}) => {\n${known.join("")}return ${otherwise};\n})`;
  const converted = values.map((value) => `\`\${${value}}\``).join(", ");
  const given = passed.map((argument) => argument.getText()).join(", ");
  return `((${values.join(", ")}) => ${convert}(${converted}))(${given})`;
}

/** Whether `site` is the call that {@link convertedFunctionCall} wrote for a text that `reachedTexts` gave. */
export const isKnownTextCall = (site: ts.Node): boolean =>
  ts.findAncestor(site, ts.isIfStatement)?.expression.getText().startsWith(TEXT) === true;
