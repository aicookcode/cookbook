# 多站点全站体检与 Google Drive 自动同步模板（Playwright + Lighthouse）

零服务器成本、最小权限（`drive.file`）、支持 `--site` 单站快速复测的多站点 **Playwright + Lighthouse** 全站体检模板。

> 配套详细实战教程与踩坑复盘：[`https://aicookcode.com/articles/playwright-site-audit/`](https://aicookcode.com/articles/playwright-site-audit/)
>
> **单独下载本目录**：可直接在 [downloadgit](https://downgit.github.io/#/home) 输入本目录地址 `https://github.com/aicookcode/cookbook/tree/main/2026-12-playwright-site-audit` 下载。

## 安全提醒（必读）

- **本目录（Public）**：仅用于分享脱敏后的脚本与工作流结构，**切勿**在此提交任何真实域名、密钥、Refresh Token、Folder ID 或生产报告数据。
- **你的实际运行仓库（Private）**：建议将本目录内的**全部文件（含隐藏的 `.github/` 文件夹）**复制到你自己的 **Private Repository**（私有仓库）根目录，仅通过 GitHub Secrets 注入凭据。

## 目录结构

```text
2026-12-playwright-site-audit/
├── README.md
├── .github/workflows/
│   └── site-audit.yml          # daily / full 分级调度 + --site 单站复测
└── audit/
    ├── package.json            # playwright + lighthouse 依赖
    ├── sites.example.json      # 脱敏站点清单模板
    ├── run_audit.mjs           # 全站巡检、6 类误报降噪与报告生成
    └── upload_to_drive.py      # 最小权限 drive.file 自动建目录 + 7 天滚动清理
```

## 内置去噪机制（避免无效报警疲劳）

1. **懒加载图片不再误报**：截图与统计破图前分段滚动整页，过滤隐藏祖先（`el.getClientRects().length > 0`），对可见图带超时保护等待 `img.decode()`，仅将 `complete && naturalWidth === 0` 记为破图，并跳过 `data:` / `blob:` 及 `1×1` 追踪像素。
2. **精确剔除自拦截统计噪声**：自动拦截 `google-analytics.com`、`googletagmanager.com`、`analytics.google.com`、`doubleclick.net` 等域名避免污染真实流量，同时只排除被主动拦截的 URL，并忽略良性 `net::ERR_ABORTED`。
3. **1P / 3P 报错分离**：第一方站点报错记入 `1P Errors`，第三方广告/统计组件异常记入 `3P Warn`，每天扫一眼汇总表只需 10 秒。
4. **仅对真实 HTML 做 SEO 校验**：自动排除 `.xml` / `.rss` / `.json` / `.txt` / `.pdf`、`/go/*`、`/404` 及 `noindex` 页面。
5. **联盟短链 `/go/*` 防误报**：先用 `redirect: 'manual'` 校验本站 `301/302` 与 `Location`，并对目标站探测补齐 `HEAD 404` → 桌面 UA `GET` 回退；第三方防爬虫 `403/429/404` 单独归入 `Ext /go Info`。
6. **安全头与跨区抗抖**：区分 `Content-Security-Policy` 与 `Content-Security-Policy-Report-Only`；导航遇到单次 `TimeoutError` 自动重试 1 次。

## 快速开始

### 1. 下载并上传到你的私有仓库

通过上方的 [downloadgit](https://downgit.github.io/#/home) 单独下载本目录（或克隆本仓库后取出该目录），将目录内的**全部文件（注意不要遗漏隐藏的 `.github/` 文件夹）**推送到你 Private 仓库的**根目录**下。

### 2. 准备最小权限 OAuth 2.0 凭据

在 Google Cloud Console 的现有 `In production` OAuth 2.0 凭据上新增 **`https://www.googleapis.com/auth/drive.file`** 权限（不要开通全量 `drive` 权限）。若与 GSC/GA4 监控共用同一个 Refresh Token，可与 `analytics.readonly`、`webmasters.readonly`、`spreadsheets` 合并签发。`drive.file` 仅允许脚本读写它自己创建的目录和文件，**无需硬编码 Folder ID**。

> 注意：不要提前在 Google Drive 网页端手动新建同名报告文件夹——`drive.file` 只能看到由同一 OAuth Client ID 创建的目录，交由脚本首次运行时自动创建根目录 **`网站全站体检报告`** 即可。

在 GitHub 仓库的 **Settings → Secrets and variables → Actions → New repository secret** 中配置以下 3 个 Secrets：

| Secret 名称 | 说明 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 客户端 ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 客户端密钥 |
| `GOOGLE_REFRESH_TOKEN` | 包含 `drive.file` 权限的 `In production` 正式版 Refresh Token |

> 本地用来授权获取 Token 的临时 JSON / `.env` 文件先妥善保存，等上述 Secrets 配置并首次跑通后再立刻删除，切勿提交到仓库。

### 3. 配置站点清单

复制模板并填入你自己的站点：

```bash
cp audit/sites.example.json audit/sites.json
```

尚未绑定 DNS 的筹备中站点可设置 `"optional": true`，脚本遇到 `ENOTFOUND` 会优雅跳过并记录，不会导致整个 CI 失败。

### 4. 本地测试运行

```bash
cd audit
npm install
npx playwright install chromium

# 全量跑 daily（默认读取 sites.json，报告输出至 out/）
node run_audit.mjs --mode daily

# 调试期仅复测单个站点（约 1 分钟；也可用 SITES_CONFIG_PATH 指定其他配置路径）
node run_audit.mjs --mode daily --site example-a.com
```

### 5. GitHub Actions 调度

- **每日 `daily`**：`0 15 * * *`（UTC 15:00 = 北京时间 23:00）
- **每周 `full`**：`0 16 * * 0`（每周日 UTC 16:00，增加全量截图与移动端 Lighthouse）
- **手动触发与单站复测**：打开 **Actions → Site Audit (Playwright + Lighthouse) → Run workflow**，选择 `mode`（`daily` / `full`）并传入 `site` 参数即可单站快速复测（2–3 分钟出结果）。
- **报告查看与 7 天滚动保留**：Run 页面可查看内联 `summary.md` 总览表；GitHub Artifact（`retention-days: 7`）与 Google Drive 历史子目录均自动清理 7 天前文件。

## 相关链接

- 配套博客：[Playwright 多站点全站体检：GitHub Actions 自动化实战](https://aicookcode.com/articles/playwright-site-audit/)
- 仓库主页：[aicookcode/cookbook](https://github.com/aicookcode/cookbook)
- 微信公众号：**AI煮代码汤**
