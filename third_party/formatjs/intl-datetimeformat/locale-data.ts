import {HasOwnProperty} from '#packages/ecma262-abstract/HasOwnProperty.js'
import {arrayEvery, arrayIndexOf, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {calendarDates} from '#packages/ecma402-abstract/DateTimeFormat/CalendarDateFromTime.js'
import {
  expandIntervalFormatTemplates,
  formatCandidate,
  getRangePatternInfo,
  parseDateTimeSkeleton,
} from '#packages/ecma402-abstract/DateTimeFormat/skeleton.js'
import {DATE_TIME_PROPS} from '#packages/ecma402-abstract/DateTimeFormat/utils.js'
import {calendarRecords} from '#packages/intl-datetimeformat/calendar-records.js'
import {addCombinedFormats} from '#packages/intl-datetimeformat/combined-formats.js'

type Formats = any
const reflectApply = Reflect.apply
const objectKeys = Object.keys
const defineOwn = Object.defineProperty

type IntervalCandidate = {key: string; format: Formats}
const intervalCandidates = new WeakMap<
  object,
  Map<number, IntervalCandidate[]>
>()
const getIntervalCandidates = intervalCandidates.get.bind(intervalCandidates)
const setIntervalCandidates = intervalCandidates.set.bind(intervalCandidates)
const IntervalMap = Map
const intervalMapGet = Map.prototype.get
const intervalMapSet = Map.prototype.set
const intervalIndexOf = String.prototype.indexOf
const intervalSlice = String.prototype.slice

function intervalSignature(format: Formats): number {
  let fields = 0
  for (let index = 0; index < DATE_TIME_PROPS.length; index++) {
    if (format[DATE_TIME_PROPS[index]] !== undefined) fields |= 1 << index
  }
  return (
    fields |
    (format.hour12 ? 1 << DATE_TIME_PROPS.length : 0) |
    (format.month === 'numeric' || format.month === '2-digit'
      ? 1 << (DATE_TIME_PROPS.length + 1)
      : 0)
  )
}

function findIntervalFormat(
  skeleton: string,
  intervalFormats: Record<string, any>,
  rawPattern = skeleton
): Record<string, string> | undefined {
  const commaIdx = reflectApply(intervalIndexOf, skeleton, [', '])
  if (commaIdx !== -1) {
    const datePart = reflectApply(intervalSlice, skeleton, [0, commaIdx])
    const timePart = reflectApply(intervalSlice, skeleton, [commaIdx + 2])
    let canonical = ''
    for (let index = 0; index < timePart.length; index++) {
      const c = timePart[index]
      if (
        ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) &&
        c !== 'a' &&
        c !== 'b' &&
        canonical[canonical.length - 1] !== c
      )
        canonical += c
    }
    const matched = intervalFormats[`${datePart}, ${canonical}`]
    if (matched) return matched
  }
  // CLDR date styles can use a wider month name than the interval skeleton.
  // Match the same fields; formatting retains the requested field widths.
  const target = parseDateTimeSkeleton(rawPattern)
  let best: Record<string, string> | undefined
  let bestScore = Infinity
  let candidates = getIntervalCandidates(intervalFormats)
  if (!candidates) {
    candidates = new IntervalMap()
    const keys = objectKeys(intervalFormats)
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]
      const ranges = intervalFormats[key]
      if (typeof ranges !== 'object') continue
      const fields = objectKeys(ranges)
      if (!fields.length) continue
      const format = parseDateTimeSkeleton(
        key,
        getRangePatternInfo(ranges[fields[0]]).pattern
      )
      const signature = intervalSignature(format)
      let group: IntervalCandidate[] | undefined = reflectApply(
        intervalMapGet,
        candidates,
        [signature]
      )
      if (!group) {
        group = []
        reflectApply(intervalMapSet, candidates, [signature, group])
      }
      setDataProperty(group, group.length, {key, format})
    }
    setIntervalCandidates(intervalFormats, candidates)
  }
  const group: IntervalCandidate[] | undefined = reflectApply(
    intervalMapGet,
    candidates,
    [intervalSignature(target)]
  )
  if (!group) return undefined
  for (let index = 0; index < group.length; index++) {
    const {key, format: candidate} = group[index]
    if (!!target.hour12 !== !!candidate.hour12) continue
    const numericMonth = (month: unknown) =>
      month === 'numeric' || month === '2-digit'
    if (numericMonth(target.month) !== numericMonth(candidate.month)) continue
    if (
      target.weekdayStandalone === true &&
      candidate.weekdayStandalone === false
    )
      continue
    if (
      arrayEvery(
        DATE_TIME_PROPS,
        field =>
          (target[field] !== undefined) === (candidate[field] !== undefined)
      )
    ) {
      let score = 0
      for (let index = 0; index < DATE_TIME_PROPS.length; index++) {
        const field = DATE_TIME_PROPS[index]
        if (field !== 'timeZoneName' && target[field] !== candidate[field]) {
          score += field === 'month' ? 2 : 1
        }
      }
      if (score < bestScore) {
        best = intervalFormats[key]
        bestScore = score
      }
    }
  }
  return best
}

/** Defines `record[key]` as a field whose value `make` produces when it is first read. */
function defineLazily(record: object, key: string, make: () => unknown): void {
  let value: unknown
  defineOwn(record, key, {
    __proto__: null,
    enumerable: true,
    get: () => (value ??= make()),
  } as PropertyDescriptor)
}

