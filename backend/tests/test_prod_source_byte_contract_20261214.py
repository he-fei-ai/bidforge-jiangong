# -*- coding: utf-8 -*-
"""后端生产源字节契约 · 全量普查棘轮（2026-12-14）。

仓库既有字节契约（AGENTS.md / 各轮报告反复引用）：

* **生产源（``backend/app/**/*.py``）必须为纯 CRLF**（UTF-8，无 BOM，无 U+FFFD）；
* 新测试与文档为纯 LF（由 ``.gitattributes`` 的 ``*.md text eol=lf`` 等保证，
  本文件不重复锁定）；
* ``*.bat`` / ``*.ps1`` 保持原编码原行尾（``-text``），不在本棘轮范围内。

背景：R57 字节普查只查 BOM / ruff / 重复定义，**不查 CRLF**；各轮只给自己触碰的
文件加局部字节体检 → 无护栏覆盖的生产源（如 ``services/ai/omp_safety.py``、
``services/ai/agent_executor.py``）长期以 LF 落库，直到某个顺带覆盖它们的局部
体检才偶然变红。本文件把「全量」补上：逐个生产源扫，漏一个就红。

同时锁定 ``.gitattributes`` 的 ``.py`` 策略在位 —— 策略被删/被改成不转换时，
新文件会再次悄悄以 LF 流入，仅靠本测试只能「事后发现」，策略才是「事前拦截」。
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
APP = BACKEND / "app"
GITATTRIBUTES = REPO / ".gitattributes"

#: 生产源集合（``backend/app`` 全量 .py，排除缓存目录）。
PROD_SOURCES = sorted(
    p for p in APP.rglob("*.py") if "__pycache__" not in p.parts
)


def _read(path: Path) -> bytes:
    return io.open(path, "rb").read()


class TestProdSourceByteContract:
    def test_scan_is_not_empty(self):
        """自证非空转：扫描面必须覆盖全量生产源（防止 rglob 写法退化后恒绿）。"""
        assert len(PROD_SOURCES) > 200, f"生产源扫描面异常（{len(PROD_SOURCES)} 个文件）"

    @pytest.mark.parametrize("path", PROD_SOURCES, ids=[p.name for p in PROD_SOURCES])
    def test_pure_crlf(self, path: Path):
        raw = _read(path)
        crlf = raw.count(b"\r\n")
        lf = raw.count(b"\n")
        assert crlf == lf, f"{path.relative_to(REPO)} 不是纯 CRLF（crlf={crlf} / lf={lf}）"

    @pytest.mark.parametrize("path", PROD_SOURCES, ids=[p.name for p in PROD_SOURCES])
    def test_no_bom_no_replacement_char(self, path: Path):
        raw = _read(path)
        assert not raw.startswith(b"\xef\xbb\xbf"), f"{path.relative_to(REPO)} 含 UTF-8 BOM"
        assert b"\xef\xbf\xbd" not in raw, f"{path.relative_to(REPO)} 含 U+FFFD 替换字符"


class TestGitattributesPolicy:
    """防回归：``.py`` 策略必须在位，且必须是「检出即 CRLF」。"""

    def test_py_policy_declared(self):
        text = GITATTRIBUTES.read_text(encoding="utf-8")
        assert "backend/app/**/*.py" in text, ".gitattributes 缺少后端生产源 .py 策略"
        line = next(
            ln for ln in text.splitlines() if ln.strip().startswith("backend/app/**/*.py")
        )
        assert "text" in line and "eol=crlf" in line, f"策略必须为 text eol=crlf：{line}"

    def test_script_files_stay_unconverted(self):
        """``*.bat`` / ``*.ps1`` 必须保持 ``-text``（GBK+CRLF 的一键启动脚本勿改）。"""
        lines = [ln.strip() for ln in GITATTRIBUTES.read_text(encoding="utf-8").splitlines()]
        assert any(ln.startswith("*.bat") and "-text" in ln for ln in lines)
        assert any(ln.startswith("*.ps1") and "-text" in ln for ln in lines)
