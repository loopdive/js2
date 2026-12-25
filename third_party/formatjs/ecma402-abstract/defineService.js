// js2: the attributes of a constructor of Intl, which each FormatJS package spells out for itself.
import {defineProperty} from '#packages/ecma402-abstract/utils.js'
import {SupportedLocales} from '#packages/ecma402-abstract/locales.js'
import {setDataProperty} from '#packages/ecma262-abstract/intrinsics.js'
import {OrdinaryHasInstance} from '#packages/ecma262-abstract/OrdinaryHasInstance.js'

const defineOwn = Object.defineProperty
const setPrototype = Object.setPrototypeOf
const ownKeys = Object.getOwnPropertyNames
const ownDescriptor = Object.getOwnPropertyDescriptor

/** Gives `Constructor` the static method and the attributes that ECMA-402 asks for. */
export function defineService(Constructor, length, store) {
  const {supportedLocalesOf} = {
    supportedLocalesOf(locales, _options) {
      return SupportedLocales(store, locales, arguments[1])
    },
  }
  defineOwn(supportedLocalesOf, 'length', {value: 1})
  defineProperty(Constructor, 'supportedLocalesOf', {value: supportedLocalesOf})
  defineOwn(Constructor, 'length', {value: length})
  defineOwn(Constructor, 'prototype', {writable: false})
  // A class without a base class takes no prototype object from it.
  setPrototype(Constructor.prototype, Object.prototype)
}

/** Adds the methods and getters of `members` to a constructor that is no class. */
export function definePrototype(Constructor, members) {
  const names = ownKeys(members)
  for (let index = 0; index < names.length; index++) {
    const descriptor = ownDescriptor(members, names[index])
    descriptor.enumerable = false
    defineOwn(Constructor.prototype, names[index], descriptor)
  }
}

const fallbackSymbol = Symbol('IntlLegacyConstructedSymbol')

/**
 * The object that a constructor answers which also works without `new` (ECMA-402 §11.1.1, §15.1.1): an instance, or
 * `receiver` with the instance inside it (ChainNumberFormat, ChainDateTimeFormat).
 */
export function chainLegacy(Constructor, newTarget, receiver, instance) {
  if (newTarget !== undefined || !OrdinaryHasInstance(Constructor, receiver)) return instance
  defineOwn(receiver, fallbackSymbol, {__proto__: null, value: instance})
  return receiver
}

/** UnwrapNumberFormat, UnwrapDateTimeFormat. */
export function unwrapLegacy(Constructor, isInstance, receiver) {
  return !isInstance(receiver) && OrdinaryHasInstance(Constructor, receiver) ? receiver[fallbackSymbol] : receiver
}

/** The fields of `slots` that are not undefined, as an ordinary object. */
export function definedFields(slots, names) {
  const fields = {}
  for (let index = 0; index < names.length; index++) {
    const value = slots[names[index]]
    if (value !== undefined) setDataProperty(fields, names[index], value)
  }
  return fields
}

/** A function without a name, as a getter such as `format` answers it. */
export function withoutName(bound) {
  defineOwn(bound, 'name', {__proto__: null, value: ''})
  return bound
}
