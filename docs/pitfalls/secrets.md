# 密钥与凭证陷阱（secrets）

> 来源：2026-09-24 DashScope API Key 被盗事件（fix-hardcoded-secret）。
> 脚本将真实 key 写成 `process.env.X || "sk-真实key"` 的 fallback，随 commit 推送到 GitHub 后被扫走盗用。

## 铁律

1. **任何密钥/凭证绝不进入代码库**——包括"临时调试""本地脚本""反正仓库是 private"。private 仓库会因 fork、误开 public、成员设备泄露而外流，且 GitHub 扫描机器人无差别扫 `sk-` 前缀。
2. **禁止 `process.env.X || "真实key"` 这种 fallback 写法**。这是本项目真实事故的根因。要么读环境变量，要么报错退出。
3. **进入 git 历史 = 永久泄露**。事后删代码、删文件都没有用，必须当作已泄露处理：**立即轮换/吊销 key**，历史重写（git filter-repo）只是补救不是止血。
4. 测试/脚本里需要假密钥时，用字符串拼接构造（`"sk-" + "a".repeat(32)`），避免被扫描器命中，也避免被外部机器人误扫。

## 防护机制（已落地）

- `scripts/check-secrets.mjs` — pre-commit G0 检查，扫描 staged 文件中的 `sk-` key（含 sk-proj/sk-ant 变体）/ GitHub PAT / JWT / 阿里云 LTAI / PEM 私钥块，命中即阻断提交
- 豁免：占位符、`sb_publishable_` 公开 key（token 级，不掩盖同行真实密钥）、行尾 `secrets-allow` 注释、日志/构建产物/二进制
- 紧急旁路 `SDD_SKIP=1` / `--no-verify` 仅限紧急情况
- **已知局限**：拆行拼接（`"sk-ab" + "cdef…"`）可绕过行级扫描——这是所有行级扫描器的共同限制，不要因此对扫描器产生虚假安全感；铁律第 1 条仍然是根本防线

## 各类凭证的暴露面分级

| 类型 | 可进前端/仓库？ | 说明 |
|------|----------------|------|
| `sb_publishable_` / Supabase anon key | ✅ 可 | 设计上公开，安全靠 RLS 兜底 |
| `SERVICE_ROLE_KEY` / 数据库密码 / OSS Secret | ❌ 绝不 | 只存在于 gateway/.env（已 gitignore） |
| LLM API Key（DashScope/OpenAI/Anthropic） | ❌ 绝不 | 只读环境变量，禁止 fallback 字面量 |
| JWT（任何用户的 access token） | ❌ 绝不 | 日志打印 token 也会进 hook 日志，注意脱敏 |

## 泄露后的标准动作

1. 立即在服务商控制台**吊销/轮换** key（止血，优先级最高）
2. 查调用日志确认盗用时间窗和来源 IP
3. 清除代码中的硬编码（此时只是卫生处理）
4. 评估是否需要 git filter-repo 重写历史 + force push（public 仓库意义有限，key 已被扫走）
