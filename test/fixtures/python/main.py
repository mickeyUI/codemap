"""Small Python fixture used only as static input."""

from utils import helper
import requests
import os


def main():
    """Run the sample calculation."""
    if helper(2):
        return helper(3)
    return 0


async def fetch_value():
    try:
        value = await helper(4)
    except ValueError:
        return None
    return value


if __name__ == "__main__":
    main()
