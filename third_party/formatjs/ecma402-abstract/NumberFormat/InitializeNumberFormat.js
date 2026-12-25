import { RangeErrorConstructor } from "#packages/ecma262-abstract/intrinsics.js";
import { IsUnicodeLocaleIdentifierType } from "#packages/ecma402-abstract/IsUnicodeLocaleIdentifierType.js";
import { CanonicalizeLocaleList, ResolveLocale, readLocaleMatcher } from "#packages/ecma402-abstract/locales.js";
import { CoerceOptionsToObject } from "#packages/ecma402-abstract/CoerceOptionsToObject.js";
import { GetOption } from "#packages/ecma402-abstract/GetOption.js";
import { GetStringOrBooleanOption } from "#packages/ecma402-abstract/GetStringOrBooleanOption.js";
import { CurrencyDigits } from "#packages/ecma402-abstract/NumberFormat/CurrencyDigits.js";
import { SetNumberFormatDigitOptions } from "#packages/ecma402-abstract/NumberFormat/SetNumberFormatDigitOptions.js";
import { SetNumberFormatUnitOptions } from "#packages/ecma402-abstract/NumberFormat/SetNumberFormatUnitOptions.js";
const createOptions = Object.create;
// ECMA-402 §16.1.1, step 3 resolves locale options before unit and digit options.
// https://tc39.es/ecma402/#sec-intl.numberformat
export function InitializeNumberFormat(internalSlots, store, locales, opts) {
	const requestedLocales = CanonicalizeLocaleList(locales);
	const options = CoerceOptionsToObject(opts);
	const opt = createOptions(null);
	readLocaleMatcher(options);
	const numberingSystem = GetOption(options, "numberingSystem", "string", undefined, undefined);
	if (numberingSystem !== undefined && !IsUnicodeLocaleIdentifierType(numberingSystem)) {
		// ResolveOptions step 6.d.ii rejects malformed Unicode types.
		// ECMA-402 §9.2.8 ResolveOptions, step 6.d.ii.
		// https://tc39.es/ecma402/#sec-resolveoptions
		throw RangeErrorConstructor(`Invalid numberingSystems: ${numberingSystem}`);
	}
	// ECMA-402 §16.2.3 maps the nu extension to the numberingSystem option.
	// https://tc39.es/ecma402/#sec-intl.numberformat-internal-slots
	opt.nu = numberingSystem;
	const r = ResolveLocale(store, requestedLocales, opt, ["nu"]);
	// ECMA-402 §16.1.1 step 7 retains the selected locale data on the formatter.
	// https://tc39.es/ecma402/#sec-intl.numberformat
	internalSlots.locale = r.locale;
	internalSlots.dataLocale = r.dataLocale;
	internalSlots.numberingSystem = r.nu;
	internalSlots.dataLocaleData = r.localeData;
	SetNumberFormatUnitOptions(internalSlots, options);
	const style = internalSlots.style;
	const notation = GetOption(options, "notation", "string", [
		"standard",
		"scientific",
		"engineering",
		"compact"
	], "standard");
	internalSlots.notation = notation;
	let mnfdDefault;
	let mxfdDefault;
	if (style === "currency" && notation === "standard") {
		const currency = internalSlots.currency;
		const cDigits = CurrencyDigits(currency);
		mnfdDefault = cDigits;
		mxfdDefault = cDigits;
	} else {
		mnfdDefault = 0;
		mxfdDefault = style === "percent" ? 0 : 3;
	}
	SetNumberFormatDigitOptions(internalSlots, options, mnfdDefault, mxfdDefault, notation);
	const compactDisplay = GetOption(options, "compactDisplay", "string", ["short", "long"], "short");
	let defaultUseGrouping = "auto";
	if (notation === "compact") {
		internalSlots.compactDisplay = compactDisplay;
		defaultUseGrouping = "min2";
	}
	let useGrouping = GetStringOrBooleanOption(options, "useGrouping", [
		"min2",
		"auto",
		"always"
	], "always", false, defaultUseGrouping);
	internalSlots.useGrouping = useGrouping;
	let signDisplay = GetOption(options, "signDisplay", "string", [
		"auto",
		"never",
		"always",
		"exceptZero",
		"negative"
	], "auto");
	internalSlots.signDisplay = signDisplay;
}
