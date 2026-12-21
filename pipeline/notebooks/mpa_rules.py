"""Area rules for California's MPAs from the text of CCR Title 14 §632(b) → src/fishtopo/mpa_rules.json (ADR-055).

The regulation is one long page that changes every few years, so this is run by hand, not by the build:
save https://www.law.cornell.edu/regulations/california/14-CCR-632 as HTML, then

    uv run python notebooks/mpa_rules.py 14-CCR-632.html YYYY-MM-DD   (the day it was saved)

and read the diff of the JSON. The wording stays the regulation's; only citations and boundaries go."""

import html
import json
import re
import sys
from pathlib import Path

DEST = Path(__file__).parents[1] / "src/fishtopo/mpa_rules.json"


def page_text(raw: str) -> str:
    raw = re.sub(r"(?s)<(script|style).*?</\1>", "", raw)
    raw = re.sub(r"(?i)<(br|/p|/li|/h\d|/tr|/div)[^>]*>", " ", raw)
    text = " ".join(html.unescape(re.sub(r"<[^>]+>", "", raw)).split())
    start = text.index("(1) Pyramid Point State Marine Conservation Area")
    return text[start : text.index("Notes Cal. Code Regs", start)]


def split_numbered(text: str, marks: list[str]) -> list[str]:
    """`text` cut at each of `marks` in turn, as far as they go ("(A) … (B) …" → two pieces)."""
    at = []
    pos = 0
    for m in marks:
        # A mark opens a sentence, so a capital follows; after "subsection 632(b)(3)(C)" none does.
        hit = re.compile(rf"{re.escape(m)}\s*(?=[A-Z])").search(text, pos)
        if not hit:
            break
        at.append(hit)
        pos = hit.end()
    ends = [h.start() for h in at[1:]] + [len(text)]
    return [text[h.end() : e].strip() for h, e in zip(at, ends, strict=False)]


def tidy(s: str) -> str:
    s = re.sub(r"\s*\[(?:sub)?sections?[^\]]*\]", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+([,;.])", r"\1", s)
    return s.strip()


def exceptions(s: str) -> list[str]:
    """What a take ban (or a reserve) lets through: "apply, with the following specified exceptions: 1. …"."""
    _, sep, rest = s.partition("specified exception")
    if not sep:
        return []
    rest = rest.partition(":")[2].strip()
    items = (
        split_numbered(rest, [f"{i}." for i in range(1, 20)])
        if rest.startswith("1.")
        else [rest]
    )
    return [i[0].upper() + i[1:] for i in items]


def parse(text: str) -> dict[str, dict]:
    """§632(b) number → name, `allowed` (exceptions to the ban on take) and `other` (tribal exemptions,
    boating, access, closures). (A) is always the boundary: left out."""
    out = {}
    for n, sec in enumerate(split_numbered(text, [f"({i})" for i in range(1, 400)]), 1):
        if sec.startswith("Repealed"):
            continue
        name = re.match(
            r"(.*?(?:State Marine (?:Conservation Area|Reserve|Park|Recreational Management Area)"
            r"|Special Closure))",
            sec,
        )
        subs = [tidy(s) for s in split_numbered(sec, [f"({c})" for c in "ABCDEFGHIJ"])]
        if not name or len(subs) < 2:
            raise SystemExit(f"(b)({n}) doesn't parse: {sec[:200]}")
        allowed, other = [], []
        for s in subs[1:]:
            if s.startswith("Area restrictions defined in"):
                for e in exceptions(s):
                    (other if "federally recognized tribe" in e else allowed).append(e)
            else:
                other.append(s)
        out[str(n)] = {"name": name[1], "allowed": allowed, "other": other}
    return out


if __name__ == "__main__":
    src, checked = sys.argv[1:]
    areas = parse(page_text(Path(src).read_text()))
    DEST.write_text(
        json.dumps({"checked": checked, "areas": areas}, indent=1, ensure_ascii=False)
        + "\n"
    )
    print(f"{len(areas)} areas → {DEST}")
