# Antigravity 上下文用量圆环插件 (`agy-context-usage`)

用于实时监测 Antigravity（AGY）当前会话上下文窗口占用比例与 Token 构成拆解的插件包，包含：
- **标准 AGY Sidecar 插件结构**（`plugin.json` + `sidecars/context_usage/sidecar.json`），支持在右侧辅助侧边栏查看用量详情与自定义模型上限；
- **固定本地数据接口 + SSE 实时流**（默认 `http://127.0.0.1:47321`，可通过环境变量 `CONTEXT_USAGE_DATA_PORT` 调整），供前端圆环脚本实时订阅；
- **Turbo 左侧圆环组件**（[`client/composer-ring.js`](client/composer-ring.js)）：自动查找聊天框底部 `Turbo` 按钮并在其正左侧挂载 `18px × 18px` SVG 圆环，支持悬停显示多色分段横条与精确 Token 拆解；
- **1:1 聊天框交互预览页**（`/preview`）：可直接测试真实本机 AGY 会话数据与 0%~100% 模拟档位效果。

---

## 目录结构

```text
ContextUsage/
├── package.json
├── plugin.json                        # AGY 插件清单
├── assets/logo.svg                    # 插件图标
├── client/
│   └── composer-ring.js               # 零依赖 Turbo 左侧圆环 + 悬停卡片组件
├── sidecars/context_usage/
│   ├── sidecar.json                   # Sidecar 清单 (AUX_PANE)
│   ├── server.js                      # 启动入口
│   ├── public/
│   │   ├── panel.html                 # AGY Sidecar 控制面板
│   │   └── preview.html               # 1:1 聊天框预览与模拟测试页
│   └── src/
│       ├── models.js                  # 模型族归一化与上下文上限表/持久化
│       ├── proto.js                   # 只读 Protobuf 线格式解码器
│       ├── reader.js                  # transcript.jsonl + SQLite 读取与指标计算
│       └── server.js                  # 双端口 HTTP / SSE / REST API 服务
└── tests/
    ├── models.test.js
    ├── reader.test.js
    ├── server.test.js
    └── client.test.js
```

---

## 上下文计算口径与视觉规则

1. **已用上下文（分子）**：当前会话最近一次包含 Token 用量的模型响应的 `input_tokens + cache_read_tokens + output_tokens`。新会话或无模型调用时为 `0`。
   - 数据读取优先级：`brain/<cid>/.system_generated/logs/transcript.jsonl` -> 回退只读 `conversations/<cid>.db`。
   - 自动追踪最新活跃会话时会自动跳过 `parent_conversation_id` 非空的子代理会话。
2. **上下文上限（分母）**：
   - **Gemini 系列**（Gemini 4 Carbon/Argon/Neon/Hydrogen、Gemini 3.x / 2.5）：默认 `1,048,576`（1M）；
   - **Claude 系列**（Claude 4.5 / 4.6 / 5.5 等）：默认 `200,000`（200K）；
   - 未知模型默认回退 `1,048,576`；支持在 Sidecar 面板或 `limits.json` 中按模型自定义覆盖。
3. **圆环视觉规则**（12 点方向顺时针填充）：
   - `0%`：全灰轨道；
   - `>0%` 且 `<80%`：纯白进度（浅色主题自动切换深色）；非零极小值保留 `3%` 最小可视弧度；
   - `80% ~ 95%`：琥珀橙（`#f59e0b`）；
   - `≥ 95%`：预警红（`#ef4444`），`100%` 填满整环。
4. **悬停浮层**：展示模型名、百分比、已用 / 上限、剩余可用量、**多色分段横条**（缓存读取 `#38bdf8`、新输入 `#a78bfa`、最近输出 `#fbbf24`），以及横条下方各构成中文名与精确 Token 数。

---

## 快速启动与预览

要求 Node.js `>= 22.5.0`（已在 `v24.18.0` 验证）：

```powershell
# 运行测试
npm test

# 启动数据服务与预览页（默认监听 127.0.0.1:47321）
npm start
```

启动后访问：
- 1:1 聊天框预览页：`http://127.0.0.1:47321/preview`
- Sidecar 控制面板：`http://127.0.0.1:47321/`
- 实时上下文 JSON：`http://127.0.0.1:47321/api/context`

---

## 部署到 AGY（Sidecar + 聊天栏圆环）

部署包含两个部分，缺一不可：

1. 将插件文件安装到 AGY 的用户插件目录，供 AGY 发现并启动 `context_usage` Sidecar。
2. 为 AGY Desktop 的 `app.asar` 安装聊天栏注入补丁，让圆环出现在 Turbo 按钮左侧。

