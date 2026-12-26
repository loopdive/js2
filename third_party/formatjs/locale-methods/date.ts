// js2: the methods of Date.prototype that take a locale.
import {definePrototype} from '#packages/ecma402-abstract/defineService.js'
import {formatDateTime} from '#packages/intl-datetimeformat/formatter.js'

const apply = Reflect.apply
const getTime = Date.prototype.getTime

function formatDate(date: unknown, {0: locales, 1: options}: ArrayLike<unknown>, required: string, defaults: string) {
  const time = apply(getTime, date, [])
  return time !== time ? 'Invalid Date' : formatDateTime(time, locales, options, {required, defaults})
}

definePrototype(Date, {
  // ECMA-402 §20.4.1 https://tc39.es/ecma402/#sup-date.prototype.tolocalestring
  toLocaleString() {
    return formatDate(this, arguments, 'any', 'all')
  },
  // ECMA-402 §20.4.2 https://tc39.es/ecma402/#sup-date.prototype.tolocaledatestring
  toLocaleDateString() {
    return formatDate(this, arguments, 'date', 'date')
  },
  // ECMA-402 §20.4.3 https://tc39.es/ecma402/#sup-date.prototype.tolocaletimestring
  toLocaleTimeString() {
    return formatDate(this, arguments, 'time', 'time')
  },
})
