# AICookCode Cookbook 新增项目与维护规范

本规范用于统一 `aicookcode/cookbook` 仓库下所有后续新增配套项目（文章示例、自动化模板、实战脚本）的目录命名、安全脱敏、`README.md` 结构、下载提示与双向链接要求。

---

## 一、目录与命名规范

1. **目录位置**：每个独立项目直接放在仓库根目录下，不要嵌套多层无意义目录。
2. **推荐命名格式**：`YYYY-MM-article-slug/`
   - `YYYY-MM`：与配套博客文章的发布年份和月份保持一致。
   - `article-slug`：**严格与博客 `src/content/blog/<slug>.md` 的短 slug 保持一致**（优先 2–3 个英文小写单词，用连字符 `-` 分隔）。
   - *示例*：`2026-12-gsc-ga4-automation/`、`2026-12-playwright-site-audit/`。
3. **仅保留可复现所需文件**：
   - 包含核心源码、依赖清单（`package.json` / `requirements.txt`）、脱敏配置模板（如 `sites.example.json` / `.env.example`）、工作流（`.github/workflows/*.yml`）及 `README.md`。
   - **严禁**提交 `node_modules/`、`dist/`、`.env`、临时报告/截图产物或与该项目无关的草稿文件（如 `.docx`、`.html`）。

---

## 二、安全与脱敏铁律

`cookbook` 是 **Public（公开）仓库**，提交前必须完成彻底脱敏：

1. **绝不提交真实凭据**：任何 API Key、OAuth `client_secret*.json`、Refresh Token、私钥、Webhook URL 或 `.env` 均不得进入仓库与 Git 历史。
2. **绝不提交真实业务数据与敏感标识**：真实域名、GA4 Property ID、GSC 站点 URL、Google Sheet ID、个人邮箱、Drive Folder ID 等统一使用占位符（如 `example-a.com`、`111111111`、`YOUR_SHEET_ID`、`user@example.com`）。
3. **区分“公开模板”与“私有运行”**：在子项目 `README.md` 中显式提醒读者：涉及定时监控、云端授权或个人数据的任务，应复制到读者自己的 **Private Repository（私有仓库）** 中运行，凭据仅通过 GitHub Secrets / 环境变量注入。

---

## 三、子项目 `README.md` 必备内容

每个新增子目录必须包含独立的 `README.md`，并按顺序覆盖以下模块：

1. **标题与一句话定位**：写清这个项目/模板能解决什么问题。
2. **顶部引用块（必选）**：
   - 配套博客文章链接：`https://aicookcode.com/articles/<slug>/`
   - **单独下载本目录提示**（必须包含完整目录 URL）：
     ```markdown
     > 配套详细实战教程与踩坑复盘：[`https://aicookcode.com/articles/<slug>/`](https://aicookcode.com/articles/<slug>/)
     >
     > **单独下载本目录**：可直接在 [downloadgit](https://downgit.github.io/#/home) 输入本目录地址 `https://github.com/aicookcode/cookbook/tree/main/<folder-name>` 下载。
     ```
3. **安全提醒（必读）**：说明本目录为脱敏公开模板，提醒生产运行环境使用 Private Repo + Secrets。
4. **目录结构**：用 `text` 代码块列出目录内文件与职责（若含 `.github/` 等隐藏目录，必须明确写出）。
5. **快速开始 / 复现步骤**：
   - 下载并上传时若含隐藏文件（如 `.github/`），显式提醒**不要遗漏隐藏文件夹**。
   - 若需要配置 GitHub Secrets 或环境变量，用**表格**列出名称、说明、获取来源与占位符示例。
   - 说明临时授权文件的删除时机与核心运行/验证命令。
6. **相关链接**：链接回配套博客正文、仓库主页（`https://github.com/aicookcode/cookbook`）与微信公众号「**AI煮代码汤**」。

---

## 四、根 `README.md` 同步更新规则

每次新增子项目时，必须同步更新仓库根目录的 `README.md`：

- 在 `## 文章索引` 表格中新增一行，**按发布日期倒序排列**（最新文章在最上方）。
- 格式统一为：
  ```markdown
  | YYYY-MM-DD | [文章标题](https://aicookcode.com/articles/<slug>/) | [<folder-name>](https://github.com/aicookcode/cookbook/tree/main/<folder-name>) |
  ```
- 文章标题与博客 `src/content/blog/<slug>.md` 中的 `title` 保持一致。

---

## 五、博客与 Cookbook 双向链接规范

| 方向 | 链接格式 | 说明 |
| --- | --- | --- |
| **博客 → Cookbook** | `https://github.com/aicookcode/cookbook/tree/main/<folder-name>` | 博客开头或源码说明处必须指向真实存在的目录名 |
| **Cookbook → 博客** | `https://aicookcode.com/articles/<slug>/` | 子项目 `README.md` 顶部与底部相关链接均指回真实已发布的短 slug |

---

## 六、提交前快速自检 Checklist

- [ ] 目录名符合 `YYYY-MM-article-slug/` 规范，且与博客 `<slug>` 一致
- [ ] 已彻底脱敏：无真实密钥、Token、邮箱、ID、私有域名或运行日志
- [ ] 子项目 `README.md` 顶部已添加 **`downloadgit` 单独下载本目录提示**及完整 URL
- [ ] 若包含 `.github/` 等隐藏目录，已在目录结构与快速开始中显式提醒
- [ ] 子项目 `README.md` 与博客正文已建立准确的双向链接（无 404 或占位 slug）
- [ ] 根目录 `README.md` 的「文章索引」已按日期倒序补齐新条目
- [ ] 未混入 `node_modules/`、`.env`、`.docx` 或临时构建产物
