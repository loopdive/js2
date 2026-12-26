// js2: the names and patterns of the calendars beside the Gregorian.
import {objectCreate, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'

const objectKeys = Object.keys

/** For the main tag of a locale a function that answers its calendars by their identifiers. */
export const calendarRecords = objectCreate(null)

/** The calendars of a data file, where each field is a position in `values`: most calendars have most fields in common. */
export function unshareCalendars({values, calendars}) {
  const records = {}
  const names = objectKeys(calendars)
  for (let index = 0; index < names.length; index++) {
    const positions = calendars[names[index]]
    const fields = objectKeys(positions)
    const record = {}
    for (let field = 0; field < fields.length; field++)
      setDataProperty(record, fields[field], values[positions[fields[field]]])
    setDataProperty(records, names[index], record)
  }
  return records
}
