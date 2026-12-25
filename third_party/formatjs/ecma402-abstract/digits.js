import readDigits from "#data/digits.json";
import { HasOwnProperty } from "#packages/ecma262-abstract/HasOwnProperty.js";
let digitTexts;
/** The ten digits of a numbering system in one text; undefined for ASCII digits and for a system without digits. */
export function digitsOf(numberingSystem) {
	digitTexts ??= readDigits();
	return HasOwnProperty(digitTexts, numberingSystem) ? digitTexts[numberingSystem] : undefined;
}
/** An integer without grouping, as NumberFormat writes it, for the fields of a date. */
export function formatInteger(value, minimumDigits, numberingSystem) {
	let text = `${value < 0 ? -value : value}`;
	while (text.length < minimumDigits) text = "0" + text;
	const digits = digitsOf(numberingSystem);
	if (digits !== undefined) {
		// Each digit has one or two code units.
		const width = digits.length / 10;
		let localized = "";
		for (let index = 0; index < text.length; index++) {
			const start = +text[index] * width;
			localized += width === 1 ? digits[start] : digits[start] + digits[start + 1];
		}
		text = localized;
	}
	return value < 0 ? "-" + text : text;
}
