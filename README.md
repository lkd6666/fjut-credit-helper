# 福工选课助手（FJUT Credit Helper）

[![Release](https://img.shields.io/github/v/release/lkd6666/fjut-credit-helper?style=flat-square&color=2563eb&label=最新版本)](https://github.com/lkd6666/fjut-credit-helper/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/lkd6666/fjut-credit-helper/release.yml?style=flat-square&label=Windows%20构建)](https://github.com/lkd6666/fjut-credit-helper/actions)
[![License](https://img.shields.io/github/license/lkd6666/fjut-credit-helper?style=flat-square&label=开源协议)](LICENSE)

> **福建理工大学（FJUT）全校性公共选修课 / 通识选修课学分查询与选课推荐工具**  
> 作者：**[lkd6666](https://github.com/lkd6666)**

[功能介绍](#功能介绍) · [快速使用](#快速使用) · [学分核算规则](#学分核算规则) · [技术架构](#技术架构) · [项目目录](#项目目录) · [本地开发与构建](#本地开发与构建) · [隐私与安全](#隐私与安全)

---

## 功能介绍

福建理工大学的同学毕业前，不仅需要修满全校性公共选修课的**总学分**，还必须满足各个**必修模块**（如创新创业、公共艺术、四史教育等）的学分要求。  
教务系统默认不会按模块自动汇总，手动核对成绩、排查挂科/补考、再对着教务处发的上百门选课 Excel 表格挑课既费时又容易算错。

**福工选课助手** 可以帮你一键搞定：

1. **自动查选课与成绩，秒算学分缺口**  
   输入学号与统一身份认证密码，程序会自动检测网络环境——**校园网内自动直连教务系统（`jwxt.fjut.edu.cn`）免登 WebVPN**，校外自动切换 WebVPN 通道；拉取全部学年选课记录与成绩单，直观展示**总学分进度**及**每个必修模块还差多少分**。
2. **精准处理各种特殊情况，不漏算、不错算**
   - 自动剔除不合格/挂科课程，准确识别补考或重修通过的课程；
   - 单独列出「待出分」公选课，并帮你计算**全部通过后的预计总学分**；
   - 自动识别成绩单中的 **人工智能综合能力提升培训（+2.0 学分）** 与 **大学生职业生涯规划与就业指导（按 2.0 学分核算）**；
   - 支持一键复制纯文本版学分统计报告。
3. **精准推荐下学期该选什么课**
   - 默认内置 **2026-2027 学年第二学期全校通识选修课可选课程（共 111 门）**，覆盖 2022–2025 级全校性公选课与 2026 级通识拓展课程；
   - 自动排除已修通过的课程，**优先推荐能补齐你所缺必修模块的课程**；
   - 支持按校区（网络课程 / 北校区 / 南校区 / 鼓山校区）、课程归属、上课形式快速筛选，点击课程代码一键复制；
   - 支持勾选意向课程加入**预选清单**，实时模拟选完后的总学分是否达标。
4. **支持导入以后任意新学期的教务处选课表**  
   教务处发布新学期选课表后，点击「导入选课表」或直接将 `.xlsx` / `.xls` / `.csv` 表格拖入窗口，即可自动识别表头并更新推荐库（如表格列结构变化，也可在预览弹窗中手动对齐列映射）。
5. **稳定省心，不卡验证码**  
   开始查询后会自动在屏幕左下角置顶显示简洁进度条，全部完成后自动弹出学分结果页；如遇图形验证码、滑块验证、微信扫码或教务弹窗提示，可直接在浏览器中完成验证，程序会自动感知并继续执行。

---

## 快速使用

1. **下载运行**：前往 **[Releases 页面](https://github.com/lkd6666/fjut-credit-helper/releases/latest)** 下载最新的 Windows 便携版 `FJUT-Credit-Helper-v*-win-x64-portable.exe`，**双击直接运行**（免安装、无需配置 Python 或额外浏览器驱动）。
2. **登录查询**：点击左下角账号卡片，填写学号、统一身份认证密码并选择入学年级，点击「保存并开始查询」。
3. **查看报告与选课**：等待查询完成后自动弹出学分总览页面，点击缺失模块的「去选课 →」即可查看精准推荐课程并复制代码用于教务系统选课。

---

## 学分核算规则

| 入学年级 | 总学分要求 | 必修模块要求 |
| :--- | :---: | :--- |
| **2018 – 2021 级** | **10.0 学分** | 创新创业类课程 ≥ 1.5 分、科技创新与实践活动 ≥ 1.5 分 |
| **2022 – 2025 级** | **8.0 学分** | 创新创业模块 ≥ 1.5 分、公共艺术与艺术实践类课程 ≥ 2.0 分、四史教育类课程 ≥ 1.5 分 |
| **2026 级（参考）** | **8.0 学分** | 通识拓展课程六大模块分类统计（参考艺术鉴赏与审美体验 ≥ 2.0 分、五史教育与家国情怀 ≥ 1.5 分，具体以最新培养方案为准） |

---

## 技术架构

本项目采用轻量级桌面端方案，**零运行时第三方依赖**（`package.json` 中 `dependencies` 为空），兼顾启动速度、安装包体积与可维护性：

| 模块 | 技术选型与实现说明 |
| :--- | :--- |
| **桌面框架与体积优化** | 基于 **Electron 35** + 原生 HTML / CSS / ES2022，结合 `electron-builder`（`asar` 最大压缩）与自定义 `afterPack.js` 钩子裁剪多余语言包和软渲染库，单文件 Windows 便携版体积约 **66.7 MB**。 |
| **教务数据采集引擎** | 直接复用 Electron 内置 Chromium（`BrowserWindow` + `webContents.executeJavaScript`），无需外部浏览器或驱动；内置「校园网直连（`jwxt.fjut.edu.cn`）/ WebVPN」自动探测与无感切换，基于 `dom-ready` 事件加速页面流转，采用 jqGrid / DOM 表格 / 接口多层级容错解析，并通过统一异常恢复包装器与轮询自动接管验证码、滑块与弹窗。 |
| **悬浮进度条（HUD）** | 独立无边框置顶透明窗口，通过主进程 IPC 同步 5 步采集状态，查询时自动收起主窗口、遇交互时原位展开，全部完成后自动还原结果页。 |
| **高兼容课表解析器** | 纯 Node.js 内置模块实现（`zlib` 解压 + 自研 OpenXML / 编码解析），支持 `.xlsx`（含合并单元格向下填充、多工作表合并）、`.csv` / `.tsv`（自动识别 UTF-8 / GB18030 编码）、正方导出的 HTML/XML 伪 `.xls` 与 `.json`；具备自动定位表头、同义词与列内容特征推断及可视化手动列映射能力。 |
| **前端界面与交互** | 零原生 `<select>`，自研带搜索功能的毛玻璃动画下拉组件；配合 CSS 变量实现浅色/深色双主题、滑动指示器、环形学分计数动画与流畅过渡动效。 |
| **持续集成与发布** | 通过 **GitHub Actions**（`windows-latest`）在推送 `v*` 标签或手动触发时自动完成语法与单元测试、打包便携版 `.exe`、生成 `SHA256SUMS.txt` 并发布至 GitHub Releases。 |

---

## 项目目录

```text
fjut-credit-helper/
├── .github/
│   └── workflows/
│       └── release.yml         # GitHub Actions 自动测试、打包与 Release 工作流
├── assets/
│   ├── icon.ico                # Windows 应用图标
│   └── icon.png                # 应用源图标
├── data/
│   └── courses_data.json       # 默认内置课程库（2026-2027-2 全校通识选修课 111 门）
├── electron/
│   ├── main.js                 # Electron 主进程：窗口管理、HUD 调度、本地存储与 IPC
│   ├── preload.js              # 主窗口安全预加载桥接（contextIsolation）
│   ├── hudPreload.js           # 左下角悬浮进度窗预加载桥接
│   ├── crawler.js              # 教务系统自动化采集、多层级解析与异常/验证码恢复引擎
│   └── excelParser.js          # 零依赖高兼容选课表解析器（xlsx / xls / csv / json）
├── renderer/
│   ├── index.html              # 主界面骨架（总览 / 选课推荐 / 已修明细 / 导入与设置浮层）
│   ├── styles.css              # 极简浅/深色双主题样式与动效系统
│   ├── app.js                  # 主界面交互状态管理、筛选、预选清单与导入列映射
│   ├── creditLogic.js          # 各年级培养方案学分核算与智能推荐核心算法
│   ├── select.js               # 自研动画下拉选择器组件（支持即时搜索与键盘导航）
│   └── hud.html                # 左下角置顶悬浮进度条与交互恢复小窗
├── scripts/
│   ├── afterPack.js            # electron-builder 打包瘦身钩子（裁剪语言包与冗余 DLL）
│   └── generate-icon.js        # 应用图标生成脚本
├── package.json                # 项目元信息、脚本与打包配置
├── LICENSE                     # MIT 开源协议
└── README.md                   # 项目说明文档
```

---

## 本地开发与构建

环境要求：**Node.js 20+**（推荐 22 LTS）。

```bash
# 1. 克隆仓库
git clone https://github.com/lkd6666/fjut-credit-helper.git
cd fjut-credit-helper

# 2. 安装开发依赖
npm install

# 3. 本地启动应用
npm start

# 4. 本地打包 Windows 便携版（输出至 release/ 目录）
npm run build
```

如需通过 GitHub Actions 发布新版本，只需更新 `package.json` 中的版本号并推送对应标签即可自动构建并发布 Release：

```bash
git tag v2.0.1
git push origin v2.0.1
```

---

## 隐私与安全

- 本软件为**纯本地桌面程序**，所有网络请求仅直接访问福建理工大学官方 WebVPN 与教务管理系统，不经过任何第三方中转服务器。
- 账号配置与导入的自定义选课表仅保存在你本机 `%APPDATA%/fjut-credit-helper/` 目录下；若不希望本机保存密码，可在设置中关闭「记住密码」。
- 导出的诊断日志会自动脱敏，不包含密码。

---

## 开源协议与免责声明

本项目基于 **[MIT License](LICENSE)** 开源（Copyright © 2026 [lkd6666](https://github.com/lkd6666)），仅供个人学习交流与辅助核对学分使用，最终毕业学分认定请以福建理工大学教务处官方系统为准。
