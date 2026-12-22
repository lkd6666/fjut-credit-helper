# 福工选课助手 · `fjut-credit-helper`

[![Release](https://img.shields.io/github/v/release/lkd6666/fjut-credit-helper?style=flat-square&color=2563eb)](https://github.com/lkd6666/fjut-credit-helper/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/lkd6666/fjut-credit-helper/release.yml?style=flat-square&label=Windows%20Build)](https://github.com/lkd6666/fjut-credit-helper/actions)
[![License](https://img.shields.io/github/license/lkd6666/fjut-credit-helper?style=flat-square)](LICENSE)

> 作者：**[lkd6666](https://github.com/lkd6666)** · 适用于福建理工大学（FJUT）全校性公共选修课 / 通识拓展课程学分查询与智能选课推荐。

<p>
  基于 <strong>Electron</strong> 打造的极简桌面端工具，复用自带 Chromium 内核实现<strong>零驱动、零冲突、高稳定</strong>教务自动查询；开始查询后自动收起主窗并在<strong>屏幕左下角置顶浮现极简进度 HUD</strong>，全部完成后自动弹出学分结果页，同时支持<strong>任意导入教务处最新选课 Excel / CSV 表格</strong>生成个性化选课推荐。
</p>

## 快速下载使用

前往 **[Releases 页面](https://github.com/lkd6666/fjut-credit-helper/releases/latest)** 下载最新 Windows 单文件便携版 `FJUT-Credit-Helper-v*-win-x64-portable.exe`，双击即可运行，无需安装、无需配置 Python 或浏览器驱动。

## 核心特性

- **零驱动高稳内置引擎 + 左下角置顶悬浮进度窗（HUD）**
  - 直接复用 Electron 内核，不依赖外部 Edge/Chrome 版本，无需下载 `msedgedriver.exe`，彻底杜绝外部浏览器端口冲突与假超时（基于 `dom-ready` 极速响应）。
  - 点击查询后自动收起主窗口，屏幕左下角浮现毛玻璃置顶迷你进度条实时显示 5 步进展；全部完成后自动隐藏浏览器并弹出主窗口结果页。
  - 支持开启「后台静默查询」（平时隐藏浏览器，仅遇验证码或异常时自动弹出）。
- **高兼容选课表导入引擎（面向开源与多学期复用）**
  - 默认内置 **2026-2027 学年第二学期全校通识选修课可选课程（111 门）**，同时支持任意用户点击「导入选课表」或**直接拖拽文件到窗口**导入新学期表格。
  - **零依赖支持多格式**：`.xlsx`（原生 OpenXML 解析，含合并单元格向下填充）、`.csv` / `.tsv`（自动识别 UTF-8 / GB18030 中文编码）、正方系统导出的 HTML/XML 伪 `.xls`、`.json`。
  - **高度容错表头识别**：自动跳过顶部大标题/制表说明行、模糊匹配数十种中英文列名变体、按列内容特征兜底推断、自动清洗教师工号前缀与停开/尾部注记行，并支持在导入预览浮层中**可视化手动微调列映射**，轻松适配未来历年表格改版。
- **验证码与未知异常智能接管**
  - 自动检测 WebVPN 图形验证码、统一认证图形/滑块验证码、账号密码错误、未评教弹窗、空数据或未知改版页面，弹出交互浮层并后台轮询，用户在浏览器完成验证（或微信扫码）后自动续跑。
  - 每一步均支持「我已完成，继续」「读取当前页数据」「重试」「跳过此步」「中止（保留已获取部分数据）」。
- **极简高质感界面与流畅动效**
  - 零原生 `<select>`，全站采用毛玻璃弹簧动画下拉组件（长列表内置即时检索）。
  - 滑动导航与分段控件、环形学分计数动画、呼吸感环境光晕、浅色/深色双主题、预选清单实时算分与一键复制课程代码。

## 本地开发与打包

```bash
# 1. 安装开发依赖（生产依赖为 0）
npm install

# 2. 启动开发模式
npm start

# 3. 极致体积压缩打包 Windows 单文件便携版（输出至 release/）
npm run build
```

## 项目结构

```text
├── electron/
│   ├── main.js          # 主进程、窗口生命周期、配置与选课表持久化 IPC
│   ├── preload.js       # 安全隔离桥接（含 Electron 35 webUtils 拖拽路径）
│   ├── cdpBrowser.js    # 零依赖原生 CDP 客户端（直连本机 Edge/Chrome/Brave）
│   ├── crawler.js       # 教务抓取状态机与验证码/异常交互恢复引擎
│   └── excelParser.js   # 零依赖高兼容 Excel/CSV/HTML-XLS 智能解析引擎
├── renderer/
│   ├── index.html       # 极简语义界面骨架
│   ├── styles.css       # 极简克制设计系统与呼吸动效
│   ├── select.js        # 自定义动画下拉组件
│   ├── creditLogic.js   # 学分统计、成绩判定与智能推荐核心逻辑
│   └── app.js           # 前端交互控制与实时预览
├── data/
│   └── courses_data.json # 默认内置 2026-2027-2 全校通识选修课表（111门）
├── scripts/
│   ├── afterPack.js     # 打包精简脚本（移除多余语言包与冗余文件）
│   └── generate-icon.js # 纯 Node.js 多尺寸图标生成脚本
└── assets/              # 应用图标
```

## 自动构建与发布（GitHub Actions）

本仓库已内置 [.github/workflows/release.yml](.github/workflows/release.yml)，每次推送 `v*` 版本标签（如 `git tag v2.0.1 && git push origin v2.0.1`）或在 Actions 页面手动点击 **Run workflow**，即可自动在 `windows-latest` Runner 上完成校验、打包便携版 `.exe`、生成 `SHA256SUMS.txt` 并发布 GitHub Release。

## 开源隐私与免责声明

- 所有账号、密码与自定义导入的选课表仅保存在用户本机 `%APPDATA%/fjut-credit-helper/` 目录，绝不会上传至任何第三方服务器。
- 本工具以 **MIT License** 开源（Copyright © 2026 [lkd6666](https://github.com/lkd6666)），仅供个人学习与查询学分使用。
