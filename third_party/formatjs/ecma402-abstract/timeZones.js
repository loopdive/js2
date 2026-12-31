// js2: replaces CanonicalizeTimeZoneName.js, IsValidTimeZoneName.js and UnpackTimeZoneData.js. A zone is unpacked when a
// program first uses it, and the abbreviations, which no formatter reads, are not in the data.
import readTimeZones from '#data/time-zones.json'
import {numbers} from '#packages/ecma402-abstract/packed.js'
import {UTCOffsetNanoseconds} from '#packages/ecma262-abstract/UTCOffsetNanoseconds.js'
import {floor, numberFrom, objectCreate, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'

const apply = Reflect.apply
const toUpperCase = String.prototype.toUpperCase
const slice = String.prototype.slice
const split = String.prototype.split
const objectKeys = Object.keys
const setPrototype = Object.setPrototypeOf

let zoneNames
/** The names of all zones and links by their spelling in upper case. */
function namesByUpperCase() {
  if (zoneNames !== undefined) return zoneNames
  zoneNames = objectCreate(null)
  const lists = [objectKeys(data().rows), objectKeys(data().links)]
  for (let list = 0; list < lists.length; list++)
    for (let index = 0; index < lists[list].length; index++) {
      const name = lists[list][index]
      zoneNames[apply(toUpperCase, name, [])] = name
    }
  return zoneNames
}

let timeZones
/** The links, rows and rules by zone, without a prototype, so that a name such as `constructor` is no zone. */
function data() {
  if (timeZones !== undefined) return timeZones
  timeZones = readTimeZones()
  setPrototype(timeZones.links, null)
  setPrototype(timeZones.rows, null)
  return timeZones
}

const twoDigits = value => (value < 10 ? `0${value}` : `${value}`)

/**
 * The time zone that a program names: `identifier` as `resolvedOptions` shows it, `dataZone` as the data has it.
 * Undefined for a text that names none. ECMA-262 §21.4.1.24, ECMA-402 §6.5.
 */
export function identifyTimeZone(name) {
  if (name[0] === '+' || name[0] === '-') {
    const offset = UTCOffsetNanoseconds(name, true)
    if (offset === undefined) return undefined
    const minutes = (offset < 0 ? -offset : offset) / 6e10
    const text = `${offset < 0 ? '-' : '+'}${twoDigits(floor(minutes / 60))}:${twoDigits(minutes % 60)}`
    // An offset of zero has the names of Greenwich Mean Time, as in ICU.
    return {identifier: text, dataZone: offset === 0 ? 'Etc/GMT' : text}
  }
  for (let index = 0; index < name.length; index++) if (name[index] > '\x7f') return undefined
  const upper = apply(toUpperCase, name, [])
  if (upper === 'UTC') return {identifier: 'UTC', dataZone: 'UTC'}
  const identifier = namesByUpperCase()[upper]
  return identifier === undefined ? undefined : {identifier, dataZone: data().links[identifier] ?? identifier}
}

const unpacked = objectCreate(null)
/**
 * The rows [start in seconds, offset in seconds, whether it is summer time] of a zone, with the rule for the time after
 * the last one in `future`; undefined for UTC. The text of a zone has its kinds of time, then the rows: the number of
 * a kind and the seconds since the last row.
 */
export function timeZoneData(zone) {
  if (zone in unpacked) return unpacked[zone]
  const text = data().rows[zone]
  if (text === undefined) return undefined
  const [kindTexts, rowTexts] = apply(split, text, ['|'])
  const kinds = apply(split, kindTexts, [','])
  const rows = []
  const values = numbers(rowTexts)
  let start = 0
  for (let index = 0; index < values.length; index += 2) {
    const kind = kinds[values[index]]
    const isSummer = kind[0] === '*'
    start += values[index + 1]
    setDataProperty(rows, rows.length, [
      index === 0 ? -Infinity : start,
      numberFrom(isSummer ? apply(slice, kind, [1]) : kind),
      isSummer,
    ])
  }
  setDataProperty(rows, 'future', data().rules[zone])
  return (unpacked[zone] = rows)
}
