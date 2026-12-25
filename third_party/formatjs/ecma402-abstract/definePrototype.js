// js2: apart from the constructors, for the methods that a program can have without one.
const defineOwn = Object.defineProperty
const ownKeys = Object.getOwnPropertyNames
const ownDescriptor = Object.getOwnPropertyDescriptor

/** Adds the methods and getters of `members` to a constructor that is no class. */
export function definePrototype(Constructor, members) {
  const names = ownKeys(members)
  for (let index = 0; index < names.length; index++) {
    const descriptor = ownDescriptor(members, names[index])
    descriptor.enumerable = false
    defineOwn(Constructor.prototype, names[index], descriptor)
  }
}
