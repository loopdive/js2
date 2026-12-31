// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How many digits an element of a long number holds: the product of an element and a factor is exact. */
const LIMB = 10_000_000;

/**
 * `format(value, spec)` and `round`, written in Python without types (`generic.ts`). A number is written from the digits of its
 * exact value, so that every rounding is the one of CPython.
 */
export const FORMATS = `
def format(value, spec) -> str:
    if spec == "":
        return str(value)
    if value is None:
        raise TypeError("unsupported format string passed to NoneType.__format__")
    if isinstance(value, str):
        return _format_text(value, spec)
    if isinstance(value, bool):
        return _format_int(1 if value else 0, spec, "bool")
    if isinstance(value, int):
        return _format_int(value, spec, "int")
    if isinstance(value, float):
        return _format_float(value, spec, "float")
    raise TypeError("unsupported format string passed to " + _type_name(value) + ".__format__")

def _is_align(char) -> bool:
    return char in "<>=^"

def _digits_from(spec, place) -> int:
    while place < len(spec) and "0" <= spec[place] <= "9":
        place += 1
    return place

def _has(spec, place, char) -> bool:
    return place < len(spec) and spec[place] == char

def _count(digits) -> int:
    # The number, or -1 for none.
    size = digits.lstrip("0")
    if len(size) > 19 or len(size) == 19 and size > "9223372036854775807":
        raise ValueError("Too many decimal digits in format string")
    return int(digits) if digits != "" else -1

def _shown(code) -> str:
    number = ord(code)
    return code if 32 < number < 128 else "\\\\x" + _in_base(number, 16)

def _alignment(spec, align) -> tuple[str, str, bool, int]:
    # [[fill]align], and the place behind it.
    if len(spec) > 1 and _is_align(spec[1]):
        return spec[0], spec[1], True, 2
    if len(spec) > 0 and _is_align(spec[0]):
        return "", spec[0], True, 1
    return "", align, False, 0

def _counts(spec, place) -> tuple[int, str, int, int]:
    # [width][,_][.precision], and the place behind it.
    end = _digits_from(spec, place)
    width = _count(spec[place:end])
    group = ""
    if _has(spec, end, ",") or _has(spec, end, "_"):
        group = spec[end]
        end += 1
        if _has(spec, end, "_" if group == "," else ","):
            raise ValueError("Cannot specify both ',' and '_'.")
    if not _has(spec, end, "."):
        return width, group, -1, end
    place = end + 1
    end = _digits_from(spec, place)
    precision = _count(spec[place:end])
    if precision < 0:
        raise ValueError("Format specifier missing precision")
    return width, group, precision, end

def _parts(spec, align, code, type) -> tuple[str, str, str, bool, bool, int, str, int, str]:
    # [[fill]align][sign][z][#][0][width][,_][.precision][code]; align and code are what stands for none.
    is_number = align == ">"
    fill, align, has_align, place = _alignment(spec, align)
    sign = ""
    if place < len(spec) and spec[place] in "+- ":
        sign = spec[place]
        place += 1
    drops_sign = _has(spec, place, "z")
    if drops_sign:
        place += 1
    is_alternate = _has(spec, place, "#")
    if is_alternate:
        place += 1
    if fill == "" and _has(spec, place, "0"):
        fill = "0"
        if is_number and not has_align:
            align = "="
        place += 1
    width, group, precision, place = _counts(spec, place)
    if place + 1 < len(spec):
        raise ValueError("Invalid format specifier '" + spec + "' for object of type '" + type + "'")
    if place < len(spec):
        code = spec[place]
    if group != "" and code not in "deEfFgG%" and not (group == "_" and code in "boxX"):
        raise ValueError(f"Cannot specify '{group}' with '{_shown(code)}'.")
    return " " if fill == "" else fill, align, sign, drops_sign, is_alternate, width, group, precision, code

def _unknown_code(code, type) -> None:
    raise ValueError(f"Unknown format code '{_shown(code)}' for object of type '{type}'")

def _placed(text, fill, align, width) -> str:
    free = max(0, width - len(text))
    left = 0 if align == "<" else free // 2 if align == "^" else free
    return _repeated_text(fill, left) + text + _repeated_text(fill, free - left)

def _format_text(text, spec) -> str:
    fill, align, sign, drops_sign, is_alternate, width, group, precision, code = _parts(spec, "<", "s", "str")
    if code != "s":
        _unknown_code(code, "str")
    if sign != "":
        raise ValueError(("Space" if sign == " " else "Sign") + " not allowed in string format specifier")
    if drops_sign:
        raise ValueError("Negative zero coercion (z) not allowed in string format specifier")
    if is_alternate:
        raise ValueError("Alternate form (#) not allowed in string format specifier")
    if align == "=":
        raise ValueError("'=' alignment not allowed in string format specifier")
    return _placed(text if precision < 0 else text[:precision], fill, align, width)

def _grouped(digits, group, size, width) -> str:
    # Zeros in front count as digits, so a separator can stand between them.
    if group == "":
        return _repeated_text("0", width - len(digits)) + digits
    text = ""
    count = 0
    place = len(digits) - 1
    while place >= 0 or len(text) < width:
        if count == size:
            text = group + text
            count = 0
        text = (digits[place] if place >= 0 else "0") + text
        count += 1
        place -= 1
    return text

def _aligned(front, digits, rest, fill, align, width, group, size) -> str:
    # front: the sign and the prefix; digits: those in front of the point, if the number has any.
    if align == "=":
        free = width - len(front) - len(rest)
        if fill == "0" and digits != "":
            return front + _grouped(digits, group, size, free) + rest
        return front + _placed(_grouped(digits, group, size, 0), fill, ">", free) + rest
    return _placed(front + _grouped(digits, group, size, 0) + rest, fill, align, width)

def _signed(is_negative, sign) -> str:
    return "-" if is_negative else "" if sign == "-" else sign

def _format_int(value, spec, type) -> str:
    fill, align, sign, drops_sign, is_alternate, width, group, precision, code = _parts(spec, ">", "d", type)
    if code in "eEfFgG%":
        return _format_float(float(value), spec, type)
    if code not in "bcdoxXn":
        _unknown_code(code, type)
    if precision >= 0:
        raise ValueError("Precision not allowed in integer format specifier")
    if drops_sign:
        raise ValueError("Negative zero coercion (z) not allowed in integer format specifier")
    if code == "c":
        if sign != "":
            raise ValueError("Sign not allowed with integer format specifier 'c'")
        if is_alternate:
            raise ValueError("Alternate form (#) not allowed with integer format specifier 'c'")
        return _aligned("", "", _character_of(value), fill, align, width, group, 3)
    size = abs(value)
    front = _signed(value < 0, sign)
    if code == "d" or code == "n":
        return _aligned(front, str(size), "", fill, align, width, group, 3)
    digits = _in_base(size, 2 if code == "b" else 8 if code == "o" else 16)
    if code == "X":
        digits = digits.upper()
    return _aligned(front + ("0" + code if is_alternate else ""), digits, "", fill, align, width, group, 4)

def _character_of(code) -> str:
    if code < 0 or code > 1114111:
        raise OverflowError("%c arg not in range(0x110000)")
    return chr(code)

def _in_base(value, base) -> str:
    digits = ""
    while value >= base:
        digits = _hex(value % base) + digits
        value //= base
    return _hex(value) + digits

def _format_float(value, spec, type) -> str:
    fill, align, sign, drops_sign, is_alternate, width, group, precision, code = _parts(spec, ">", "", type)
    if code not in "eEfFgG%n":
        _unknown_code(code, type)
    return _float_field(value, fill, align, sign, drops_sign, is_alternate, width, group, precision, code, False)

def _complex_digits(value) -> str:
    text = str(value)
    return text[:-2] if text.endswith(".0") else text

def split_integer_text(hi, lo) -> str:
    sign = ""
    if hi < 0:
        sign = "-"
        hi = -hi
        if lo != 0:
            hi -= 1
            lo = 1000000000 - lo
    if hi == 0:
        return sign + str(lo)
    return sign + str(hi) + str(lo + 1000000000)[1:]

def complex_repr(x, y) -> str:
    imag = _complex_digits(y) + "j"
    if x == 0.0 and _with_sign(1.0, x) > 0.0:
        return imag
    return "(" + _complex_digits(x) + ("" if imag[0] == "-" else "+") + imag + ")"

def complex_format(x, y, spec) -> str:
    fill, align, sign, drops, alt, width, group, precision, code = _parts(spec, ">", "", "complex")
    if fill == "0":
        raise ValueError("Zero padding is not allowed in complex format specifier")
    if align == "=":
        raise ValueError("'=' alignment flag is not allowed in complex format specifier")
    if code not in "eEfFgGn":
        _unknown_code(code, "complex")
    only_imag = code == "" and x == 0.0 and _with_sign(1.0, x) > 0.0
    style = "g" if code == "" and precision >= 0 else code
    text = _float_field(y, " ", ">", sign if only_imag else "+", drops, alt, 0, group, precision, style, True) + "j"
    if not only_imag:
        text = _float_field(x, " ", ">", sign, drops, alt, 0, group, precision, style, True) + text
        if code == "":
            text = "(" + text + ")"
    return _placed(text, fill, align, width)

def _float_field(value, fill, align, sign, drops_sign, is_alternate, width, group, precision, code, component) -> str:
    if precision > 2147483647:
        raise ValueError("precision too big")
    size = _size(value) * (100.0 if code == "%" else 1.0)
    text = _text_of_size(size, code.lower(), precision, is_alternate)
    if component and code == "" and precision < 0 and text.endswith(".0"):
        text = text[:-1] if is_alternate else text[:-2]
    is_negative = value == value and _with_sign(1.0, value) < 0.0
    if drops_sign and is_negative and size < 1.0:
        mantissa, _, _ = text.partition("e")
        is_negative = mantissa.strip("0.") != ""
    if code == "%":
        text += "%"
    elif "E" <= code <= "G":
        text = text.upper()
    end = _digits_from(text, 0)
    return _aligned(_signed(is_negative, sign), text[:end], text[end:], fill, align, width, group, 3)

def _text_of_size(size, code, precision, is_alternate) -> str:
    if size != size:
        return "nan"
    if _is_infinite(size):
        return "inf"
    if code == "" and precision < 0:
        text = str(size)
        return text.replace("e", ".e") if is_alternate and "." not in text else text
    if precision < 0:
        precision = 6
    if code == "f" or code == "%":
        text = _fixed(size, precision)
        return text + "." if is_alternate and precision == 0 else text
    if code == "e":
        digits, exponent = _scientific(size, precision)
        return _with_exponent(digits, exponent, is_alternate)
    precision = max(1, precision)
    digits, exponent = _scientific(size, precision - 1)
    if not is_alternate:
        digits = digits[0] + digits[1:].rstrip("0")
    if exponent < -4 or exponent >= (precision - 1 if code == "" else precision):
        return _with_exponent(digits, exponent, is_alternate)
    if exponent < 0:
        return "0." + _repeated_text("0", -exponent - 1) + digits
    whole = digits[:exponent + 1].ljust(exponent + 1, "0")
    rest = digits[exponent + 1:]
    if rest == "" and code == "":
        rest = "0"
    return whole + "." + rest if rest != "" or is_alternate else whole

def _with_exponent(digits, exponent, is_alternate) -> str:
    text = digits[0] + ("." if len(digits) > 1 or is_alternate else "") + digits[1:]
    return text + ("e-" if exponent < 0 else "e+") + str(abs(exponent)).rjust(2, "0")

def _multiplied(limbs, factor, count, most) -> None:
    # With the factor count times, most of them at once.
    while count > 0:
        power = 1
        for _ in range(min(count, most)):
            power *= factor
        count -= most
        carry = 0
        for place in range(len(limbs)):
            product = limbs[place] * power + carry
            carry = product // ${LIMB}
            limbs[place] = product - carry * ${LIMB}
        if carry > 0:
            limbs.append(carry)

def _exact(size) -> tuple[str, int]:
    # The digits of the exact value, and how many of them stand behind the point.
    places = 0
    while _floor(size) != size:
        size *= 2.0
        places += 1
    doublings = 0
    while size >= 9007199254740992.0:
        size /= 2.0
        doublings += 1
    number = _whole(size)
    limbs: list[int] = []
    while number > 0:
        limbs.append(number % ${LIMB})
        number //= ${LIMB}
    _multiplied(limbs, 2, doublings, 20)
    # A half is five tenths.
    _multiplied(limbs, 5, places, 10)
    if len(limbs) == 0:
        return "0", 0
    limbs.reverse()
    digits = str(limbs[0])
    for place in range(1, len(limbs)):
        digits += str(limbs[place]).rjust(7, "0")
    return digits, places

def _rounded(digits, count) -> str:
    # The first count digits, to the nearest and else to the even one; one digit more if 9 becomes 10.
    if count < 0:
        return ""
    if count >= len(digits):
        return digits.ljust(count, "0")
    head = digits[:count]
    is_odd = count > 0 and digits[count - 1] in "13579"
    if digits[count] < "5" or digits[count] == "5" and not is_odd and digits[count + 1:].strip("0") == "":
        return head
    kept = head.rstrip("9")
    zeros = _repeated_text("0", count - len(kept))
    return kept[:-1] + str(int(kept[-1]) + 1) + zeros if kept != "" else "1" + zeros

def _fixed(size, precision) -> str:
    digits, places = _exact(size)
    digits = digits.rjust(places + 1, "0")
    digits = _rounded(digits, len(digits) - places + precision)
    point = len(digits) - precision
    return digits[:point] + "." + digits[point:] if precision > 0 else digits

def _scientific(size, precision) -> tuple[str, int]:
    digits, places = _exact(size)
    if size == 0.0:
        return _repeated_text("0", precision + 1), 0
    exponent = len(digits) - places - 1
    digits = _rounded(digits, precision + 1)
    if len(digits) > precision + 1:
        return digits[:-1], exponent + 1
    return digits, exponent

def round(value) -> int:
    if not isinstance(value, float):
        return int(value)
    low = int(_floor(value))
    rest = value - low
    return low + 1 if rest > 0.5 or rest == 0.5 and low % 2 == 1 else low

def round_to(value, places):
    return _round_float(value, places) if isinstance(value, float) else _round_int(int(value), places)

def _round_int(value, places) -> int:
    if places >= 0:
        return value
    if places < -16:
        return 0
    digits = str(abs(value)).rjust(1 - places, "0")
    result = _rounded(digits, len(digits) + places) + _repeated_text("0", -places)
    return -int(result) if value < 0 else int(result)

def _round_float(value, places) -> float:
    size = _size(value)
    if value != value or _is_infinite(size) or places > 323:
        return value
    digits, behind = _exact(size)
    digits = digits.rjust(behind + 1, "0")
    digits = _rounded(digits, len(digits) - behind + places)
    result = _number_of(digits + "e" + str(-places)) if digits != "" else 0.0
    if _is_infinite(result):
        raise OverflowError("rounded value too large to represent")
    return _with_sign(result, value)

def _int_for(value, code) -> int:
    # What %d and its like take.
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, int):
        return value
    if code == "d" or code == "i" or code == "u":
        if isinstance(value, float):
            return int(value)
        raise TypeError("%" + code + " format: a real number is required, not " + _type_name(value))
    raise TypeError("%" + code + " format: an integer is required, not " + _type_name(value))

def _float_for(value) -> float:
    # What %f and its like take.
    if isinstance(value, float):
        return value
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, int):
        return float(value)
    raise TypeError("must be real number, not " + _type_name(value))

def _character_for(value) -> str:
    if isinstance(value, str):
        if len(value) == 1:
            return value
    elif isinstance(value, bool):
        return _character_of(1 if value else 0)
    elif isinstance(value, int):
        return _character_of(value)
    raise TypeError("%c requires int or char")
`;
