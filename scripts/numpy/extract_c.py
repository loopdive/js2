"""The functions that a program needs out of preprocessed C, with all that they use, as plain C.

NumPy's loops come out of its templates and headers with many thousand declarations around them. The C frontend of js2
reads the program text, so only what the wanted functions need is kept, and what only a compiler for real machines
understands (attributes, pragmas) is dropped.
"""

import re

_BRACKET = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[(){}\[\];]')
_NOISE = re.compile(r"\b(?:__extension__|__inline__|__inline|__restrict)\b|#[^\n]*")
_ATTRIBUTE = re.compile(r"\b__(?:attribute__|asm__)\b\s*(?:volatile\s*)?(?=\()")
_KEYWORDS = "char const double enum extern float if int long return short signed sizeof static struct union unsigned void".split()
_NAME = re.compile(r"\b[A-Za-z_]\w*\b")


def _without_attributes(text):
    text = _NOISE.sub(lambda found: "inline" if "inline" in found[0] else "", text)
    kept, start = [], 0
    for found in _ATTRIBUTE.finditer(text):
        if found.start() < start:
            continue
        kept.append(text[start : found.start()])
        depth = 0
        for start in range(found.end(), len(text)):
            depth += {"(": 1, ")": -1}.get(text[start], 0)
            if depth == 0:
                break
        start += 1
    return "".join(kept) + text[start:]


def _declarations(text):
    """The declarations of a file: each ends at a semicolon or at the brace behind a function's body."""
    start = depth = 0
    is_function = False
    for found in _BRACKET.finditer(text):
        mark = found[0]
        if mark in "([{":
            if mark == "{" and depth == 0:
                is_function = text[start : found.start()].rstrip().endswith(")")
            depth += 1
        elif mark in ")]}":
            depth -= 1
            if mark == "}" and depth == 0 and is_function:
                yield text[start : found.end()].strip()
                start = found.end()
        elif mark == ";" and depth == 0:
            yield text[start : found.end()].strip()
            start = found.end()


def _names(declaration):
    """What a declaration gives a meaning."""
    has_body = declaration.endswith("}")
    if declaration.startswith("typedef"):
        pointer = re.search(r"\(\s*\*?\s*(\w+)\s*\)\s*\(", declaration) if "{" not in declaration else None
        names = [pointer[1]] if pointer else re.findall(r"(\w+)\s*(?:\[[^]]*\]\s*)*;$", declaration)
        tag = re.match(r"typedef\s+(?:struct|union|enum)\s+(\w+)", declaration)
        return names + ([tag[1]] if tag and "{" in declaration else [])
    head = declaration.split("{")[0]
    tagged = re.match(r"\s*(struct|union|enum)\s+(\w+)?\s*$", head)
    if tagged:
        members = re.findall(r"\b([A-Za-z_]\w*)\b\s*(?:=|,|\})", declaration) if tagged[1] == "enum" else []
        return [tagged[2]] * bool(tagged[2]) + members
    head = head if has_body else declaration.split("=")[0]
    function = re.search(r"(\w+)\s*\(", head)
    if function:
        return [function[1]]
    return re.findall(r"(\w+)\s*(?:\[[^]]*\]\s*)*;?$", head.strip())


def _is_better(new, old):
    """A definition says more than a declaration."""
    return new.endswith("}") and old.endswith(";") and not old.startswith("typedef")


def _without_goto(function):
    """The frontend of js2 has no `goto`: the parts behind the labels become the cases of a repeated `switch`."""
    labels = re.findall(r"(?m)^(\w+):$", function)
    if "goto " not in function or not labels:
        return function
    head, rest = re.split(rf"(?m)^{labels[0]}:$", function, maxsplit=1)
    rest = re.sub(r"(?m)^(\w+):$", lambda found: f"case {labels.index(found[1])}:", rest)
    rest = re.sub(r"goto (\w+);", lambda found: f"{{ part = {labels.index(found[1])}; continue; }}", rest)
    return f"{head}int part = 0;\nfor (;;) switch (part) {{\ncase 0:{rest}}}"


def extracted(texts, wanted, provided=()):
    """The text of `wanted` and all that they need, in the order of `texts`. `provided`: names that are there already."""
    declarations = list(dict.fromkeys(each for text in texts for each in _declarations(_without_attributes(text))))
    places = {}
    for place, declaration in enumerate(declarations):
        for name in _names(declaration):
            if name not in places or _is_better(declaration, declarations[places[name]]):
                places[name] = place
    missing = [name for name in wanted if name not in places]
    assert not missing, f"not found: {missing}"
    needed, seen, open_names = set(), {*provided, *_KEYWORDS}, list(wanted)
    while open_names:
        name = open_names.pop()
        if name in seen:
            continue
        seen.add(name)
        place = places.get(name)
        if place is not None and place not in needed:
            needed.add(place)
            open_names += _NAME.findall(declarations[place])
    return "\n".join(re.sub(r"\n\s*\n+", "\n", _without_goto(declarations[place])) for place in sorted(needed)) + "\n"
