import { floor, numberFrom } from "#packages/ecma262-abstract/intrinsics.js";
import { DayFromYear, DaysInYear, YearFromTime } from "#packages/ecma262-abstract/DateOperations.js";
const monthStarts = [
	0,
	31,
	59,
	90,
	120,
	151,
	181,
	212,
	243,
	273,
	304,
	334
];
function TimeZoneRuleTransition(year, rule) {
	const leap = DaysInYear(year) === 366;
	let day;
	if (rule.kind === "month") {
		const first = DayFromYear(year) + monthStarts[rule.month - 1] + numberFrom(leap && rule.month > 2);
		const weekday = ((first + 4) % 7 + 7) % 7;
		day = first + (rule.weekday - weekday + 7) % 7 + (rule.week - 1) * 7;
		const next = rule.month === 12 ? DayFromYear(year + 1) : DayFromYear(year) + monthStarts[rule.month] + numberFrom(leap && rule.month >= 2);
		if (day >= next) day -= 7;
	} else {
		day = DayFromYear(year) + rule.day;
		if (rule.kind === "julian") day += -1 + numberFrom(leap && rule.day >= 60);
	}
	return day * 86400 + rule.seconds;
}
function futureOffset(t, rule) {
	const { standardOffset, daylightOffset, start, end } = rule;
	if (daylightOffset === undefined || !start || !end) return [standardOffset, false];
	const year = YearFromTime(t);
	const seconds = t / 1e3;
	let latest = -Infinity;
	let inDST = false;
	// Extended transition times can cross year boundaries.
	for (let y = year - 1; y <= year + 1; y++) {
		const begin = TimeZoneRuleTransition(y, start) - standardOffset;
		const finish = TimeZoneRuleTransition(y, end) - daylightOffset;
		// TZif's all-year DST form has coincident end/start events; start wins.
		if (begin <= seconds && begin >= latest) {
			latest = begin;
			inDST = true;
		}
		if (finish <= seconds && finish > latest) {
			latest = finish;
			inDST = false;
		}
	}
	// RFC 9636 §3.3.2: Both previous rule-year events can spill past January 1.
	if (latest === -Infinity) {
		const begin = TimeZoneRuleTransition(year - 2, start) - standardOffset;
		const finish = TimeZoneRuleTransition(year - 2, end) - daylightOffset;
		inDST = begin >= finish;
	}
	return [inDST ? daylightOffset : standardOffset, inDST];
}
function transitionIndex(seconds, data) {
	let low = 0;
	let high = data.length;
	while (low + 1 < high) {
		const middle = floor((low + high) / 2);
		if (data[middle][0] <= seconds) low = middle;
		else high = middle;
	}
	return low;
}
// ECMA-262 §21.4.1.21 looks up the offset at the requested instant.
// https://tc39.es/ecma262/#sec-getnamedtimezoneoffsetnanoseconds
// Offsets are stored in seconds. The TZif footer supplies future rules.
// https://www.rfc-editor.org/rfc/rfc9636.html#section-3.3
export function TimeZoneOffset(t, data) {
	const seconds = t / 1e3;
	if (data.future && seconds > data[data.length - 1][0]) {
		return futureOffset(t, data.future);
	}
	const row = data[transitionIndex(seconds, data)];
	return [row[1], row[2]];
}