### 首次安装

要求 Windows、Node.js `>= 22.5.0` 和已安装的 Antigravity Desktop。以下命令在 PowerShell 中执行；先进入本项目仓库根目录（能看到 `plugin.json` 和 `package.json`）。安装或更新前请完全退出 AGY。

```powershell
# 确认当前目录是本项目仓库
$Source = (Resolve-Path .).Path
if (!(Test-Path (Join-Path $Source 'plugin.json'))) {
  throw '请先切换到 ContextUsage 仓库根目录。'
}

# 安装到实际目录，不要使用 junction / 目录联接
$PluginRoot = Join-Path $env:USERPROFILE '.gemini\config\plugins\agy-context-usage'
New-Item -ItemType Directory -Force -Path $PluginRoot | Out-Null
foreach ($File in @('plugin.json', 'hooks.json')) {
  Copy-Item -LiteralPath (Join-Path $Source $File) -Destination $PluginRoot -Force
}
foreach ($Directory in @('assets', 'client', 'scripts', 'sidecars')) {
  $From = Join-Path $Source $Directory
  $To = Join-Path $PluginRoot $Directory
  New-Item -ItemType Directory -Force -Path $To | Out-Null
  Get-ChildItem -LiteralPath $From -Force |
    Copy-Item -Destination $To -Recurse -Force
}

# 安装聊天栏注入补丁（在仓库根目录运行）
npm run install:agy
```

`install:agy` 会自动定位 AGY Desktop 的 `resources\app.asar`，将带标记的注入器补丁写入 `dist/main.js` 和 `dist/preload.js`。命令成功后重新启动 AGY；在插件管理配置中确认 `agy-context-usage` 已启用。Sidecar 启动后会在右侧辅助侧边栏显示用量面板，并通过默认地址 `http://127.0.0.1:47321` 向圆环提供数据。新对话会先显示 `0%`，识别到新会话 ID 后再更新。

### 更新与验证

拉取或修改本项目的新版本后，仍在仓库根目录执行上面的文件复制步骤，然后运行：

```powershell
npm run status:agy
```

正常状态应包含 `"patched":true`、`"compatible":true` 和 `"needsRepair":false`。如果 `needsRepair` 为 `true`，或安装新版本后圆环未出现，在 AGY 完全退出时运行：

```powershell
npm run repair:agy
npm run status:agy
```

修复成功后重新启动 AGY。若 Sidecar 未启动，确认插件已启用，并检查 `http://127.0.0.1:47321/api/context` 是否可访问。

本项目参考 effort-slider 的动态引导器和 `SessionStart` 自愈流程：AGY 更新覆盖 `app.asar` 后，下一次会话启动会自动重打本项目标记的补丁；若补丁有变化，会提示重启 AGY 后生效。手动检查/修复命令也可从已安装的插件目录执行：

```powershell
Set-Location (Join-Path $env:USERPROFILE '.gemini\config\plugins\agy-context-usage')
node .\scripts\agy-chat-injector.mjs status
node .\scripts\agy-chat-injector.mjs repair
```

如果现有插件目录是 junction，请先确认它指向本仓库；迁移到实际目录时，在 AGY 完全退出后移除该 junction，再按首次安装步骤复制文件。不要对未确认的路径执行删除操作。

此部署会修改 AGY Desktop 的 `resources\app.asar`，属于非官方 UI 注入；主进程通过 IPC 提供客户端脚本，再由 `dist/preload.js` 的 `webFrame.executeJavaScript` 注入渲染器主世界，不会改写 effort-slider 的客户端。若 AGY 后续版本移除 `dist/main.js` / `dist/preload.js` 或更改 Electron 启动方式，修复钩子会明确报错而不是静默失效。

---

## 前端独立接入 API (`client/composer-ring.js`)

如果你已在自定义渲染层加载扩展脚本，只需引入 `client/composer-ring.js` 并调用 `autoMount`：

```html
<script src="http://127.0.0.1:47321/client/composer-ring.js"></script>
<script>
  const ring = window.AgyContextUsageRing.autoMount({
    apiBase: 'http://127.0.0.1:47321',
  });
</script>
```

也可以手动挂载到指定按钮前并用 `ring.update(metrics)` 推入数据：

```js
const controller = window.AgyContextUsageRing.mount({
  beforeElement: document.querySelector('[data-testid="execution-mode-button"]'),
  initialData: { usedTokens: 0, limitTokens: 1048576 },
});
```
