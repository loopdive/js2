def total(values: list[float]) -> float:
    result = 0.0
    for value in values:
        result += value
    return result


def mean(values: list[float]) -> float:
    return total(values) / len(values)
