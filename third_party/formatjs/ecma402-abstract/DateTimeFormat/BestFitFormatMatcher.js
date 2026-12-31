import { arrayIndexOf, mathMin, mathMax } from "#packages/ecma262-abstract/intrinsics.js";
import { invariant } from "#packages/ecma402-abstract/utils.js";
import { availableFormatHourCycle, completeFormat, getDateTimePatternFields } from "#packages/ecma402-abstract/DateTimeFormat/skeleton.js";
import { DATE_TIME_PROPS, additionPenalty, differentNumericTypePenalty, longLessPenalty, longMorePenalty, removalPenalty, shortLessPenalty, shortMorePenalty } from "#packages/ecma402-abstract/DateTimeFormat/utils.js";
function isNumericType(t) {
	return t === "numeric" || t === "2-digit";
}
const formatListIsArray = Array.isArray;
const formatRecordKeys = Object.keys;
/**
* Credit: https://github.com/andyearnshaw/Intl.js/blob/0958dc1ad8153f1056653ea22b8208f0df289a4e/src/12.datetimeformat.js#L611
* with some modifications
* @param options
* @param format
*/
function bestFitFormatMatcherScore(options, format) {
	let score = 0;
	// ECMA-402 §11.5.3 matches requested components (no numbered steps).
	// An hour-cycle preference must not add an unrequested hour field.
	// https://tc39.es/ecma402/#sec-bestfitformatmatcher
	if (options.hour !== undefined) {
		if (options.hour12 && !format.hour12) {
			score -= removalPenalty;
		} else if (!options.hour12 && format.hour12) {
			score -= additionPenalty;
		}
	}
	for (let propIndex = 0; propIndex < DATE_TIME_PROPS.length; propIndex++) {
		const prop = DATE_TIME_PROPS[propIndex];
		const optionsProp = options[prop];
		// LDML matching skeletons allow adding precision to a seconds pattern.
		// https://unicode.org/reports/tr35/tr35-dates.html#Matching_Skeletons
		const formatProp = prop === "fractionalSecondDigits" && format.second !== undefined ? format.fractionalSecondDigits ?? optionsProp : format[prop];
		if (optionsProp === undefined && formatProp !== undefined) {
			score -= additionPenalty;
		} else if (optionsProp !== undefined && formatProp === undefined) {
			score -= removalPenalty;
		} else if (optionsProp !== formatProp) {
			// extra penalty for numeric vs non-numeric
			if (isNumericType(optionsProp) !== isNumericType(formatProp)) {
				score -= differentNumericTypePenalty;
			} else {
				const values = [
					"2-digit",
					"numeric",
					"narrow",
					"short",
					"long"
				];
				const optionsPropIndex = arrayIndexOf(values, optionsProp);
				const formatPropIndex = arrayIndexOf(values, formatProp);
				const delta = mathMax(-2, mathMin(formatPropIndex - optionsPropIndex, 2));
				if (delta === 2) {
					score -= longMorePenalty;
				} else if (delta === 1) {
					score -= shortMorePenalty;
				} else if (delta === -1) {
					score -= shortLessPenalty;
				} else if (delta === -2) {
					score -= longLessPenalty;
				}
			}
		}
	}
	return score;
}
// The format list and the resolved component options are private records. Reuse
// the last selection across formatters, but still adjust a fresh copy for each.
let previous;
function sameComponents(left, right) {
	if (left.hour12 !== right.hour12) return false;
	for (let i = 0; i < DATE_TIME_PROPS.length; i++) {
		const key = DATE_TIME_PROPS[i];
		if (left[key] !== right[key]) return false;
	}
	return true;
}
function selectFormat(options, formats, supplementalFormat) {
	if (previous && previous.formats === formats && previous.supplementalFormat === supplementalFormat && sameComponents(previous.options, options))
		return previous.bestFormat;
	// ECMA-402 §11.5.3: preserve the implementation-defined matching score/adjustment.
	// https://tc39.es/ecma402/#sec-bestfitformatmatcher
	let bestScore = -Infinity;
	let bestFormat = formats[0];
	invariant(formatListIsArray(formats), "formats should be a list of things");
	const hour12 = availableFormatHourCycle(options, formats);
	const count = formats.length + (supplementalFormat ? 1 : 0);
	for (let formatIndex = 0; formatIndex < count; formatIndex++) {
		const format = formatIndex < formats.length ? formats[formatIndex] : supplementalFormat;
		const score = bestFitFormatMatcherScore(options, format);
		if (score > bestScore || score === bestScore && options.month !== undefined && format.month === options.month && bestFormat.month !== options.month) {
			if (hour12 !== undefined) {
				const fields = getDateTimePatternFields(format);
				if (fields.hour !== undefined && fields.hour12 === true !== hour12) {
					continue;
				}
			}
			bestScore = score;
			bestFormat = format;
		}
	}
	previous = { formats, supplementalFormat, options: { __proto__: null, ...options }, bestFormat };
	return bestFormat;
}
/**
* https://tc39.es/ecma402/#sec-bestfitformatmatcher
* @param options
* @param formats
* @param supplementalFormat
*/
export function BestFitFormatMatcher(options, formats, supplementalFormat) {
	const bestFormat = completeFormat(selectFormat(options, formats, supplementalFormat));
	const skeletonFormat = { ...bestFormat };
	// ECMA-402 §11.5.3 returns an internal Record (no numbered steps).
	// Reuse registered pattern fields so matching preserves RegExp statics.
	// https://tc39.es/ecma402/#sec-bestfitformatmatcher
	const patternFormat = {
		__proto__: null,
		rawPattern: bestFormat.rawPattern,
		...getDateTimePatternFields(bestFormat)
	};
	// Kinda following https://github.com/unicode-org/icu/blob/dd50e38f459d84e9bf1b0c618be8483d318458ad/icu4j/main/classes/core/src/com/ibm/icu/text/DateTimePatternGenerator.java
	// Method adjustFieldTypes
	const props = formatRecordKeys(skeletonFormat);
	for (let propIndex = 0; propIndex < props.length; propIndex++) {
		const prop = props[propIndex];
		const skeletonValue = skeletonFormat[prop];
		const patternValue = patternFormat[prop];
		const requestedValue = options[prop];
		// Don't mess with minute/second or we can get in the situation of
		// 7:0:0 which is weird
		if (prop === "minute" || prop === "second") {
			continue;
		}
		// Nothing to do here
		if (!requestedValue) {
			continue;
		}
		// Some calendars use month names even for numeric skeletons. Changing
		// numeric to 2-digit must preserve that locale-specific representation.
		if (prop === "month" && isNumericType(skeletonValue) && isNumericType(requestedValue) && !isNumericType(patternValue)) {
			continue;
		}
		// https://unicode.org/reports/tr35/tr35-dates.html#Matching_Skeletons
		// Looks like we should not convert numeric to alphabetic but the other way
		// around is ok
		if (isNumericType(patternValue) && !isNumericType(requestedValue)) {
			continue;
		}
		if (skeletonValue === requestedValue) {
			continue;
		}
		patternFormat[prop] = requestedValue;
	}
	// Copy those over
	patternFormat.pattern = skeletonFormat.pattern;
	patternFormat.pattern12 = skeletonFormat.pattern12;
	patternFormat.skeleton = skeletonFormat.skeleton;
	patternFormat.rangePatterns = skeletonFormat.rangePatterns;
	patternFormat.rangePatterns12 = skeletonFormat.rangePatterns12;
	return patternFormat;
}
