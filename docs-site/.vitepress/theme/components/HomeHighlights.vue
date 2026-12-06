<template>
  <div class="vp-doc docs-home-extra">
    <section class="hero-figure" aria-label="Antigravity Custom Providers 架构总览">
      <ThemedSvg
        name="hero-overview"
        alt="左侧为 Antigravity 桌面版、设置面板与 IDE；中间为三处 AST 安全钩子与本地回环代理；右侧直连四种显式协议与云端/本地上游服务商"
        caption="Antigravity 桌面版 / IDE → 三处 AST 安全钩子与本地回环代理 → 四种显式协议直连云端与本地模型"
        eager
      />
    </section>

    <section class="stats-strip" aria-label="项目特性概览">
      <div class="stat">
        <strong>7 平台</strong>
        <span>单文件可点击 TUI</span>
      </div>
      <div class="stat">
        <strong>4 种协议</strong>
        <span>OpenAI · Anthropic · Gemini</span>
      </div>
      <div class="stat">
        <strong>3 处钩子</strong>
        <span>零前端补丁 · 自动备份</span>
      </div>
      <div class="stat">
        <strong>零密钥导出</strong>
        <span>宿主侧加密 · UUID 合并</span>
      </div>
    </section>

    <section class="feature-gallery" aria-label="核心能力图解">
      <article class="feature-card">
        <ThemedSvg
          name="feature-tui-installer"
          alt="跨平台可点击 TUI 安装与数据管理工具示意图，包含目录检测、安全预检、安装更新、卸载还原与数据迁移"
        />
        <h3>可点击跨平台 TUI，免 Node.js 安装</h3>
        <p>
          支持 Windows、macOS（Intel / Apple Silicon）与 Linux（glibc / musl）。自动识别安装目录，未识别时提供目录文件清单引导与拖拽输入；安装、卸载还原、macOS 克隆重签名一步点击完成。
        </p>
        <a :href="withBase('/guide/tui')">查看 TUI 详细指南 →</a>
      </article>

      <article class="feature-card">
        <ThemedSvg
          name="feature-four-protocols"
          alt="本地回环协议转换器连接 openai-completions、openai-responses、anthropic-messages 与 google-generative-ai"
        />
        <h3>四种显式协议，直连云端与本地模型</h3>
        <p>
          无第三方中转网关，直接翻译 SSE 流式、Tool Calls、多模态图片、自由推理强度与 Usage；支持同模型自动重试与熔断保护，轻松接入 OpenRouter、Anthropic、DeepSeek、Ollama 与 vLLM。
        </p>
        <a :href="withBase('/guide/providers')">查看协议与 Provider 配置 →</a>
      </article>

      <article class="feature-card">
        <ThemedSvg
          name="feature-yaml-routing"
          alt="providers.yaml 配置文件与稳定 UUID 身份、实时会话读取及原子写入三方合并示意图"
        />
        <h3>UUID 驱动的 YAML 配置与实时会话</h3>
        <p>
          <code>providers.yaml</code> 为每个 Provider 与模型分配稳定 UUID，改名或调整上游 ID 均不破坏引用；会话只记录模型 UUID 与推理档位，修改参数后下一轮立即生效。
        </p>
        <a :href="withBase('/guide/providers')">了解 YAML 与路由规则 →</a>
      </article>

      <article class="feature-card">
        <ThemedSvg
          name="feature-data-security"
          alt="宿主侧加密凭据库与零密钥 YAML 及完整数据包迁移对比示意图"
        />
        <h3>宿主侧加密密钥与安全数据迁移</h3>
        <p>
          API Key 与私密请求头仅以加密形式保存在本机（OS <code>safeStorage</code> / AES-256-GCM）。导出的 YAML 与完整数据包（含身份映射与 SHA-256）绝不含密钥，导入前自动备份。
        </p>
        <a :href="withBase('/guide/data-exchange')">查看导入导出与备份 →</a>
      </article>
    </section>

    <section class="quick-panel" id="quick-download">
      <div class="quick-left">
        <span class="eyebrow">1 分钟完成安装</span>
        <h2>下载预编译 TUI 二进制</h2>
        <p>
          从最新 GitHub Release 下载对应系统的单文件压缩包，解压即可双击或在终端运行（无需安装 Node.js 或拉取源码）：
        </p>
        <div class="download-grid">
          <a
            class="dl-pill"
            href="https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest"
            target="_blank"
            rel="noopener"
          >
            <strong>Windows x64</strong>
            <span>windows-x64.zip</span>
          </a>
          <a
            class="dl-pill"
            href="https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest"
            target="_blank"
            rel="noopener"
          >
            <strong>macOS Apple Silicon</strong>
            <span>darwin-arm64.tar.gz</span>
          </a>
          <a
            class="dl-pill"
            href="https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest"
            target="_blank"
            rel="noopener"
          >
            <strong>macOS Intel</strong>
            <span>darwin-x64.tar.gz</span>
          </a>
          <a
            class="dl-pill"
            href="https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest"
            target="_blank"
            rel="noopener"
          >
            <strong>Linux x64 / arm64</strong>
            <span>glibc &amp; musl .tar.gz</span>
          </a>
        </div>
        <div class="quick-links">
          <a class="cta" :href="withBase('/guide/quickstart')">完整下载与新手引导 →</a>
          <a class="cta-muted" :href="withBase('/guide/recovery')">卸载与升级说明</a>
        </div>
      </div>

      <div class="quick-right">
        <pre><code># 1. Linux / macOS 解压并启动（Windows 直接双击 .exe）
