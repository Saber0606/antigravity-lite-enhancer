# Antigravity Lite Enhancer & Themes

极简、零外部依赖、免改 `app.asar` 的 **Google Antigravity** 原生增强套件，内置 **对话底部参数行 + 自定义背景 + 玻璃精修** 插件，以及 **两套独立官方原生主题**（开箱即用）：

---

## 包含内容

### 1. 插件主体：`Lite Enhancer`
- **对话底部参数行（Turn Summary）**  
  在每条回复底部显示一行原生风格的灰字摘要：
  ```text
  本轮汇总 · Gemini Helium · In 570.0K · Out 1.5K · 缓存 97%
  ```
  - 严格只读本地 `transcript.jsonl`，**0 Token / 配额消耗**
  - **悬停**查看完整明细（调用次数、未缓存输入、缓存读取、总输入、输出与时间）
  - **点击**（多步调用时）在 **「本轮汇总」** 与 **「本次请求」** 之间切换
  - 自动避开流式输出时的偏移
- **主题玻璃精修（自动联动下方两套主题）**
  - 自动将主题壁纸无缝打通至**整窗（含左侧栏）**，消除左右割裂感
  - 悬浮毛玻璃输入框 + 暖色柔光聚焦环、通透渐变磨砂侧栏、顶部/项目/对话/设置栏精修、柔和行内代码芯片与极细滚动条
  - 切回 `Default` 主题时自动卸载，零残留
- **自定义背景画面（任意本地图片）**
  - 支持拖拽/上传或粘贴路径（`PNG / JPG / WebP / GIF / AVIF`）
  - 3 个直观滑块：**背景浓淡**（自动联动主题遮罩）、**界面卡片/侧栏不透明度**、**背景模糊度**
  - 支持全局/仅对话主区、缩放模式与对齐位置，实时生效

### 2. 两套打包的官方原生主题（`bundled-themes/`）
均可脱离 `Lite Enhancer` 独立使用（**不需要开启调试端口**），且全部通过 WCAG AA 对比度校验：

| 主题 | 模式 | 目录 | 特色 |
| :--- | :---: | :--- | :--- |
| **Tama Sakura**（小玉电车 · 春日樱花站台） | 浅色 | `bundled-themes/tama-sakura-theme` | 瓷白樱雾 + 橘猫暖琥珀 + 晴空铁道蓝；动态飘落樱花瓣、春日阳光光斑与微闪星点 |
| **Cozy Kitten**（抱熊小猫 · 暮色晚安） | 深色 | `bundled-themes/cozy-kitten-night` | 绒毯暮炭紫 + 床头暖灯奶金 + 窗外暮蓝；动态发光浮尘、闪烁星芒与暮空慢速流星 |

---

## 一键安装（推荐）

无需 `npm install`，克隆后运行 `install.sh` 即可：

```bash
git clone https://github.com/Saber0606/antigravity-lite-enhancer.git
cd antigravity-lite-enhancer
chmod +x install.sh uninstall.sh scripts/*.sh

# 默认：同时安装 Lite Enhancer 插件 + 两套主题（推荐）
./install.sh

# 只要两套官方原生主题（免调试端口、纯配色+壁纸+动态效果）
./install.sh --themes-only

# 只安装 Lite Enhancer 插件
./install.sh --plugin-only
```

### 启用方式
- **切换主题**：打开 Antigravity → **Settings → Appearance → Preset**，浅色选 **`Tama Sakura`**，深色选 **`Cozy Kitten`**（也可在 **Customizations / Plugins** 对应主题页点 **Apply**）。
- **启用插件**：打开 Antigravity 左侧 **Customizations / Plugins → Installed** 确认启用 **Lite Enhancer**。
  > 使用打包的 `Tama Sakura` / `Cozy Kitten` 时，保持 **「主题玻璃精修」开启**、**「自定义背景画面」关闭** 即可获得最佳整窗无缝效果。

---

## macOS 可选：点原版图标启动自动带调试端口（免改 `app.asar`）

macOS 上直接点击 Dock / Finder 图标冷启动 Antigravity 时，系统默认**不会**附带 `--remote-debugging-port=0`，`Lite Enhancer`（参数行与玻璃精修）需要该端口才能连接主窗口。

可以安装仓库附带的轻量 `LaunchAgent` 守护脚本（不修改 `/Applications/Antigravity.app` 或 `app.asar`，带防循环冷却与优雅退出保护；检测到裸启动时自动补参重开一次）：

```bash
# 安装并立即生效（会优雅重启一次当前的裸启动窗口）
./scripts/install-macos-cdp-guard.sh

# 若不想打断当前窗口，可加上 --skip-current（下次重启 Antigravity 生效）
./scripts/install-macos-cdp-guard.sh --skip-current

# 卸载守护脚本
./scripts/uninstall-macos-cdp-guard.sh
```

> 如果你只运行了 `./install.sh --themes-only`，则完全不需要安装此守护脚本。

---

## 卸载

```bash
./uninstall.sh                 # 卸载插件 + 两套主题
./uninstall.sh --themes-only   # 仅卸载两套主题
./uninstall.sh --plugin-only   # 仅卸载 Lite Enhancer

# 如需同时删除本地保存的壁纸与配置：
rm -rf ~/.gemini/config/lite-enhancer
```

## 调试与命令行测试

```bash
node ~/.gemini/config/plugins/lite-enhancer/sidecars/panel/main.mjs --dump
node ~/.gemini/config/plugins/lite-enhancer/sidecars/panel/main.mjs --once
```

## License

[MIT](LICENSE)
