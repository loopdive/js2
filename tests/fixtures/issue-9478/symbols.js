// Each key is a Symbol that is known only at run time: `pick` gives it.
const own = ["first", "second", "third"].map((name) => Symbol(name));
const wellKnown = [Symbol.iterator, Symbol.toStringTag, Symbol.species, Symbol.hasInstance, Symbol.toPrimitive];
const pick = (index) => (index < own.length ? own[index] : wellKnown[index - own.length]);

const names = (object) => Object.getOwnPropertySymbols(object).map(String);

/** Creates and overwrites properties of an ordinary object, with well-known symbols among them. */
export function ordinary() {
  const made = {};
  for (let round = 0; round < 2; round++) for (let at = 0; at < 8; at++) made[pick(at)] = at + round;
  return [names(made), made[pick(0)], made[pick(3)], made[pick(7)], made[pick(1)] === made[own[1]]];
}

/** A setter, a getter alone and a read-only property on the prototype each decide what the store does. */
export function inherited() {
  const seen = [];
  const parent = {
    set [own[0]](value) {
      seen.push(value);
    },
    get [own[1]]() {
      return "got";
    },
  };
  Object.defineProperty(parent, own[2], { value: "fixed" });
  const child = Object.create(parent);
  const refused = [];
  for (let at = 0; at < 4; at++) {
    try {
      child[pick(at)] = "new";
    } catch (error) {
      refused.push(at, error instanceof TypeError);
    }
  }
  return [seen, names(child), child[pick(1)], child[pick(2)], child[pick(3)], refused];
}

/** An instance of a class, whose prototype has a method under a symbol. */
export function instances() {
  class Kept {
    constructor(at) {
      this[pick(0)] = at;
      this[pick(1)] = [at];
    }
    [own[2]]() {
      return this[own[0]] + 1;
    }
  }
  const made = [new Kept(1), new Kept(2)];
  made[0][pick(2)] = () => "own";
  return made.map((one) => [names(one), one[pick(0)], one[pick(1)], one[pick(2)]()]);
}

/** Built-in objects, which hold some of the well-known symbols themselves. */
export function builtIns() {
  const list = [3, 4];
  const [iterator, tag] = [pick(3), pick(4)];
  const read = [typeof list[iterator], new Map()[tag], typeof ""[iterator], [][own[0]]];
  list[pick(0)] = "kept";
  return [read, names(list), list[own[0]], [...list]];
}
