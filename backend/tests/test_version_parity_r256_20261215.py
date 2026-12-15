# -*- coding: utf-8 -*-
"""版本号口径校准（架构师审计 P2-10 · 2026-12-15）。

现象：仓库根目录的 `产品需求文档_v5.4.MD` / `技术架构文档_v5.4.MD` /
`软件编译计划书_v5.4.MD` 标注 v5.4，而运行时 `APP_VERSION = "5.3.0"`
（`backend/app/config.py`）与 `frontend/package.json` 都是 5.3.0 —— 读者无法判断
哪个是「当前运行版本」。技术架构文档自身已写明「对齐代码版本 APP_VERSION=5.3.0」，
但 README（第一入口）没有这层说明。

口径（本文件锁定）：
* 运行时版本唯一事实源 = `backend/app/config.py::APP_VERSION`，必须与
  `frontend/package.json.version` 一致（否则前端展示与 /health 会各说各话）；
* README 必须同时写明「运行时版本」与「根目录 v5.4 系列为文档版本」并指明事实源。
"""

from __future__ import annotations

import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
README = REPO / "README.md"
PACKAGE_JSON = REPO / "frontend" / "package.json"


def test_runtime_version_matches_frontend_package_json():
    from app.config import APP_VERSION

    pkg = json.loads(PACKAGE_JSON.read_text(encoding="utf-8"))
    assert pkg["version"] == APP_VERSION, (
        f"前端 package.json（{pkg['version']}）与后端 APP_VERSION（{APP_VERSION}）不一致"
    )


def test_readme_states_runtime_version_and_doc_series_source():
    """README 必须区分「运行时版本」与「v5.4 文档版本」，并指明事实源。"""
    from app.config import APP_VERSION

    readme = README.read_text(encoding="utf-8")
    assert f"v{APP_VERSION}" in readme, "README 未写明运行时版本"
    assert "v5.4" in readme, "README 未说明根目录 v5.4 系列文档的版本口径"
    assert "APP_VERSION" in readme, "README 未指明运行时版本的事实源（APP_VERSION）"
