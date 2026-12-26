// js2: the dates of the calendars beside the Gregorian, with the arithmetic that Temporal has.
import {fromEpochDays, monthCodeAt} from '../../../src/stdlib/temporal/calendars/calendar-system.js'
import {findEraOfDate, toEraYear} from '../../../src/stdlib/temporal/calendars/eras.js'
import {CALENDARS, type Calendar} from '../../../src/stdlib/temporal/calendars/registry.js'
import {isLeapMonthCode, monthOfCode} from '../../../src/stdlib/temporal/month-code.js'
import {floor, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {calendarDates} from '#packages/ecma402-abstract/DateTimeFormat/CalendarDateFromTime.js'

/** The keys that CLDR has for the eras. */
const ERA_KEYS: Readonly<Record<string, string>> = {
  __proto__: null as never,
  aa: '0',
  ah: '0',
  ap: '0',
  bce: 'BC',
  be: '0',
  bh: '1',
  broc: '0',
  ce: 'AD',
  heisei: '235',
  meiji: '232',
  reiwa: '236',
  roc: '1',
  shaka: '0',
  showa: '234',
  taisho: '233',
}

/** The key of an era. That of Coptic and Ethiopic dates, `am`, comes after another one, which the Hebrew calendar lacks. */
const eraKey = (name: string, calendar: string) => (name === 'am' ? (calendar === 'hebrew' ? '0' : '1') : ERA_KEYS[name])

/** The place of a month in the list of names: a leap month of the Hebrew calendar has names of its own there. */
function hebrewMonthName(code: number, isLeapYear: boolean): number {
  const month = monthOfCode(code)
  if (isLeapMonthCode(code)) return 5
  if (month === 6 && isLeapYear) return 13
  return month >= 6 ? month : month - 1
}

function dateOf({identifier, system, eras}: Calendar, time: number) {
  const date = fromEpochDays(system, floor(time / 864e5))
  const {year, month, day} = date
  const found = system.yearAt(year)
  const code = monthCodeAt(found, month)
  if (identifier === 'hebrew')
    return {era: '0', year, month: month - 1, monthNameIndex: hebrewMonthName(code, found.leapMonth !== 0), day}
  const era = findEraOfDate(eras, date)
  if (era !== undefined)
    return {era: eraKey(era.name, identifier), year: toEraYear(era, year), month: month - 1, day}
  const monthNumber = monthOfCode(code) - 1
  return {
    era: '',
    year,
    relatedYear: year,
    // The year 4 began a cycle of 60 years.
    yearName: (((year - 4) % 60) + 60) % 60,
    month: month - 1,
    monthNumber,
    monthNameIndex: monthNumber,
    leapMonth: isLeapMonthCode(code),
    day,
  }
}

for (let index = 0; index < CALENDARS.length; index++) {
  const calendar = CALENDARS[index]
  setDataProperty(calendarDates, calendar.identifier, (time: number) => dateOf(calendar, time))
}
