# -*- coding: utf-8 -*-
"""hifi HTML 轨浏览器生命周期护栏（2026-12-14）。

缺陷：``ChartExporter.to_pdf / to_svg`` 只在**成功路径**末尾 ``await browser.close()``。
一旦中间任一步抛错（页面加载超时 / 选择器不存在 / 字体注入后渲染异常），
Chromium 进程就没人关：``async with async_playwright()`` 退出时并不保证浏览器子进程
已被优雅关闭，长跑服务会累积僵尸浏览器（内存与句柄双泄漏），且下一次渲染可能
因为资源耗尽继续失败。

判定口径：用假 Playwright 让 ``page.set_content`` 抛错，断言
① 异常照常上抛（不吞）；② ``browser.close()`` **仍被调用**（try/finally）。
旧实现下第 ② 条必红。
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest


class _FakePage:
    def __init__(self, *, fail_on: str) -> None:
        self._fail_on = fail_on

    async def set_content(self, *args, **kwargs):  # noqa: ANN002, ANN003
        if self._fail_on == "set_content":
            raise RuntimeError("页面加载失败（模拟渲染异常）")

    async def wait_for_timeout(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def pdf(self, *args, **kwargs):  # noqa: ANN002, ANN003
        if self._fail_on == "pdf":
            raise RuntimeError("PDF 输出失败（模拟）")

    async def eval_on_selector(self, *args, **kwargs):  # noqa: ANN002, ANN003
        if self._fail_on == "eval":
            raise RuntimeError("SVG 提取失败（模拟）")
        return "<svg><path d='M0 0'/></svg>"


class _FakeBrowser:
    def __init__(self, *, fail_on: str) -> None:
        self.close_calls = 0
        self._fail_on = fail_on

    async def new_page(self, **kwargs):  # noqa: ANN003
        return _FakePage(fail_on=self._fail_on)

    async def close(self) -> None:
        self.close_calls += 1


class _FakePlaywright:
    def __init__(self, browser: _FakeBrowser) -> None:
        self.chromium = self
        self._browser = browser

    async def launch(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return self._browser

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):  # noqa: ANN002
        return False


def _install_fake_playwright(monkeypatch, browser: _FakeBrowser) -> None:
    mod = types.ModuleType("playwright.async_api")
    mod.async_playwright = lambda: _FakePlaywright(browser)  # noqa: E731
    pkg = types.ModuleType("playwright")
    pkg.async_api = mod
    monkeypatch.setitem(sys.modules, "playwright", pkg)
    monkeypatch.setitem(sys.modules, "playwright.async_api", mod)


async def test_to_pdf_closes_browser_when_render_raises(tmp_path, monkeypatch):
    from app.services.ai.hifi_charts.exporter import ChartExporter

    browser = _FakeBrowser(fail_on="set_content")
    _install_fake_playwright(monkeypatch, browser)

    with pytest.raises(RuntimeError, match="页面加载失败"):
        await ChartExporter().to_pdf("<html></html>", tmp_path / "a.pdf")
    assert browser.close_calls == 1, "渲染失败时浏览器必须被 finally 关闭（否则进程泄漏）"


async def test_to_pdf_closes_browser_when_pdf_raises(tmp_path, monkeypatch):
    from app.services.ai.hifi_charts.exporter import ChartExporter

    browser = _FakeBrowser(fail_on="pdf")
    _install_fake_playwright(monkeypatch, browser)

    with pytest.raises(RuntimeError, match="PDF 输出失败"):
        await ChartExporter().to_pdf("<html></html>", tmp_path / "b.pdf")
    assert browser.close_calls == 1


async def test_to_svg_closes_browser_when_extract_raises(tmp_path, monkeypatch):
    from app.services.ai.hifi_charts.exporter import ChartExporter

    browser = _FakeBrowser(fail_on="eval")
    _install_fake_playwright(monkeypatch, browser)

    with pytest.raises(RuntimeError, match="SVG 提取失败"):
        await ChartExporter().to_svg("<html></html>", tmp_path / "c.svg")
    assert browser.close_calls == 1


async def test_to_svg_closes_browser_on_success(tmp_path, monkeypatch):
    """正向锚：成功路径仍只关一次（防止 finally 改造引入双关 / 漏关）。"""
    from app.services.ai.hifi_charts.exporter import ChartExporter

    browser = _FakeBrowser(fail_on="")
    _install_fake_playwright(monkeypatch, browser)

    out = await ChartExporter().to_svg("<html></html>", tmp_path / "d.svg")
    assert Path(out).read_text(encoding="utf-8").startswith("<svg>")
    assert browser.close_calls == 1
