import { PartitionPattern } from "#packages/ecma402-abstract/PartitionPattern.js";
import { HandleDateTimeValue } from "#packages/ecma402-abstract/DateTimeFormat/HandleDateTimeValue.js";
import { FormatDateTimePattern } from "#packages/ecma402-abstract/DateTimeFormat/FormatDateTimePattern.js";
const patterns = new WeakMap();
const getPattern = patterns.get.bind(patterns);
const setPattern = patterns.set.bind(patterns);
// ECMA-402 §11.5.5 steps 1–3 convert the input. Steps 4–6 select the
// stored format and hour-cycle pattern. Steps 7–8 render its parts.
// https://tc39.es/ecma402/#sec-partitiondatetimepattern
export function PartitionDateTimePattern(slots, x) {
	const record = HandleDateTimeValue(slots, x);
	const internalSlots = record.format;
	const { pattern } = internalSlots;
	let parsed = getPattern(internalSlots);
	if (!parsed || parsed.pattern !== pattern) {
		parsed = {
			pattern,
			parts: PartitionPattern(pattern)
		};
		setPattern(internalSlots, parsed);
	}
	return FormatDateTimePattern(internalSlots, parsed.parts, record.epochNanoseconds, record.isPlain);
}
