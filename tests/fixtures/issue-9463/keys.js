// Each function cuts the names of its properties out of `text`, so that no name is known to the compiler.
function words(text) {
  const all = [];
  let start = 0;
  for (let at = 0; at <= text.length; at++) {
    if (at === text.length || text[at] === " ") {
      all.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return all;
}

const listed = (object) => Object.keys(object).map((key) => key + "=" + String(object[key]));

/** The order of the keys, a second store under an equal name, and a name that Object.prototype has too. */
export function order(text) {
  const made = {};
  words(text).forEach((word, at) => {
    made[word] = at;
  });
  return [listed(made), made.one, made["t" + "wo"], made.constructor, {}.constructor === Object];
}

/** Enough names to grow the table several times, with some deleted in between. */
export function growth(text) {
  const made = {};
  for (let round = 0; round < 40; round++) {
    for (const word of words(text)) made[word + round] = round;
    if (round % 3 === 0) delete made["one" + round];
  }
  return [Object.keys(made).length, made.one3, made.one4, made.two39, Object.keys(made).slice(0, 20)];
}

/** Every new property is writable, enumerable and configurable. */
export function attributes(text) {
  const made = {};
  const [first] = words(text);
  made[first] = 1;
  const { writable, enumerable, configurable, value } = Object.getOwnPropertyDescriptor(made, first);
  return [writable, enumerable, configurable, value];
}

/** A setter, a getter alone and a read-only property of a prototype each decide what the store does. */
export function inherited(text) {
  const [first, second, third, fourth] = words(text);
  const seen = [];
  const parent = Object.defineProperty({}, first, { set: (value) => void seen.push(value) });
  Object.defineProperty(parent, second, { value: "fixed" });
  Object.defineProperty(parent, third, { get: () => "got", configurable: true });
  const child = Object.create(Object.create(parent));
  const refused = [];
  for (const name of [first, second, third, fourth]) {
    try {
      child[name] = "new";
    } catch (error) {
      refused.push(name + (error instanceof TypeError));
    }
  }
  return [seen, Object.keys(child), child[second], child[third], child[fourth], refused];
}

/** An object that takes no new property. */
export function closed(text) {
  return [Object.freeze, Object.seal, Object.preventExtensions].map((close) => {
    const made = close({ one: 1 });
    let refused = 0;
    for (const word of words(text)) {
      try {
        made[word] = "new";
      } catch {
        refused++;
      }
    }
    return [listed(made), refused];
  });
}

/** Receivers that are no ordinary object. */
export function others(text) {
  const made = [[], new Map(), () => 0, new String("ab"), Object.create(null)];
  return made.map((object) => {
    for (const word of words(text)) if (word !== "constructor") object[word] = word.length;
    return [Object.keys(object), object.one, object.length];
  });
}

/** Names read from JSON, put together from characters, and numbers and symbols beside them. */
export function sources(text) {
  const made = JSON.parse('{"one":1,"two":{"three":3}}');
  made[String.fromCharCode(111, 110, 101)] += 1;
  made[words(text)[2]] = "three";
  const mark = Symbol("mark");
  made[mark] = "symbol";
  made[1.5] = "number";
  return [JSON.stringify(made), made[mark], made["1.5"]];
}

/** A receiver other than the target, and a prototype that gets the name after the object did without it. */
export function receivers(text) {
  const [first, second] = words(text);
  const target = {};
  const receiver = {};
  Reflect.set(target, first, 1, receiver);
  const parent = {};
  const [before, after] = [Object.create(parent), Object.create(parent)];
  before[second] = 1;
  const seen = [];
  Object.defineProperty(parent, second, { set: (value) => void seen.push(value) });
  before[second] = 2;
  after[second] = 3;
  return [listed(target), listed(receiver), listed(before), listed(after), seen];
}

/** An array of numbers keeps names that are indices to itself. */
export function numbers(text) {
  const made = new Uint8Array(3);
  for (const word of words(text)) made[word] = 5;
  return [Object.keys(made), made.length, made.one];
}
