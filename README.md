# Antigravity Lite Enhancer

极简、零外部依赖、免改 `app.asar` 的 **Google Antigravity** 原生插件，合二为一提供两个轻量功能：

1. **对话底部参数行（Turn Summary）**  
   在每条回复底部显示一行原生风格的灰字摘要：
   ```text
   本轮汇总 · Gemini Helium · In 570.0K · Out 1.5K · 缓存 97%
   ```
   - 严格只读本地 `transcript.jsonl`，**0 Token / 配额消耗**
   - **悬停**查看完整明细（调用次数、未缓存输入、缓存读取、总输入、输出与时间）
   - **点击**（多步调用时）在 **「本轮汇总」** 与 **「本次请求」** 之间切换
   - 自动避开流式输出时的偏移

2. **自定义背景画面（Custom Background）**  
   在右侧插件面板中上传/拖入任意本地图片（支持 `PNG / JPG / WebP / GIF / AVIF`）或粘贴本地路径：
   - **背景浓淡**（`0%–100%`）：自动联动深/浅色主题遮罩，越大图越清楚，越小文字越清晰
   - **界面卡片/侧栏不透明度**（`15%–100%`）：控制输入框、消息气泡与侧栏的柔和磨砂感
   - **背景模糊度**（`0–24px`）：自动轻微放大避免边缘露白
   - 支持 **全局 / 仅对话主区**、缩放模式与对齐位置，实时生效、无需重启
   - 自动透明化内部叠层标题头、底部渐变横条、双层输入框外框和右上角按钮底色，深浅模式自动切换

---

## 即下即用（推荐）

无需 `npm install`，直接克隆到 Antigravity 插件目录即可：

```bash
# macOS / Linux
git clone https://github.com/Saber0606/antigravity-lite-enhancer.git ~/.gemini/config/plugins/lite-enhancer
```

或者先克隆到本地任意目录，再运行一键安装脚本：

```bash
git clone https://github.com/Saber0606/antigravity-lite-enhancer.git
cd antigravity-lite-enhancer
chmod +x install.sh uninstall.sh
./install.sh
```

> 安装后打开 Antigravity 左侧 **Customizations / Plugins → Installed** 确认启用 **Lite Enhancer**。  
> 以后打开 Antigravity 会随原生插件系统自动启停，无需额外的启动器。

---

## macOS 可选：点原版图标启动自动带调试端口（免改 `app.asar`）

macOS 上直接点击 Dock / Finder 图标冷启动 Antigravity 时，系统默认**不会**附带 `--remote-debugging-port=0`，会导致插件无法生成 `DevToolsActivePort` 并注入画面。

可以安装仓库附带的轻量 `LaunchAgent` 守护脚本（不修改 `/Applications/Antigravity.app` 或 `app.asar`，带防循环冷却与优雅退出保护；检测到裸启动时自动补参重开一次）：

```bash
chmod +x scripts/*.sh
# 安装并立即生效（会优雅重启一次当前的裸启动窗口）
./scripts/install-macos-cdp-guard.sh

# 若不想打断当前窗口，可加上 --skip-current（下次重启 Antigravity 生效）
./scripts/install-macos-cdp-guard.sh --skip-current

# 卸载守护脚本
./scripts/uninstall-macos-cdp-guard.sh
```

## 调试与命令行测试

```bash
# 不依赖 CDP，直接检查本地最近会话解析结果
node ~/.gemini/config/plugins/lite-enhancer/sidecars/panel/main.mjs --dump

# 手动触发一次 CDP 注入
node ~/.gemini/config/plugins/lite-enhancer/sidecars/panel/main.mjs --once
```

## 卸载

```bash
./uninstall.sh
# 如需同时删除保存的壁纸与配置：
rm -rf ~/.gemini/config/lite-enhancer
```

## 工作原理与说明

- 通过 Antigravity 自带 `sidecar_sdk` 运行单个轻量后台进程（不修改 `/Applications/Antigravity.app` 或 `app.asar`，不破坏代码签名）。
- 通过本地 `DevToolsActivePort` 连接渲染窗口注入样式与摘要行；若客户端未带 `--remote-debugging-port` 启动，插件会静默等待，不报错不弹窗。
- 图片与配置独立存储在 `~/.gemini/config/lite-enhancer/`（不会随插件更新丢失）。

## License

[MIT](LICENSE)
