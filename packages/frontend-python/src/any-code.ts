// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program does with a value of the type `Any`, written in Python without types (`generic.ts`): each operation asks
 * for the type of the value and raises what CPython raises. The other operand can be of any type.
 */
import type { ArithmeticOperator, OrderComparison } from "./syntax.js";

/** The names of the functions for operators. */
export const ORDERS: Readonly<Record<OrderComparison, string>> = {
  "<": "_less",
  "<=": "_at_most",
  ">": "_greater",
  ">=": "_at_least",
};
export const SUMS: Readonly<Partial<Record<ArithmeticOperator, string>>> = {
  "+": "_sum",
  "-": "_difference",
  "*": "_product",
  "/": "_quotient",
  "//": "_floor_quotient",
  "%": "_rest",
};

const inOrder = ([operator, name]: readonly [string, string]): string => `
def ${name}(left, right) -> bool:
    if isinstance(left, str) and isinstance(right, str):
        return left ${operator} right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return _number(left) ${operator} _number(right)
    if isinstance(left, list) and isinstance(right, list):
        for place in range(min(len(left), len(right))):
            if not _same(left[place], right[place]):
                return ${name}(left[place], right[place])
        return len(left) ${operator} len(right)
    raise TypeError("'${operator}' not supported between instances of '" + _type_name(left) + "' and '" + _type_name(right) + "'")
`;

/** What `+` and the others do for texts and lists, before the message for what they do not do. */
const OF_SEQUENCES: Readonly<Record<string, string>> = {
  "+": `
    if isinstance(left, str) and isinstance(right, str):
        return left + right
    if isinstance(left, list) and isinstance(right, list):
        return _joined(left, right)
    if isinstance(left, str):
        raise TypeError('can only concatenate str (not "' + _type_name(right) + '") to str')
    if isinstance(left, list):
        raise TypeError('can only concatenate list (not "' + _type_name(right) + '") to list')`,
  "*": `
    if isinstance(left, (str, list)) and isinstance(right, int):
        return _repeated(left, _whole(right))
    if isinstance(right, (str, list)) and isinstance(left, int):
        return _repeated(right, _whole(left))
    if isinstance(left, (str, list)):
        raise TypeError("can't multiply sequence by non-int of type '" + _type_name(right) + "'")
    if isinstance(right, (str, list)):
        raise TypeError("can't multiply sequence by non-int of type '" + _type_name(left) + "'")`,
  "%": `
    if isinstance(left, str):
        _unsupported("'%' between a text and what it formats")`,
};

const calculated = ([operator, name]: readonly [string, string]): string => `
def ${name}(left, right) -> Any:
    if isinstance(left, int) and isinstance(right, int):
        return _whole(left) ${operator} _whole(right)
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return _number(left) ${operator} _number(right)${OF_SEQUENCES[operator] ?? ""}
    raise TypeError("unsupported operand type(s) for ${operator}: '" + _type_name(left) + "' and '" + _type_name(right) + "'")
`;

/** `value` as one of the type that has the method, by the names of the functions. */
const WITH_METHODS: Readonly<Record<string, readonly [test: string, type: string]>> = {
  _dict_with: ["dict", "dict[str, Any]"],
  _list_with: ["list", "list[Any]"],
  _text_with: ["str", "str"],
};

const withMethods = ([name, [test, type]]: readonly [string, readonly [string, string]]): string => `
def ${name}(value, method) -> ${type}:
    if isinstance(value, ${test}):
        return value
    raise AttributeError("'" + _type_name(value) + "' object has no attribute '" + method + "'")
`;