function parseStyle(pattern: string, intervalFormats: any): any {
  const format = parseDateTimeSkeleton(
    pattern,
    pattern,
    findIntervalFormat(pattern, intervalFormats),
    intervalFormats.intervalFormatFallback
  )
  // ECMA-402 §11.2.3.6 and §11.5.1 steps 2.b and 3.b use private style records.
  // https://tc39.es/ecma402/#sec-datetimeformat-style-record
  // https://tc39.es/ecma402/#sec-date-time-style-format
  const defaults = [
    format.rangePatterns.default,
    format.rangePatterns12.default,
  ]
  for (let rangeIndex = 0; rangeIndex < defaults.length; rangeIndex++) {
    const range = defaults[rangeIndex]
    if (!range) continue
    for (
      let fieldIndex = 0;
      fieldIndex < DATE_TIME_PROPS.length;
      fieldIndex++
    ) {
      const field = DATE_TIME_PROPS[fieldIndex]
      const value = format[field]
      if (value !== undefined) setDataProperty(range, field, value)
    }
  }
  return format
}

const parseConnector = (pattern: string): string => parseDateTimeSkeleton(pattern).pattern

const STYLES = ['full', 'long', 'medium', 'short']

/** Defines `calendar[name]`, the patterns of the four styles, for when a formatter asks for a style. */
function defineStyles(calendar: object, name: string, styles: any, parse: (pattern: string) => unknown): void {
  defineLazily(calendar, name, () => {
    const parsed: any = {}
    for (let index = 0; index < STYLES.length; index++) parsed[STYLES[index]] = parse(styles[STYLES[index]])
    return parsed
  })
}

/** The formats of a calendar, whose patterns and intervals are parsed when a matcher selects one. */
function parseFormats(formats: Record<string, string>, intervals: () => any): Formats[] {
  const skeletons = objectKeys(formats)
  const halves = {__proto__: null}
  const parsed: Formats[] = []
  for (let index = 0; index < skeletons.length; index++) {
    const skeleton = skeletons[index]
    const pattern = formats[skeleton]
    const complete = () => {
      const all = intervals()
      const ranges = findIntervalFormat(skeleton, all, pattern)
      return parseDateTimeSkeleton(skeleton, pattern, ranges, all.intervalFormatFallback)
    }
    setDataProperty(parsed, index, formatCandidate(skeleton, pattern, halves, complete))
  }
  return parsed
}

const hasArithmetic = (calendar: string) =>
  calendar === 'gregory' || calendar === 'iso8601' || HasOwnProperty(calendarDates, calendar)

/** The interval patterns of a calendar, made when they are first needed. */
function intervalsOf({intervalFormats, intervalFormatTemplates}: any): () => any {
  let expanded: any
  return () => (expanded ??= expandIntervalFormatTemplates(intervalFormats, intervalFormatTemplates))
}

/** The names and styles of one calendar: the fields of `data`, with the patterns parsed when they are first read. */
function prepareCalendar(data: any, intervals: () => any): any {
  const {
    dateFormat, timeFormat, dateTimeFormat, dateTimeFormatAtTime, intervalFormats, intervalFormatTemplates, ...prepared
  } = data
  const style = (pattern: string) => parseStyle(pattern, intervals())
  defineStyles(prepared, 'dateFormat', dateFormat, style)
  defineStyles(prepared, 'timeFormat', timeFormat, style)
  // ECMA-402 §11.2.3.7 uses a private connector record.
  // https://tc39.es/ecma402/#sec-datetimeformat-connector-record
  defineStyles(prepared, 'dateTimeFormat', dateTimeFormat, parseConnector)
  if (dateTimeFormatAtTime) defineStyles(prepared, 'dateTimeFormatAtTime', dateTimeFormatAtTime, parseConnector)
  setDataProperty(prepared, 'intervalFormatFallback', intervalFormats.intervalFormatFallback)
  return prepared
}

/**
 * The data of the locale `tag` as the formatter uses it. `data` is the record that CLDR's files were packed into; the
 * other calendars are in a record of their own, for a program that names one.
 */
export function prepareLocaleData(tag: string, data: any): any {
  const {formats, calendarData, ca, ...fields} = data
  const records = {...calendarData, ...calendarRecords[tag]?.()}
  const intervals = intervalsOf(fields)
  const calendars: string[] = []
  const parsedFormats: any = {}
  const others: any = {}
  const shared = {...fields, ca: calendars, formats: parsedFormats}
  for (let index = 0; index < ca.length; index++) {
    const calendar = ca[index]
    const record = HasOwnProperty(records, calendar) ? records[calendar] : undefined
    const patterns = record?.formats ?? (HasOwnProperty(formats, calendar) ? formats[calendar] : undefined)
    // A calendar needs both arithmetic and patterns.
    if (!hasArithmetic(calendar) || patterns === undefined) continue
    setDataProperty(calendars, calendars.length, calendar)
    const ownIntervals = record?.intervalFormats ? intervalsOf(record) : intervals
    const templates = record?.intervalFormatTemplates ?? fields.intervalFormatTemplates
    defineLazily(parsedFormats, calendar, () => parseFormats(addCombinedFormats(patterns, templates), ownIntervals))
    if (record === undefined) continue
    const names = {monthStandalone: undefined, yearNames: undefined, leapMonthPatterns: undefined, ...record}
    defineLazily(others, calendar, () =>
      prepareCalendar({...shared, ...names, formats: parsedFormats}, ownIntervals)
    )
  }
  if (arrayIndexOf(calendars, 'iso8601') < 0) {
    setDataProperty(calendars, calendars.length, 'iso8601')
    defineLazily(parsedFormats, 'iso8601', () => parsedFormats.gregory)
  }
  const prepared = prepareCalendar(shared, intervals)
  setDataProperty(prepared, 'calendarData', others)
  return prepared
}
