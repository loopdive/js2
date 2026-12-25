import { HasOwnProperty } from "#packages/ecma262-abstract/HasOwnProperty.js";
import { RangeErrorConstructor } from "#packages/ecma262-abstract/intrinsics.js";
import { ResolvePluralInternal } from "#packages/ecma402-abstract/PluralRules/ResolvePlural.js";
const isNaNValue = (value) => value.isNaN();
const field = (record, key) => record && HasOwnProperty(record, key) ? record[key] : undefined;
/**
* ResolvePluralRange ( pluralRules, x, y )
*
* The plural category of a range, from those of its ends.
* ECMA-402 §17.5.4, https://tc39.es/ecma402/#sec-resolvepluralrange
*/
export function ResolvePluralRange(internalSlots, x, y) {
	// NaN is rejected, either infinity is not.
	if (isNaNValue(x) || isNaNValue(y)) {
		throw new RangeErrorConstructor("selectRange requires start and end values not to be NaN");
	}
	const xp = ResolvePluralInternal(internalSlots, x);
	const yp = ResolvePluralInternal(internalSlots, y);
	if (xp.formattedString === yp.formattedString) {
		return xp.pluralCategory;
	}
	// CLDR selects by category pair, and by the end where it has no row for the pair.
	const rows = field(field(internalSlots.localeData, "pluralRanges"), internalSlots.type);
	return field(rows, `${xp.pluralCategory}_${yp.pluralCategory}`) ?? yp.pluralCategory;
}
