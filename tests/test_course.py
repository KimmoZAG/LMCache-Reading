"""Verify the order a learner sees. Run after the Zensical build."""

from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import re
import tomllib
import unittest
from urllib.parse import unquote, urljoin, urlsplit


ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
SITE = ROOT / "site"


def flatten_nav(entries):
    for entry in entries:
        for value in entry.values():
            if isinstance(value, list):
                yield from flatten_nav(value)
            else:
                yield value


def route(page):
    stem = PurePosixPath(page).with_suffix("")
    if stem.name == "index":
        return "" if stem.parent == PurePosixPath(".") else f"{stem.parent}/"
    return f"{stem}/"


class CoursePage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = {}
        self.anchors = set()
        self.hrefs = []

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if "id" in attributes:
            self.anchors.add(attributes["id"])
        if tag != "a" or "href" not in attributes:
            return
        self.hrefs.append(attributes["href"])
        classes = attributes.get("class", "").split()
        for direction in ("prev", "next"):
            if f"md-footer__link--{direction}" in classes:
                self.links.setdefault(direction, []).append(attributes["href"])


class CoursePathTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        config = tomllib.loads((ROOT / "zensical.toml").read_text(encoding="utf-8"))
        cls.nav = config["project"]["nav"]
        cls.base = config["project"]["site_url"]
        cls.pages = list(flatten_nav(cls.nav))

    def test_home_has_one_learning_button(self):
        home = (DOCS / "index.md").read_text(encoding="utf-8")
        buttons = re.findall(r"\]\(([^)]+)\)\{\s+\.md-button\b", home)
        self.assertEqual(buttons, ["start/roadmap.md"])
        self.assertEqual(self.pages[:2], ["index.md", "start/roadmap.md"])

    def test_roadmap_matches_navigation_order(self):
        roadmap = (DOCS / "start/roadmap.md").read_text(encoding="utf-8")
        after_heading = roadmap.partition("## 课程顺序 { #course-order }\n")[2]
        lesson_list = after_heading.partition("\n## ")[0]
        links = re.findall(r"\]\(\.\./([^)]+\.md)\)", lesson_list)
        appendix = set(flatten_nav(entry for entry in self.nav if "附录" in entry))
        lesson_pages = [page for page in self.pages[2:] if page not in appendix]
        self.assertEqual(links, lesson_pages)
        self.assertEqual(len(self.pages), len(set(self.pages)))
        overview = lesson_pages.index("concepts/mp.md")
        self.assertEqual(
            lesson_pages[overview + 1 : overview + 8],
            [
                "internals/lookup.md", "internals/prefill.md", "internals/store.md",
                "internals/publish.md", "internals/lookup-hit.md", "internals/allocate.md",
                "internals/retrieve.md",
            ],
        )

    def test_exercises_follow_their_chapters(self):
        catalog = (DOCS / "interactive.md").read_text(encoding="utf-8")
        links = re.findall(r'\]\(([^#)]+)#([^)]+)\)\{ data-lm-link="([^"]+)" \}', catalog)
        placement = []
        for page, _, exercise in links:
            document = (DOCS / page).read_text(encoding="utf-8")
            placement.append((self.pages.index(page), document.index(f'data-lm-module="{exercise}"')))
        self.assertEqual(len(placement), 24)
        self.assertEqual(placement, sorted(placement))
        self.assertEqual([exercise for _, _, exercise in links[4:12]], [
            "mp-trace", "lookup-cold", "prefill-kv", "store-chunks",
            "counter-trace", "lookup-prefix", "allocate-pages", "retrieve-chunks",
        ])
        for page, anchor, exercise in links:
            html = (SITE / route(page) / "index.html").read_text(encoding="utf-8")
            self.assertIn(f'id="{anchor}"', html)
            self.assertEqual(html.count(f'data-lm-module="{exercise}"'), 1)

    def test_rendered_lesson_links_and_fragments(self):
        pages = {}
        for page in self.pages:
            parser = CoursePage()
            parser.feed((SITE / route(page) / "index.html").read_text(encoding="utf-8"))
            pages[urljoin(self.base, route(page))] = parser
        for address, parser in pages.items():
            for href in parser.hrefs:
                url = urlsplit(urljoin(address, href))
                target = url._replace(query="", fragment="").geturl()
                if not target.startswith(self.base) or not target.endswith("/"):
                    continue
                with self.subTest(page=address, link=href):
                    self.assertIn(target, pages)
                    if url.fragment:
                        self.assertTrue(unquote(url.fragment) in pages[target].anchors, href)

    def test_rendered_footers_link_to_adjacent_pages(self):
        for index, page in enumerate(self.pages):
            with self.subTest(page=page):
                address = urljoin(self.base, route(page))
                parser = CoursePage()
                parser.feed((SITE / route(page) / "index.html").read_text(encoding="utf-8"))

                wanted = {}
                if index > 0:
                    wanted["prev"] = [urljoin(self.base, route(self.pages[index - 1]))]
                if index + 1 < len(self.pages):
                    wanted["next"] = [urljoin(self.base, route(self.pages[index + 1]))]
                actual = {
                    direction: [urljoin(address, link) for link in hrefs]
                    for direction, hrefs in parser.links.items()
                }
                self.assertEqual(actual, wanted)


if __name__ == "__main__":
    unittest.main()
