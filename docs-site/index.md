---
layout: home

hero:
  name: Antigravity Custom Providers
  text: 把任意云端与本地模型接入 Antigravity
  tagline: 零前端补丁的三钩子本地回环代理、四种显式协议直连、UUID 驱动的 YAML 配置，以及开箱即用的跨平台可点击 TUI 安装工具。
  image:
    src: /logo.svg
    alt: Antigravity Custom Providers
  actions:
    - theme: brand
      text: 快速下载与安装
      link: /guide/quickstart
    - theme: alt
      text: TUI 使用引导
      link: /guide/tui
    - theme: alt
      text: 前往 Releases 下载
      link: https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest

features:
  - icon: 🖱️
    title: 跨平台可点击 TUI 二进制
    details: 提供 Windows、macOS、Linux（glibc / musl）单文件二进制；鼠标点击即可完成目录检测、预检、安装、卸载还原与数据迁移，无需 Node.js。
  - icon: 🔌
    title: 四种显式协议直连
    details: 原生转换 openai-completions、openai-responses、anthropic-messages 与 google-generative-ai，直连上游服务商与本地 Ollama / vLLM，无中转网关。
  - icon: 🛡️
    title: 仅 3 处 AST 校验钩子
    details: 不修改压缩后的前端包，只注入启动钩子、语言服务器端点参数与 preload；全流程 SHA-256 备份与原子回滚，macOS 支持克隆并本地 Ad-hoc 重签名。
  - icon: 🧩
    title: YAML 1.2 与稳定 UUID
    details: providers.yaml 按 UUID 追踪服务商与模型，支持自由推理强度映射与显式 Orchestrator / Executor 角色发布，改名或更新参数实时生效。
  - icon: 🔐
    title: 宿主侧加密凭据隔离
    details: API Key 与私密请求头仅以加密方式保存在本机；YAML 导出、可迁移数据包与诊断报告绝不泄露任何密钥。
  - icon: 💻
    title: 桌面版、IDE 与 VS Code
    details: 独立桌面版采用增量补丁；Antigravity IDE 提供可逆设置适配器与托管代理；VS Code 扩展支持免改文件的环境变量路由。
---

<HomeHighlights />
