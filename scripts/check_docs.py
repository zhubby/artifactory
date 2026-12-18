#!/usr/bin/env python3
"""[INPUT]: 依赖文档目录、导航和 mdBook 生成结果。
[OUTPUT]: 校验导航覆盖、条目唯一性、生成路径和本地链接。
[POS]: 文档发布前的只读完整性检查入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""

from html.parser import HTMLParser
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'docs'
OUTPUT = ROOT / 'web/public/docs'


class Page(HTMLParser):
    def __init__(self, content):
        super().__init__()
        self.ids = set()
        self.links = []
        self.feed(content)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get('id'):
            self.ids.add(attrs['id'])
        for attribute in ('href', 'src'):
            if attrs.get(attribute):
                self.links.append(attrs[attribute])


def generated_path(chapter):
    if chapter.name.lower() == 'readme.md':
        return chapter.with_name('index.html')
    return chapter.with_suffix('.html')


def read_chapters(source, errors):
    chapters = {}
    outputs = {}
    summary = source / 'SUMMARY.md'
    for line_number, line in enumerate(summary.read_text().splitlines(), 1):
        for link in re.findall(r'\]\(([^)#]+\.md)\)', line):
            entry = f'SUMMARY.md:{line_number}: {link}'
            chapter = (source / unquote(link)).resolve()
            if not chapter.is_relative_to(source):
                errors.append(f'{entry}: chapter escapes the source book')
                continue
            relative = chapter.relative_to(source)
            if relative in chapters:
                errors.append(f'{entry}: duplicate chapter already listed at {chapters[relative]}')
                continue
            if not chapters:
                outputs[Path('index.html')] = entry
            chapters[relative] = entry
            output = generated_path(relative)
            first = outputs.setdefault(output, entry)
            if first != entry:
                errors.append(f'{entry}: generates the same {output} as {first}')
    return chapters


def main():
    errors = []
    chapters = read_chapters(SOURCE, errors)
    expected = {path.relative_to(SOURCE) for path in SOURCE.rglob('*.md')}
    expected -= {Path('SUMMARY.md'), Path('404.md')}
    for path in sorted(expected - chapters.keys()):
        errors.append(f'{(SOURCE / path).relative_to(ROOT)} is missing from SUMMARY.md')
    for path in sorted(chapters.keys() - expected):
        errors.append(f'{chapters[path]}: unknown chapter')

    pages = {path: Page(path.read_text()) for path in OUTPUT.rglob('*.html')}
    for name in ('index.html', '404.html', 'mermaid.min.js', 'mermaid-init.js', 'searchindex.js'):
        if not (OUTPUT / name).is_file():
            errors.append(f'Missing generated documentation file: {name}')
    for chapter in chapters:
        generated = generated_path(chapter)
        if not (OUTPUT / generated).is_file():
            errors.append(f'Missing generated chapter: {generated}')

    checked = 0
    for source, page in pages.items():
        for link in page.links:
            parsed = urlsplit(link)
            if parsed.scheme or parsed.netloc or link == '#':
                continue
            path = unquote(parsed.path)
            if path == '/':
                continue  # Explicit return to the control-plane console.
            if path.startswith('/docs/'):
                target = OUTPUT / path.removeprefix('/docs/')
            elif path.startswith('/'):
                errors.append(f'{source.relative_to(OUTPUT)}: link escapes /docs: {link}')
                continue
            else:
                target = source.parent / path if path else source
            target = target.resolve()
            if target.is_dir():
                target /= 'index.html'
            checked += 1
            if not target.is_relative_to(OUTPUT):
                errors.append(f'{source.relative_to(OUTPUT)}: link escapes the book: {link}')
            elif not target.is_file():
                errors.append(f'{source.relative_to(OUTPUT)}: missing target: {link}')
            elif parsed.fragment and target in pages and unquote(parsed.fragment) not in pages[target].ids:
                errors.append(f'{source.relative_to(OUTPUT)}: missing anchor: {link}')

    if errors:
        print('\n'.join(errors), file=sys.stderr)
        return 1
    print(f'Documentation verified: {len(chapters)} chapters, {len(pages)} HTML pages, {checked} local links and assets.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
