// js2: what NumberFormat answers for English without options, for the programs that ask for nothing else.
const apply = Reflect.apply
const indexOf = String.prototype.indexOf
const slice = String.prototype.slice
const TextOf = String
const NumberOf = Number

/** `digits` with a comma after every thousand. */
export function groupThousands(digits: string): string {
  let result = ''
  for (let end = digits.length; end > 0; end -= 3) {
    const group: string = apply(slice, digits, [end > 3 ? end - 3 : 0, end])
    result = result === '' ? group : group + ',' + result
  }
  return result
}

/** A finite number that is not negative, with at most three digits after the point. */
function formatMagnitude(value: number): string {
  const text = TextOf(value)
  const exponent = apply(indexOf, text, ['e'])
  if (exponent >= 0) {
    // The text of a number has an exponent from 1e21 and below 1e-6.
    if (value < 1) return '0'
    const point = apply(indexOf, text, ['.'])
    const fraction: string = point < 0 ? '' : apply(slice, text, [point + 1, exponent])
    let digits = text[0] + fraction
    const length = 1 + NumberOf(apply(slice, text, [exponent + 1]))
    while (digits.length < length) digits += '0'
    return groupThousands(digits)
  }
  const point = apply(indexOf, text, ['.'])
  if (point < 0) return groupThousands(text)
  let whole: string = apply(slice, text, [0, point])
  let fraction: string = apply(slice, text, [point + 1])
  if (fraction.length > 3) {
    // Half of a unit rounds away from zero. The 1 in front keeps the zeros.
    const rounded = NumberOf('1' + apply(slice, fraction, [0, 3])) + (fraction[3] >= '5' ? 1 : 0)
    if (rounded === 2000) whole = TextOf(NumberOf(whole) + 1)
    fraction = apply(slice, TextOf(rounded), [1])
  }
  let end = fraction.length
  while (end > 0 && fraction[end - 1] === '0') end--
  return groupThousands(whole) + (end > 0 ? '.' + apply(slice, fraction, [0, end]) : '')
}

export function formatEnglishNumber(value: number): string {
  if (value !== value) return 'NaN'
  const isNegative = value < 0 || (value === 0 && 1 / value < 0)
  const magnitude = isNegative ? -value : value
  return (isNegative ? '-' : '') + (magnitude === 1 / 0 ? '∞' : formatMagnitude(magnitude))
}
