"""Read daily counts and intensity levels from the public GitHub calendar."""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
import re
from urllib.request import Request, urlopen


CALENDAR_URL = "https://github.com/users/vigeni/contributions"


@dataclass(frozen=True)
class Day:
    date: date
    count: int
    level: int


class PublicCalendar(HTMLParser):
    def __init__(self):
        super().__init__()
        self.cells = {}
        self.labels = {}
        self.capture = None
        self.total_label = ""

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        identifier = attrs.get("id", "")
        if tag == "td" and "ContributionCalendar-day" in attrs.get("class", "").split():
            if not identifier or identifier in self.cells:
                raise ValueError("GitHub returned an invalid contribution cell ID")
            self.cells[identifier] = (date.fromisoformat(attrs["data-date"]), int(attrs["data-level"]))
        if tag == "tool-tip" and attrs.get("for", "").startswith("contribution-day-component-"):
            self.capture = attrs["for"]
            self.labels[self.capture] = ""
        if tag == "h2" and identifier == "js-contribution-activity-description":
            self.capture = "total"

    def handle_endtag(self, tag):
        if tag in {"tool-tip", "h2"}:
            self.capture = None

    def handle_data(self, data):
        if self.capture == "total":
            self.total_label += data
        elif self.capture is not None:
            self.labels[self.capture] += data


def read_calendar(markup):
    parser = PublicCalendar()
    parser.feed(markup)
    parser.close()
    days = []
    for identifier, (day, level) in parser.cells.items():
        label = parser.labels.get(identifier, "").strip()
        match = re.match(r"^(No|[0-9][0-9,]*) contributions? on ", label)
        if not match:
            raise ValueError(f"GitHub's contribution count is missing for {day}")
        count = 0 if match[1] == "No" else int(match[1].replace(",", ""))
        if level not in range(5) or (level == 0) != (count == 0):
            raise ValueError(f"GitHub returned an invalid contribution level for {day}")
        days.append(Day(day, count, level))
    days.sort(key=lambda entry: entry.date)

    if not 365 <= len(days) <= 372 or any(
        after.date - before.date != timedelta(days=1) for before, after in zip(days, days[1:])
    ):
        raise ValueError("GitHub did not return a complete, continuous contribution calendar")
    total = re.fullmatch(r"\s*([0-9][0-9,]*)\s+contributions?\s+in the last year\s*", parser.total_label)
    if total is None or int(total[1].replace(",", "")) != sum(day.count for day in days):
        raise ValueError("Daily counts do not match the total shown by GitHub")
    return days


def fetch_calendar():
    request = Request(CALENDAR_URL, headers={"Accept-Language": "en-US", "User-Agent": "vigeni-profile-readme"})
    with urlopen(request, timeout=30) as response:
        days = read_calendar(response.read().decode("utf-8"))

    today = datetime.now(timezone.utc).date()
    if abs(today - days[-1].date) > timedelta(days=1):
        raise ValueError("GitHub returned an outdated contribution calendar")
    return days
