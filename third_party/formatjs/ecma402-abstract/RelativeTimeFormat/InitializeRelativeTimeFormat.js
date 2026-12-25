import { RangeErrorConstructor } from "#packages/ecma262-abstract/intrinsics.js";
import { IsUnicodeLocaleIdentifierType } from "#packages/ecma402-abstract/IsUnicodeLocaleIdentifierType.js";
import { CoerceOptionsToObject } from "#packages/ecma402-abstract/CoerceOptionsToObject.js";
import { GetOption } from "#packages/ecma402-abstract/GetOption.js";
import { CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher } from "#packages/ecma402-abstract/locales.js";
import { ResolvePlural } from "#packages/ecma402-abstract/PluralRules/ResolvePlural.js";
import { ToIntlMathematicalValue } from "#packages/ecma402-abstract/ToIntlMathematicalValue.js";
import { createNumberFormat, formatNumberToParts } from "#packages/intl-numberformat/formatter.js";
import { createPluralRules } from "#packages/intl-pluralrules/index.js";
export function InitializeRelativeTimeFormat(internalSlots, store, locales, options) {
	// ECMA-402 §18.1.1 steps 3–9: resolve locales before reading style or numeric.
	// https://tc39.es/ecma402/#sec-Intl.RelativeTimeFormat
	const requestedLocales = CanonicalizeLocaleList(locales);
	const opt = { __proto__: null };
	const opts = CoerceOptionsToObject(options);
	readLocaleMatcher(opts);
	const numberingSystem = GetOption(
		opts,
		// @ts-expect-error TS option is wack
		"numberingSystem",
		"string",
		undefined,
		undefined
	);
	if (numberingSystem !== undefined) {
		if (!IsUnicodeLocaleIdentifierType(numberingSystem)) {
			throw new RangeErrorConstructor(`Invalid numbering system ${numberingSystem}`);
		}
	}
	opt.nu = numberingSystem;
	const r = ResolveLocale(store, requestedLocales, opt, ["nu"]);
	const { locale, nu } = r;
	internalSlots.locale = locale;
	// Step 8: capture fields before style or numeric getters can reload them.
	internalSlots.fields = r.localeData;
	internalSlots.numberingSystem = nu;
	// Steps 10–13: read style before numeric, applying defaults.
	internalSlots.style = GetOption(opts, "style", "string", [
		"long",
		"narrow",
		"short"
	], "long");
	internalSlots.numeric = GetOption(opts, "numeric", "string", ["always", "auto"], "always");
	// ECMA-402 §18.1.1, steps 14–17: the formatters inside have the resolved locale and no option of the program.
	// https://tc39.es/ecma402/#sec-Intl.RelativeTimeFormat
	const numberFormat = createNumberFormat(locale, {
		__proto__: null,
		numberingSystem: nu
	});
	internalSlots.formatNumber = (value) => formatNumberToParts(numberFormat, value);
	const pluralRules = { __proto__: null };
	createPluralRules(pluralRules, locale, undefined);
	internalSlots.selectPlural = (value) => ResolvePlural(pluralRules, ToIntlMathematicalValue(value));
}
