"""[INPUT]: 依赖临时书源、生成页面夹具与 check_docs 的公开入口。
[OUTPUT]: 验证导航条目、路径碰撞及生成页面检查。
[POS]: 在脚本单元测试中覆盖 mdBook 发布门禁。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""

import contextlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import check_docs


class DocumentationTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory).resolve()
        self.source = self.root / 'docs'
        self.output = self.root / 'book'
        self.source.mkdir()
        self.output.mkdir()
        self.summary = self.source / 'SUMMARY.md'
        self.summary.write_text('# Summary\n\n- [Home](README.md)\n- [Deploy](deploy.md)\n')
        for name in ('README.md', 'deploy.md', '404.md'):
            (self.source / name).write_text('# Documentation\n')
        (self.output / 'index.html').write_text('<a href="deploy.html#install">Deploy</a>')
        (self.output / 'deploy.html').write_text('<h1 id="install">Install</h1>')
        for name in ('404.html', 'mermaid.min.js', 'mermaid-init.js', 'searchindex.js'):
            (self.output / name).touch()
        self.enterContext(patch.multiple(check_docs, ROOT=self.root, SOURCE=self.source, OUTPUT=self.output))

    def append_chapter(self, link):
        with self.summary.open('a') as summary:
            summary.write(f'- [Extra]({link})\n')

    def check(self):
        errors = io.StringIO()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(errors):
            return check_docs.main(), errors.getvalue()

    def test_accepts_complete_book(self):
        self.assertEqual(self.check(), (0, ''))

    def test_duplicate_canonical_chapter_names_both_entries(self):
        self.append_chapter('deploy.md')
        self.append_chapter('./%64eploy.md')
        status, errors = self.check()
        self.assertEqual(status, 1)
        self.assertIn('SUMMARY.md:5: deploy.md: duplicate chapter', errors)
        self.assertIn('SUMMARY.md:6: ./%64eploy.md: duplicate chapter', errors)
        self.assertEqual(errors.count('already listed at SUMMARY.md:4: deploy.md'), 2)

    def test_rejects_external_source_path(self):
        (self.root / 'outside.md').touch()
        self.append_chapter('%2E%2E/outside.md')
        status, errors = self.check()
        self.assertEqual(status, 1)
        self.assertIn('SUMMARY.md:5: %2E%2E/outside.md: chapter escapes', errors)

    def test_rejects_chapters_that_share_generated_path(self):
        (self.source / 'index.md').touch()
        self.append_chapter('index.md')
        status, errors = self.check()
        self.assertEqual(status, 1)
        self.assertIn('SUMMARY.md:5: index.md: generates the same index.html as SUMMARY.md:3: README.md', errors)

    def test_lowercase_readme_uses_index_output(self):
        (self.source / 'README.md').unlink()
        (self.source / 'readme.md').write_text('# Documentation\n')
        self.summary.write_text(self.summary.read_text().replace('README.md', 'readme.md'))
        self.assertEqual(self.check(), (0, ''))

    def test_first_chapter_reserves_the_landing_page(self):
        (self.source / 'README.md').rename(self.source / 'guide.md')
        self.summary.write_text(self.summary.read_text().replace('README.md', 'guide.md'))
        (self.output / 'guide.html').touch()
        self.assertEqual(self.check(), (0, ''))
        (self.source / 'index.md').touch()
        self.append_chapter('index.md')
        status, errors = self.check()
        self.assertEqual(status, 1)
        self.assertIn('SUMMARY.md:5: index.md: generates the same index.html as SUMMARY.md:3: guide.md', errors)

    def test_checks_absent_chapter_asset_and_anchor(self):
        (self.output / 'deploy.html').write_text('<a href="#oops">Broken anchor</a>')
        (self.output / 'index.html').write_text('<img src="chart.svg">')
        (self.source / 'helm.md').touch()
        self.append_chapter('helm.md')
        status, errors = self.check()
        self.assertEqual(status, 1)
        self.assertIn('Missing generated chapter: helm.html', errors)
        self.assertIn('missing target: chart.svg', errors)
        self.assertIn('missing anchor: #oops', errors)
