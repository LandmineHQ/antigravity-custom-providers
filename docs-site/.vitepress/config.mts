import { defineConfig } from 'vitepress'

// GitHub Pages project site: https://landminehq.github.io/antigravity-custom-providers/
// Override with DOCS_BASE=/ when deploying at a custom domain.
const base = (process.env.DOCS_BASE || '/antigravity-custom-providers/').replace(/\/?$/, '/')
const repo = 'https://github.com/LandmineHQ/antigravity-custom-providers'

export default defineConfig({
  lang: 'zh-CN',
  title: 'Antigravity Custom Providers',
  titleTemplate: ':title · Antigravity Custom Providers',
  description: '将外部 API 与本地模型无缝接入 Antigravity 桌面版与 IDE —— 三钩子安全扩展、四协议直连、UUID YAML 配置与跨平台可点击 TUI。',
  base,
  cleanUrls: true,
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}logo.svg` }],
    ['meta', { name: 'theme-color', content: '#2563eb' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Antigravity Custom Providers' }],
    ['meta', { property: 'og:description', content: '本地回环模型代理、三钩子安全扩展与跨平台可点击 TUI 安装工具。' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
  ],
  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    lineNumbers: true
  },
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Antigravity Custom Providers',
    nav: [
      { text: '首页', link: '/' },
      { text: '快速安装', link: '/guide/quickstart', activeMatch: '^/guide/quickstart' },
      { text: '使用指南', link: '/guide/tui', activeMatch: '^/guide/' },
      { text: '参考', link: '/reference/architecture', activeMatch: '^/reference/' },
      { text: '下载 Release', link: `${repo}/releases/latest` },
      { text: 'GitHub', link: repo }
    ],
    sidebar: {
      '/guide/': [
        {
          text: '快速上手',
          items: [
            { text: '快速下载与安装', link: '/guide/quickstart' },
            { text: '可点击 TUI 工具指南', link: '/guide/tui' }
          ]
        },
        {
          text: '配置与使用',
          items: [
            { text: 'Provider 与 YAML 配置', link: '/guide/providers' },
            { text: '数据导入导出与备份', link: '/guide/data-exchange' },
            { text: 'IDE 与 VS Code 扩展', link: '/guide/ide-and-vscode' },
            { text: '卸载、升级与排错', link: '/guide/recovery' }
          ]
        }
      ],
      '/reference/': [
        {
          text: '技术参考',
          items: [
            { text: '架构与安全边界', link: '/reference/architecture' },
            { text: 'CI、发版与文档部署', link: '/reference/ci-and-release' }
          ]
        }
      ]
    },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            noResultsText: '没有找到匹配内容',
            resetButtonTitle: '清除搜索',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭'
            }
          }
        }
      }
    },
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    darkModeSwitchLabel: '主题',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '回到顶部',
    lastUpdatedText: '最后更新',
    footer: {
      message: '本地扩展插件与跨平台 TUI 安装工具，所有模型请求直连用户配置的上游端点。',
      copyright: 'Apache-2.0 Licensed · Antigravity Custom Providers'
    },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: {
      pattern: `${repo}/edit/main/docs-site/:path`,
      text: '在 GitHub 上编辑此页'
    }
  }
})