tar -xzf antigravity-add-model-&lt;platform&gt;.tar.gz
chmod +x antigravity-add-model
./antigravity-add-model

# 2. TUI 内鼠标点击完成：
#    [1 目录检测] → 确认或拖入 Antigravity 目录
#    [2 安装/更新] → 安全预检 → 确认并开始安装
#    重启 Antigravity → Settings → Custom Models</code></pre>
      </div>
    </section>
  </div>
</template>

<script setup>
import { withBase } from 'vitepress'
</script>

<style scoped>
.docs-home-extra {
  max-width: 1152px;
  margin: 0 auto;
  padding: 0 24px;
}

.hero-figure {
  margin: 8px 0 18px;
}

.stats-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 24px 0 36px;
  padding: 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 10px;
  border-left: 2px solid var(--vp-c-brand-1);
}

.stat strong {
  font-size: 1.08rem;
  color: var(--vp-c-text-1);
}

.stat span {
  color: var(--vp-c-text-2);
  font-size: 0.85rem;
}

.feature-gallery {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  margin: 28px 0 40px;
}

.feature-card {
  padding: 18px 18px 20px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
  transition: border-color 0.2s ease, transform 0.2s ease;
}

.feature-card:hover {
  border-color: var(--vp-c-brand-soft);
  transform: translateY(-2px);
}

.feature-card :deep(.themed-svg-figure) {
  margin: 0 0 14px;
}

.feature-card h3 {
  margin: 0 0 8px;
  padding: 0;
  border: 0;
  font-size: 1.02rem;
}

.feature-card p {
  margin: 0 0 14px;
  color: var(--vp-c-text-2);
  font-size: 0.91rem;
  line-height: 1.65;
}

.feature-card a,
.quick-panel .cta {
  color: var(--vp-c-brand-1);
  font-weight: 600;
  text-decoration: none;
}

.quick-panel {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(300px, 0.95fr);
  gap: 24px;
  align-items: center;
  margin: 40px 0 12px;
  padding: 28px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 20px;
  background: linear-gradient(135deg, var(--vp-c-bg-soft), var(--vp-c-bg-alt));
}

.eyebrow {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}

.quick-panel h2 {
  margin: 10px 0 8px;
  padding: 0;
  border: 0;
  font-size: 1.45rem;
}

.quick-panel p {
  margin: 0 0 16px;
  color: var(--vp-c-text-2);
  font-size: 0.92rem;
}

.download-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}

.dl-pill {
  display: flex;
  flex-direction: column;
  padding: 10px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
  text-decoration: none !important;
  transition: border-color 0.2s ease, transform 0.15s ease;
}

.dl-pill:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-1px);
}

.dl-pill strong {
  font-size: 0.88rem;
  color: var(--vp-c-text-1);
}

.dl-pill span {
  font-size: 0.76rem;
  font-family: var(--vp-font-family-mono);
  color: var(--vp-c-text-3);
}

.quick-links {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  align-items: center;
}

.cta-muted {
  color: var(--vp-c-text-2);
  font-size: 0.9rem;
  text-decoration: none;
}

.cta-muted:hover {
  color: var(--vp-c-brand-1);
}

.quick-right pre {
  margin: 0;
  padding: 16px 18px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 14px;
  background: var(--vp-code-block-bg);
  overflow-x: auto;
  font-size: 0.82rem;
  line-height: 1.65;
}

@media (max-width: 900px) {
  .stats-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .feature-gallery,
  .quick-panel {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 560px) {
  .download-grid {
    grid-template-columns: 1fr;
  }
}
</style>
