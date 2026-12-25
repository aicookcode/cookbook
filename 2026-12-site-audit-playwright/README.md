# Playwright + Lighthouse 全站自动化体检（GitHub Actions + Google Drive）

零服务器成本、全托管、去噪防误报的多站点健康巡检模板：自动合并 `sitemap.xml` 与导航/页脚链接，完成死链、破图、报错、SEO 与安全头检查、桌面+移动端全页截图、Lighthouse 移动端跑分，并自动同步至 Google Drive 滚动保留最近 7 天。配套教程见 [AICookCode 文章](https://aicookcode.com/articles/playwright-site-audit/)；如需单独下载本目录，可将 [此目录链接](https://github.com/aicookcode/cookbook/tree/main/2026-12-site-audit-playwright) 粘贴到 [downloadgit](https://downgit.github.io/#/home)。

## 安全提醒（必读）

本公开目录仅包含**完全脱敏后的脚本与工作流模板**（示例域名均为 `example.com` 占位符，不含任何真实域名、邮箱、Drive 文件夹 ID、OAuth 密钥或 Refresh Token）。使用时请将本目录内容复制到你自己的 **Private 仓库**根目录，再填入真实的 `audit/sites.json` 与 GitHub Secrets。**严禁**将真实凭据、令牌或私有业务报告提交到任何 Public 仓库。

## 目录结构

```text
.
├── .github/workflows/site-audit.yml   # 每日 quick / 每周 full 定时任务 + 手动单站复测入口
├── audit/
│   ├── package.json                   # Playwright / Lighthouse / chrome-launcher 依赖
│   ├── sites.example.json             # 脱敏站点配置示例（使用时复制为 audit/sites.json）
│   ├── run_audit.mjs                  # 去噪加固版巡检核心脚本（含 --site 单站筛选）
│   └── upload_to_drive.py             # 纯标准库 Google Drive 自动建目录与 7 天滚动清理
└── README.md
```

## 快速开始

1. **创建 Private 仓库**：将本目录下的 `audit/` 与 `.github/workflows/site-audit.yml` 复制到你的私有仓库根目录（保留隐藏目录 `.github/`）。
2. **配置站点列表**：将 `audit/sites.example.json` 复制为 `audit/sites.json`，替换为你的真实域名与 sitemap 路径（未上线站点可设 `"optional": true`，脚本会优雅跳过而不中断整体任务）。
3. **签发最小权限 OAuth Refresh Token（用于 Google Drive 同步）**：
   - 使用 Google Cloud OAuth 桌面应用凭据（发布状态建议设为 `In production`，避免 7 天过期）。
   - 仅申请最小权限 Scope：`https://www.googleapis.com/auth/drive.file`（若与 GSC/GA4 监控共用同一个 Token，可与 `analytics.readonly`、`webmasters.readonly`、`spreadsheets` 合并）。
   - 在 `drive.file` 权限下，**无需手动新建文件夹或填写 ID**——首次运行时脚本会自动在 Drive 根目录创建由本应用拥有的 `网站全站体检报告` 文件夹。
4. **本地调试（可选）**：
   ```bash
   cd audit
   npm install
   npx playwright install chromium
   cp sites.example.json sites.json
   node run_audit.mjs --mode=daily --site=example.com --out=output --sites=sites.json
   ```

## GitHub Secrets 配置表

在私有仓库进入 **Settings → Secrets and variables → Actions** 配置：

| 类型 | 名称 | 示例占位符 / 说明 | 必填 |
| --- | --- | --- | --- |
| Secret | `GOOGLE_CLIENT_ID` | `YOUR_OAUTH_CLIENT_ID.apps.googleusercontent.com` | Drive 同步必填 |
| Secret | `GOOGLE_CLIENT_SECRET` | `YOUR_OAUTH_CLIENT_SECRET` | Drive 同步必填 |
| Secret | `GOOGLE_REFRESH_TOKEN` | `YOUR_REFRESH_TOKEN`（需含 `drive.file` Scope） | Drive 同步必填 |
| Variable | `DRIVE_AUDIT_FOLDER_ID` | 留空即可自动创建/查找 `网站全站体检报告`；也可填应用自建目录 ID 覆盖 | 可选 |

> 若暂不配置 Drive 密钥，`upload_to_drive.py` 会自动跳过并打印提示，不会导致体检任务或 GitHub Actions Artifact 失败。

## 首次运行与日常调度

- **日常定时（`daily`）：** 每天 `UTC 15:00` 自动运行。扫描全部发现的 URL（HTTP 状态/重定向、真死链与防爬虫 `403/429` 分栏、`/go/*` 短链 `301/302 Location` 校验、滚动触发懒加载后的可见破图、`1P Errors` 与 `3P Warn` 分离、HTML 可索引页 SEO、安全头含 `CSP Report-Only`），并为首页、导航/页脚页与近期更新页抓取桌面（`1440×900`）+ 移动（`390×844`）全页截图。
- **每周全量（`full`）：** 每周日 `UTC 16:00` 自动运行。在 `daily` 基础上为**全部发现 URL** 截图，并对核心/近期页面运行移动端 Lighthouse 跑分。
- **手动触发与单站复测：** 打开 **Actions → Site Audit (Playwright + Lighthouse) → Run workflow**：
  - `mode`：选择 `daily` 或 `full`
  - `site`：默认 `all`；填入域名/ID 子串（如 `example.com`）即可只测单个站点，通常 1–3 分钟完成。
- **报告查看与 7 天留存：**
  - Run 页面可直接查看内联 `summary.md` 总览表。
  - GitHub Actions Artifact（`site-audit-<mode>-<run_id>`）设置 **`retention-days: 7`**。
  - Google Drive 自动将每次运行归档为 `YYYY-MM-DD_<mode>_<run_id>/`，并在每次上传后自动删除超过 **7 天**的历史子目录。
- **防污染 GA4：** 脚本在 Playwright 与 Lighthouse 中均主动拦截 `google-analytics.com`、`googletagmanager.com`、`analytics.google.com`、`doubleclick.net` 等请求，并将拦截导致的 `ERR_FAILED` 噪声从站点报错中剔除。
