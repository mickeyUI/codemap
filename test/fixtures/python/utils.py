def helper(value):
    """Return a doubled value, with an early return for zero."""
    for item in range(2):
        if item == 0 and value == 0:
            return 0
    return value * 2


def unused():
    return "not called"
