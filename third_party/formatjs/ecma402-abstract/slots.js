// js2: replaces the get_internal_slots module of each FormatJS package.
import {TypeErrorConstructor, objectCreate} from '#packages/ecma262-abstract/intrinsics.js'

/** The internal slots of the instances of one constructor. */
export function createSlots(name) {
  const slotMap = new WeakMap()
  const read = slotMap.get.bind(slotMap)
  const write = slotMap.set.bind(slotMap)
  const has = slotMap.has.bind(slotMap)
  return {
    has,
    create(instance) {
      const slots = objectCreate(null)
      write(instance, slots)
      return slots
    },
    require(receiver) {
      const slots = read(receiver)
      if (slots === undefined) throw new TypeErrorConstructor(`the receiver is no ${name}`)
      return slots
    },
  }
}
