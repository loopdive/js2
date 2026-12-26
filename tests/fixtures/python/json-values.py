# Values whose type only the run knows, and the module json.
import json
from json import JSONDecodeError, dumps
from typing import Any


def doubled(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: doubled(each) for key, each in value.items()}
    if isinstance(value, list):
        return [doubled(each) for each in value]
    return value * 2 if isinstance(value, (int, float, str)) else value


def attempt(name: str, left: Any, right: Any) -> None:
    try:
        if name == "+":
            print(left + right)
        elif name == "*":
            print(left * right)
        elif name == "/":
            print(left / right)
        elif name == "<":
            print(left < right)
        elif name == "in":
            print(left in right)
        elif name == "[]":
            print(left[right])
        elif name == "for":
            for each in left:
                print(each, end=" ")
            print()
        elif name == "get":
            print(left.get("a"))
        elif name == "float":
            print(float(left), int(left))
        elif name == "unpack":
            first, second = left
            print(first, second)
    except Exception as error:
        print(name, error)


values: list[Any] = [3, 2.5, "ab", [1, "x"], {"a": None}, None, True, "12"]
for name in ["+", "*", "/", "<", "in", "[]", "for", "get", "float", "unpack"]:
    for left in values:
        for right in (2, "a", None):
            attempt(name, left, right)

config = json.loads('{"name": "demo", "sizes": [1, 2.5, -3e2], "nested": {"on": true, "off": null}}')
print(config)
print(doubled(config))
title: str = config["name"]
print(title + "!", len(config["sizes"]), config["sizes"][0] + 1, config["nested"]["off"] is None)
config["sizes"].append({"x": []})
config["nested"]["more"] = [1, 2]
config["nested"]["more"][0] += 5
del config["name"]
for key in config:
    print(key, config[key])
print(config["sizes"][1:3], sorted(config["nested"]["more"], reverse=True), config.get("none", "default"))
print(json.loads(json.dumps(config)) == config, config["sizes"] == [1, 2.5, -300.0, {"x": []}])

person = {"name": "Ada", "tags": ["x", "\u20ac\n"], "n": 3, "sub": {"a": [], "b": {}}, "none": None}
print(json.dumps(person))
print(json.dumps(person, indent=2, sort_keys=True, ensure_ascii=False))
print(json.dumps(person, separators=(",", ":")), json.dumps([1, [2]], indent="\t"), dumps([]), dumps({}))
print(dumps((1, "a", None)), dumps({1: 2.0}), dumps({True: 1e22}), dumps({0.5: 5e-324}), dumps(None))
print(dumps([float("inf"), -float("inf"), float("nan")]), json.loads("[NaN, Infinity, -Infinity, -0, -0.0]"))
rows = [{"id": 1, "v": 2.5}, {"id": 2, "v": None}]
for row in rows:
    print(row["id"], row["v"])
print(dumps(rows), [1, 2.5, "a"], {1: "a", "b": 2}, [[1], ["a"], []], [None] * 2)

damaged = ["", "{", "[1,", "[1,]", '{"a"', '{"a":1,}', "{a:1}", '"abc', '"a\\x"', '"a\\u12g4"', '"a\tb"', "1 2", "-", "01"]
for text in damaged + ["1.", "1e", "nul", "[1 2]", "[1,\n 2,\n x]", "\ufeff1", '"\\"\\\\\\/\\b\\f\\n\\r\\t\\u20AC"']:
    try:
        print(json.loads(text))
    except json.JSONDecodeError as error:
        print(error)
try:
    json.loads("x")
except (KeyError, JSONDecodeError):
    print("no JSON")
try:
    dumps(0.5 - float("inf"), allow_nan=False)
except ValueError as error:
    print(error)
try:
    dumps({(1, 2): 3})
except TypeError as error:
    print(error)

for text in ["12", " -7 ", "+1_000", "1__0", "", "1.5", "_1"]:
    try:
        print(int(text))
    except ValueError as error:
        print(error)
for text in ["12", " -7.25 ", "+1_000.5e-3", ".5", "5.", ".", "1e", "inf", "-Infinity", "nan", "1e400", "5e-324"]:
    try:
        print(float(text))
    except ValueError as error:
        print(error)
print(ord("a"), chr(8364), "ab" * 3, 2 * [1, 2], [1] + [2, 3], list((1, 2)), sum((1, 2, 3)), 5 if title else "x")