export const ANY = `
def _text(value) -> str:
    return str(value)

def _repr(value) -> str:
    return repr(value)

def _same(left, right) -> bool:
    return left == right

def _whole(value) -> int:
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, int):
        return value
    return 0

def _number(value) -> float:
    if isinstance(value, float):
        return value
    return float(_whole(value))

def _negative(value) -> Any:
    if isinstance(value, float):
        return -value
    if isinstance(value, int):
        return -_whole(value)
    raise TypeError("bad operand type for unary -: '" + _type_name(value) + "'")

def _to_float(value) -> float:
    if isinstance(value, str):
        return float(value)
    if isinstance(value, (int, float)):
        return _number(value)
    raise TypeError("float() argument must be a string or a real number, not '" + _type_name(value) + "'")

def _int_with_base(value, base) -> int:
    if not isinstance(base, int):
        raise TypeError("'" + _type_name(base) + "' object cannot be interpreted as an integer")
    radix = _whole(base)
    if isinstance(value, str):
        return int(value, radix)
    if radix != 0 and not 2 <= radix <= 36:
        raise ValueError("int() base must be >= 2 and <= 36, or 0")
    raise TypeError("int() can't convert non-string with explicit base")

def _to_int(value) -> int:
    if isinstance(value, str):
        return int(value)
    if isinstance(value, float):
        return int(value)
    if isinstance(value, int):
        return _whole(value)
    raise TypeError("int() argument must be a string, a bytes-like object or a real number, not '" + _type_name(value) + "'")

def _length(value) -> int:
    if isinstance(value, str):
        return len(value)
    if isinstance(value, list):
        return len(value)
    if isinstance(value, dict):
        return len(value)
    raise TypeError("object of type '" + _type_name(value) + "' has no len()")

def _require_key(index) -> str:
    if isinstance(index, str):
        return index
    if isinstance(index, (list, dict)):
        raise TypeError("unhashable type: '" + _type_name(index) + "'")
    raise KeyError(index)

def _require_place(index, what) -> int:
    if isinstance(index, int):
        return _whole(index)
    if what == "string":
        raise TypeError("string indices must be integers, not '" + _type_name(index) + "'")
    raise TypeError("list indices must be integers or slices, not " + _type_name(index))

def _item(value, index) -> Any:
    if isinstance(value, dict):
        return value[_require_key(index)]
    if isinstance(value, list):
        return value[_require_place(index, "list")]
    if isinstance(value, str):
        return value[_require_place(index, "string")]
    raise TypeError("'" + _type_name(value) + "' object is not subscriptable")

def _part(value, start, stop) -> Any:
    if isinstance(value, list):
        return value[start:stop]
    if isinstance(value, str):
        return value[start:stop]
    if isinstance(value, dict):
        _unsupported("a slice of a dictionary")
    raise TypeError("'" + _type_name(value) + "' object is not subscriptable")

def _set_item(value, index, item) -> None:
    if isinstance(value, dict):
        if isinstance(index, str):
            value[index] = item
        elif isinstance(index, (list, dict)):
            raise TypeError("unhashable type: '" + _type_name(index) + "'")
        else:
            _unsupported("a key of a type other than str in an Any")
    elif isinstance(value, list):
        value[_require_place(index, "list")] = item
    else:
        raise TypeError("'" + _type_name(value) + "' object does not support item assignment")

def _delete_item(value, index) -> None:
    if isinstance(value, dict):
        del value[_require_key(index)]
    elif isinstance(value, list):
        del value[_require_place(index, "list")]
    else:
        negation = "doesn't" if isinstance(value, str) and isinstance(index, int) else "does not"
        raise TypeError("'" + _type_name(value) + "' object " + negation + " support item deletion")

def _contains(value, item) -> bool:
    if isinstance(value, dict):
        if isinstance(item, str):
            return item in value
        if isinstance(item, (list, dict)):
            raise TypeError("unhashable type: '" + _type_name(item) + "'")
        return False
    if isinstance(value, list):
        for each in value:
            if _same(each, item):
                return True
        return False
    if isinstance(value, (set, frozenset)):
        if isinstance(item, (list, dict)):
            raise TypeError("unhashable type: '" + _type_name(item) + "'")
        if isinstance(item, str):
            return item in value
        if isinstance(item, (int, float)):
            return _number(item) in value
        return False
    if isinstance(value, str):
        if isinstance(item, str):
            return item in value
        raise TypeError("'in <string>' requires string as left operand, not " + _type_name(item))
    raise TypeError("argument of type '" + _type_name(value) + "' is not iterable")

def _add_to(value, more) -> Any:
    # value += more
    if not isinstance(value, list):
        return _sum(value, more)
    if isinstance(more, list):
        value.extend(more)
    elif isinstance(more, (dict, str)):
        value.extend(_each(more))
    elif more is None or isinstance(more, (int, float)):
        raise TypeError("'" + _type_name(more) + "' object is not iterable")
    else:
        _unsupported("'+=' of a list and a value of this type")
    return value

def _multiply_by(value, count) -> Any:
    if isinstance(value, list):
        _unsupported("'*=' on a list, which changes it in place,")
    return _product(value, count)

def _text_for(value, message, none) -> str:
    # The argument of a method of texts; message has "?" for its type, and none is the name of None there.
    if isinstance(value, str):
        return value
    raise TypeError(message.replace("?", none if value is None else _type_name(value)))

def _text_or_none_for(value, message, none) -> str | None:
    if value is None:
        return None
    return _text_for(value, message, none)

def _int_for(value) -> int:
    if isinstance(value, int):
        return _whole(value)
    raise TypeError("'" + _type_name(value) + "' object cannot be interpreted as an integer")

def _place_or_none_for(value) -> int | None:
    if value is None:
        return None
    if isinstance(value, int):
        return _whole(value)
    raise TypeError("slice indices must be integers or None or have an __index__ method")

def _iterate_to_join(value):
    if not isinstance(value, (list, dict, str)):
        raise TypeError("can only join an iterable")
    return _each(value)

def _iterate(value):
    if not isinstance(value, (list, dict, str)):
        raise TypeError("'" + _type_name(value) + "' object is not iterable")
    return _each(value)

def _each(value) -> Iterator[Any]:
    if isinstance(value, list):
        yield from value
    elif isinstance(value, dict):
        yield from value
    elif isinstance(value, str):
        yield from value

def _listed(value) -> list[Any]:
    if isinstance(value, list):
        return value
    if not isinstance(value, (dict, str)):
        raise TypeError("cannot unpack non-iterable " + _type_name(value) + " object")
    return list(_each(value))

def _joined(left, right) -> list[Any]:
    # One of them can have elements of another type.
    items: list[Any] = []
    items.extend(left)
    items.extend(right)
    return items

def _repeated(value, count) -> Any:
    if isinstance(value, list):
        return value * count
    return _text(value) * count
${[...Object.entries(ORDERS).map(inOrder), ...Object.entries(SUMS).map(calculated), ...Object.entries(WITH_METHODS).map(withMethods)].join("")}`;
