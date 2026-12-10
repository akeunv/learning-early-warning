"""RFC 3339 timestamps as the JSON files of this package write them."""

from datetime import datetime


def to_rfc3339(moment: datetime) -> str:
    """The moment with its time zone offset, and `Z` for UTC.

    Raises ValueError for a moment without a time zone.
    """
    if moment.utcoffset() is None:
        raise ValueError(f"the moment has no time zone: {moment.isoformat()}")
    text = moment.isoformat()
    return text.removesuffix("+00:00") + "Z" if text.endswith("+00:00") else text
