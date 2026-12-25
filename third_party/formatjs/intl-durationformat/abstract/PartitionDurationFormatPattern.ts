import {arraySome, bigIntFrom, setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {BigDecimal} from '@formatjs/bigdecimal'
import {TABLE_2} from '#packages/intl-durationformat/constants.js'
import {formatListToParts, initializeListFormat} from '#packages/intl-listformat/index.js'
import {createNumberFormat, formatDecimalToParts} from '#packages/intl-numberformat/formatter.js'


// ECMA-402 §13.5.15: partition the validated duration into groups of parts.
// https://tc39.es/ecma402/#sec-partitiondurationformatpattern
interface DurationFormatPart {
  type: string
  value: string
  unit?: string
}

export function PartitionDurationFormatPattern(internalSlots: any, duration: any): DurationFormatPart[] {
  // ECMA-402 §13.5.15: append to private Lists without public Array methods.
  // https://tc39.es/ecma402/#sec-partitiondurationformatpattern
  const result: DurationFormatPart[][] = []
  let done = false
  let separated = false
  let signDisplayed = true
  const negative = arraySome(TABLE_2, row => duration[row.valueField] < 0)

  for (let i = 0; i < TABLE_2.length && !done; i++) {
    const row = TABLE_2[i]
    // Carry the value as BigDecimal end-to-end so sub-second rollups stay
    // exact. Float arithmetic like `1 + 473/1e3` lands on
    // `1.4729999999999998650`, which `roundingMode: 'trunc'` truncates to
    // `1.472999999` instead of `1.473` (#6462).
    // Duration fields are mathematical integers (ToIntegerIfIntegral, step 3).
    // BigInt preserves the exact Number value beyond the safe-integer range;
    // Number.toString() may instead produce a shorter, rounded decimal.
    // https://tc39.es/ecma402/#sec-tointegerifintegral
    let value = new BigDecimal(bigIntFrom(duration[row.valueField]))
    const style = internalSlots[row.styleSlot]
    const display = internalSlots[row.displaySlot]
    const {unit, numberFormatUnit} = row

    const nfOpts = {__proto__: null} as any
    if (
      unit === 'seconds' ||
      unit === 'milliseconds' ||
      unit === 'microseconds'
    ) {
      let nextStyle
      if (unit === 'seconds') {
        nextStyle = internalSlots.milliseconds
      } else if (unit === 'milliseconds') {
        nextStyle = internalSlots.microseconds
      } else {
        nextStyle = internalSlots.nanoseconds
      }
      // ECMA-402 §13.5.8 checks the next smaller unit.
      // https://tc39.es/ecma402/#sec-nextunitfractional
      if (nextStyle === 'fractional') {
        // ECMA-402 §13.5.7: fold fractional fields at their exact scale.
        // https://tc39.es/ecma402/#sec-computefractionaldigits
        if (unit === 'seconds') {
          value = value
            .plus(
              new BigDecimal(bigIntFrom(duration.milliseconds)).div(
                bigIntFrom(1000)
              )
            )
            .plus(
              new BigDecimal(bigIntFrom(duration.microseconds)).div(
                bigIntFrom(1_000_000)
              )
            )
            .plus(
              new BigDecimal(bigIntFrom(duration.nanoseconds)).div(
                bigIntFrom(1_000_000_000)
              )
            )
        } else if (unit === 'milliseconds') {
          value = value
            .plus(
              new BigDecimal(bigIntFrom(duration.microseconds)).div(
                bigIntFrom(1000)
              )
            )
            .plus(
              new BigDecimal(bigIntFrom(duration.nanoseconds)).div(
                bigIntFrom(1_000_000)
              )
            )
        } else {
          value = value.plus(
            new BigDecimal(bigIntFrom(duration.nanoseconds)).div(
              bigIntFrom(1000)
            )
          )
        }
        if (internalSlots.fractionalDigits === undefined) {
          nfOpts.maximumFractionDigits = 9
          nfOpts.minimumFractionDigits = 0
        } else {
          nfOpts.maximumFractionDigits = internalSlots.fractionalDigits
          nfOpts.minimumFractionDigits = internalSlots.fractionalDigits
        }
        nfOpts.roundingMode = 'trunc'
        done = true
      }
    }
    // ECMA-402 §13.5.12, step 15.a: keep zero minutes between displayed
    // numeric hours and seconds, even when minutesDisplay is auto.
    // https://tc39.es/ecma402/#sec-formatnumericunits
    const minutesBetweenHoursAndSeconds =
      unit === 'minutes' &&
      separated &&
      (internalSlots.secondsDisplay === 'always' ||
        duration.seconds !== 0 ||
        duration.milliseconds !== 0 ||
        duration.microseconds !== 0 ||
        duration.nanoseconds !== 0)
    if (
      !value.isZero() ||
      display !== 'auto' ||
      minutesBetweenHoursAndSeconds
    ) {
      // ECMA-402 §13.5.15 step 4.h.iii.2 and §13.5.12 steps 16–18:
      // display the duration sign once, including on a leading zero unit.
      // https://tc39.es/ecma402/#sec-partitiondurationformatpattern
      // https://tc39.es/ecma402/#sec-formatnumericunits
      if (signDisplayed) {
        if (value.isZero() && negative) value = new BigDecimal('-0')
        signDisplayed = false
      } else {
        nfOpts.signDisplay = 'never'
      }
      nfOpts.numberingSystem = internalSlots.numberingSystem
      // ECMA-402 §13.5.9 step 9 and §13.5.10–11 step 10 disable grouping.
      // https://tc39.es/ecma402/#sec-formatnumerichours
      // https://tc39.es/ecma402/#sec-formatnumericseconds
      if (style === 'numeric' || style === '2-digit') nfOpts.useGrouping = false
      // Hours, minutes and seconds share sign, grouping and digit-width options.
      // ECMA-402 §13.5.10 https://tc39.es/ecma402/#sec-formatnumericminutes
      // ECMA-402 §13.5.11 https://tc39.es/ecma402/#sec-formatnumericseconds
      if (style === '2-digit') {
        nfOpts.minimumIntegerDigits = 2
      }
      if (
        style !== '2-digit' &&
        style !== 'numeric' &&
        style !== 'fractional'
      ) {
        nfOpts.style = 'unit'
        nfOpts.unit = numberFormatUnit
        nfOpts.unitDisplay = style
      }
      const nf = createNumberFormat(internalSlots.locale, nfOpts)
      let list: DurationFormatPart[]
      if (!separated) {
        list = []
      } else {
        list = result[result.length - 1]
        setDataProperty(list, `${list.length}`, {
          type: 'literal',
          value: internalSlots.separator,
          // ECMA-402 §§13.5.10–11 give separators an empty internal unit.
          // https://tc39.es/ecma402/#sec-formatnumericminutes
          unit: undefined,
        })
      }
      // Pass the BigDecimal straight through. NumberFormat (V3) parses it
      // as an exact Mathematical Value via ToPrimitive → BigDecimal.toString,
      // which sidesteps the IEEE 754 round-trip that breaks
      // `roundingMode: 'trunc'` on values like `1 + 473/1e3` (#6462).
      // BigDecimal.toString() normalizes -0, so preserve that sign at the boundary.
      const parts = formatDecimalToParts(nf, value)
      for (let index = 0; index < parts.length; index++) {
        const {type, value} = parts[index]
        setDataProperty(list, `${list.length}`, {
          type,
          value,
          unit: numberFormatUnit,
        })
      }
      if (!separated) {
        if (style === '2-digit' || style === 'numeric') {
          separated = true
        }
        setDataProperty(result, `${result.length}`, list)
      }
    } else {
      separated = false
    }
  }
  // ECMA-402 §13.5.14: list-format the group strings, then restore their parts.
  // https://tc39.es/ecma402/#sec-listformatparts
  const lfOpts = {__proto__: null} as any
  lfOpts.type = 'unit'
  let listStyle = internalSlots.style
  if (listStyle === 'digital') {
    listStyle = 'short'
  }
  lfOpts.style = listStyle
  const listFormat = {__proto__: null} as any
  initializeListFormat(listFormat, internalSlots.locale, lfOpts)
  const strings: string[] = []
  // ECMA-402 §13.5.15: traverse private part Lists by index.
  // https://tc39.es/ecma402/#sec-partitiondurationformatpattern
  for (let index = 0; index < result.length; index++) {
    const parts = result[index]
    let string = ''
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      string += parts[partIndex].value
    }
    setDataProperty(strings, `${strings.length}`, string)
  }
  const formatted = formatListToParts(listFormat, strings)
  let resultIndex = 0
  const flattened: DurationFormatPart[] = []
  for (let index = 0; index < formatted.length; index++) {
    const {type, value} = formatted[index]
    if (type === 'element') {
      let parts = result[resultIndex]
      for (let index = 0; index < parts.length; index++) {
        setDataProperty(flattened, `${flattened.length}`, parts[index])
      }
      resultIndex++
    } else {
      setDataProperty(flattened, `${flattened.length}`, {
        type: 'literal',
        value,
        // ECMA-402 §13.5.14 step 13.b.ii gives list literals an empty unit.
        // https://tc39.es/ecma402/#sec-listformatparts
        unit: undefined,
      })
    }
  }
  return flattened
}
