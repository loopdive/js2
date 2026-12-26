// js2: the formats that have a date and a time. They follow from the others, so the data has only those. FormatJS builds
// them the same way, in scripts/extract-dates.ts, and writes them out: 90 % of a language's formats.
const apply = Reflect.apply
const split = String.prototype.split
const defineOwn = Object.defineProperty

/** `template` with `time` for its {0} and `date` for its {1}, of which each is there once. */
function join(template, time, date) {
  const [start, end] = apply(split, template, ['{0}'])
  const [before, after] = apply(split, start, ['{1}'])
  if (after !== undefined) return before + date + after + time + end
  const [middle, rest] = apply(split, end, ['{1}'])
  return start + time + middle + date + rest
}

/**
 * Adds the combined formats to `formats`, a pattern for each skeleton. The templates for intervals list the skeletons
 * of all dates, each with the texts that join a skeleton and a pattern to that of a time, and the skeletons of all times.
 */
export function addCombinedFormats(formats, {dates, times}) {
  for (let index = 0; index < times.length; index++) {
    const time = times[index][0]
    for (let position = 0; position < dates.length; position++) {
      const {0: date, 2: skeletons, 3: patterns} = dates[position]
      defineOwn(formats, join(skeletons, time, date), {
        __proto__: null,
        value: join(patterns, formats[time], formats[date]),
        writable: true,
        enumerable: true,
        configurable: true,
      })
    }
  }
  return formats
}
