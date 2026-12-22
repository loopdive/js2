// PROBE ONLY: a minimal self-hosted Temporal.PlainTime in plain script form, to test the mechanism
// (class + WeakMap slots + defineProperty) on the Prepared path. Not product code.
var __temporalSlots = new WeakMap();
function __toIntegerWithTruncation(value) {
  const number = Number(value);
  if (number !== number) throw new RangeError("NaN is not a valid integer");
  if (number === Infinity || number === -Infinity) throw new RangeError("infinity is out of range");
  const truncated = Math.trunc(number);
  return truncated === 0 ? 0 : truncated;
}
function __rejectTime(value, min, max) {
  if (value < min || value > max) throw new RangeError("value out of range");
}
function __plainTimeSlots(receiver) {
  const slots = typeof receiver === "object" && receiver !== null ? __temporalSlots.get(receiver) : undefined;
  if (slots === undefined) throw new TypeError("not a Temporal.PlainTime");
  return slots;
}
function __pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}
class __PlainTime {
  constructor(hour = 0, minute = 0, second = 0, millisecond = 0, microsecond = 0, nanosecond = 0) {
    const h = hour === undefined ? 0 : __toIntegerWithTruncation(hour);
    const mi = minute === undefined ? 0 : __toIntegerWithTruncation(minute);
    const s = second === undefined ? 0 : __toIntegerWithTruncation(second);
    const ms = millisecond === undefined ? 0 : __toIntegerWithTruncation(millisecond);
    const us = microsecond === undefined ? 0 : __toIntegerWithTruncation(microsecond);
    const ns = nanosecond === undefined ? 0 : __toIntegerWithTruncation(nanosecond);
    __rejectTime(h, 0, 23);
    __rejectTime(mi, 0, 59);
    __rejectTime(s, 0, 59);
    __rejectTime(ms, 0, 999);
    __rejectTime(us, 0, 999);
    __rejectTime(ns, 0, 999);
    __temporalSlots.set(this, { hour: h, minute: mi, second: s, millisecond: ms, microsecond: us, nanosecond: ns });
  }
  get hour() {
    return __plainTimeSlots(this).hour;
  }
  get minute() {
    return __plainTimeSlots(this).minute;
  }
  get second() {
    return __plainTimeSlots(this).second;
  }
  get millisecond() {
    return __plainTimeSlots(this).millisecond;
  }
  get microsecond() {
    return __plainTimeSlots(this).microsecond;
  }
  get nanosecond() {
    return __plainTimeSlots(this).nanosecond;
  }
  valueOf() {
    throw new TypeError("use compare() or equals() to compare Temporal.PlainTime");
  }
  toJSON() {
    var t = __plainTimeSlots(this);
    return __pad2(t.hour) + ":" + __pad2(t.minute) + ":" + __pad2(t.second);
  }
}
Object.defineProperty(__PlainTime, "name", {
  value: "PlainTime",
  writable: false,
  enumerable: false,
  configurable: true,
});
var Temporal = {};
Object.defineProperty(Temporal, "PlainTime", {
  value: __PlainTime,
  writable: true,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(Temporal, Symbol.toStringTag, {
  value: "Temporal",
  writable: false,
  enumerable: false,
  configurable: true,
});
