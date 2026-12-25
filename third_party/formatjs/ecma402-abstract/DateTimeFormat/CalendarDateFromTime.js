import { objectCreate } from "#packages/ecma262-abstract/intrinsics.js";
import { DateFromTime, MonthFromTime, YearFromTime } from "#packages/ecma262-abstract/DateOperations.js";
/** The other calendars of the library: for each a function from a time value to its date. */
export const calendarDates = objectCreate(null);
/**
* FormatJS helper, not a named ECMA-402 abstract operation. Converts an already
* timezone-adjusted millisecond value into calendar fields for ToLocalTime.
* ECMA-402 leaves non-Gregorian calculations to the best available calendar data:
* https://tc39.es/ecma402/#sec-tolocaltime
*
* Optional calendar modules supply arithmetic and ICU4X tables. Keeping them
* outside this module lets Gregorian-only applications omit those payloads.
*/
export function CalendarDateFromTime(t, calendar) {
	if (calendar === "gregory" || calendar === "iso8601") {
		const year = YearFromTime(t);
		return {
			era: year > 0 ? "AD" : "BC",
			year,
			month: MonthFromTime(t),
			day: DateFromTime(t)
		};
	}
	return calendarDates[calendar](t);
}
