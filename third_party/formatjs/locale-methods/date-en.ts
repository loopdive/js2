// js2: Date.prototype.toLocaleString and its siblings for English without options (see ./english-number.ts).
import {definePrototype} from '#packages/ecma402-abstract/definePrototype.js'

const apply = Reflect.apply
const {getTime, getFullYear, getMonth, getDate, getHours, getMinutes, getSeconds} = Date.prototype

const twoDigits = (value: number): string => (value < 10 ? '0' : '') + value

function formatDate(date: unknown): string {
  const year: number = apply(getFullYear, date, [])
  // The year 0 is 1 BC, and English writes no era unless it is asked to.
  return `${apply(getMonth, date, []) + 1}/${apply(getDate, date, [])}/${year > 0 ? year : 1 - year}`
}

function formatTime(date: unknown): string {
  const hours: number = apply(getHours, date, [])
  const minutes = twoDigits(apply(getMinutes, date, []))
  const seconds = twoDigits(apply(getSeconds, date, []))
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes}:${seconds} ${hours < 12 ? 'AM' : 'PM'}`
}

function format(date: unknown, text: (date: unknown) => string): string {
  const time: number = apply(getTime, date, [])
  return time === time ? text(date) : 'Invalid Date'
}

definePrototype(Date, {
  toLocaleString(this: unknown, _locales: unknown = undefined, _options: unknown = undefined): string {
    return format(this, date => `${formatDate(date)}, ${formatTime(date)}`)
  },
  toLocaleDateString(this: unknown, _locales: unknown = undefined, _options: unknown = undefined): string {
    return format(this, formatDate)
  },
  toLocaleTimeString(this: unknown, _locales: unknown = undefined, _options: unknown = undefined): string {
    return format(this, formatTime)
  },
})
