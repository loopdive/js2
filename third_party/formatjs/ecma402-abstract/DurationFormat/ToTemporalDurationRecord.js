import { arraySome } from "#packages/ecma262-abstract/intrinsics.js";
import { ToDurationRecord } from "#packages/ecma402-abstract/DurationFormat/ToDurationRecord.js";
import { parseTemporalDurationString } from "../../../../src/stdlib/temporal/duration-parse.js";
const fields = [
	"years",
	"months",
	"weeks",
	"days",
	"hours",
	"minutes",
	"seconds",
	"milliseconds",
	"microseconds",
	"nanoseconds"
];
const apply = Reflect.apply;
const readers = [];
export function registerTemporalDurationNamespace(namespace) {
	const constructor = namespace?.Duration;
	if (!constructor || arraySome(readers, (reader) => reader.constructor === constructor)) return;
	const prototype = constructor.prototype;
	if (prototype === null || typeof prototype !== "object" && typeof prototype !== "function") return;
	const getters = fields.map((field) => Object.getOwnPropertyDescriptor(prototype, field)?.get);
	if (arraySome(getters, (getter) => typeof getter !== "function")) return;
	readers.push({
		constructor,
		getters
	});
}
const temporal = globalThis.Temporal;
if (temporal) registerTemporalDurationNamespace(temporal);
// https://tc39.es/proposal-temporal/#sec-Intl.DurationFormat.prototype.format
export function ToTemporalDurationRecord(input) {
	if (typeof input === "string") return ToDurationRecord(parseTemporalDurationString(input));
	if (input !== null && (typeof input === "object" || typeof input === "function")) {
		// Temporal comparison §15.10.1 / §15.10.2 step3: brand probes use a private List.
		// https://tc39.es/proposal-temporal/#sec-Intl.DurationFormat.prototype.format
		for (let index = 0; index < readers.length; index++) {
			const reader = readers[index];
			let years;
			try {
				years = apply(reader.getters[0], input, []);
			} catch {
				continue;
			}
			// Proposal comparison §15.10.1 step 3 / §15.10.2 step 3: read slots into a Record.
			// https://tc39.es/proposal-temporal/#sec-Intl.DurationFormat.prototype.format
			const record = { __proto__: null };
			record.years = years;
			for (let index = 1; index < fields.length; index++) record[fields[index]] = apply(reader.getters[index], input, []);
			return record;
		}
	}
	return ToDurationRecord(input);
}
