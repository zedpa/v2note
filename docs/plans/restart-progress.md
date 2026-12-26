# 原版增量重构记录

## 2026-12-22　本机同步通道修复

原来 3347 只提供静态导出，网页请求同源 `/health` 返回 404，手机和桌面均显示同步通道异常。原示例框模拟登录，不能验证真实同步。网关依赖目录也指向不完整的临时目录。已核对原版 gateway 的 package.json、pnpm-lock.yaml 与本机 `../v2note-tools/gateway-clean` 文件哈希匹配，将依赖目录指向已有的完整安装，保留旧目录链接。

### 本机运行

在本项目根目录用 PowerShell 运行 `.\scripts\start-local.ps1`。没有导出文件或需要按本机地址重新构建时，使用 `.\scripts\start-local.ps1 -Build`。脚本复用相邻的 `../v2note-tools/pg` 本机数据库及连接脚本，要求根目录及 gateway 依赖齐全。推荐本机已有的 Node 22.24。运行中的同一套健康服务会被复用。

- 手机预览为 http://127.0.0.1:3347/mobile 。桌面入口为 http://127.0.0.1:3347/ 。两个入口均使用本机账号。首次可用手机号模式和测试号码注册。不要输入生产密码。
- 网页将健康探针、接口和实时连接转发到 127.0.0.1 的 3001 端口。网关探测 55432 端口的本机 PostgreSQL。上游断开时返回 502，前端仍会显示重试。联调模式下健康检查与业务请求分开限流，避免登录后的请求集中消耗探针配额。
- 本机模式独立保存登录签名材料和缓存，禁用外部请求、邮件、模型和 OSS。普通文字日记写入本地数据库，不进入云处理。该环境用于同步联调，不代表语音、云端处理或生产部署可用。

### 验收

1. 真实服务联调中，先复现 404 和集中请求导致的 429。关闭本机网关时网页返回 502，再运行启动脚本可以恢复，网页进程保持不变。全部服务在运行时重跑脚本，三个进程均复用。
2. `RUN_LOCAL_SYNC=1` 时运行 `playwright test e2e/local-sync.spec.ts --workers=1 --retries=0`。两项均通过，覆盖真实本机账号登录、WebSocket 鉴权、网页写入、另一会话拉取原话、同一客户端编号重试、刷新和桌面告警恢复。桌面重试使用拦截的 502，恢复请求到真实网关。
3. 加载本机数据库环境后运行 `node --test e2e/local-sync-pagination.test.mjs`，同样需要 `RUN_LOCAL_SYNC=1`。旧游标将微秒截断为毫秒，51 条同一时刻记录第二页错误返回 50 条。修复后依次返回 50、1、0 条，测试清除自己创建的 51 条记录。旧 ISO 游标可继续传入，在切换到微秒加编号游标前可能重读末条一次。测试在本机库留下独立测试账号与少量合成日记。
4. 55 个前端网关健康、地址与告警测试通过。网关 TypeScript 检查及相关规格检查通过。浏览器截图与日志位于 `test-results/original22/`。本轮未做 Android 真机、线上账号与 OSS 测试，未部署。

## 2026-12-22　恢复仓库原版

用户撤回前轮视觉方向。已从 GitHub 拉取 main，`FETCH_HEAD` 和 `origin/main` 同为 `44965bc935c1118534db2bd142b20889e9f5910b`。当前目录在 `refactor/original-20261222`，原本地 main 和 restart/android-capture 仍在 `c141cee`。没有提交、推送或部署。

切换前在相邻目录 `../v2note-restart-backup-20261222` 建立工作树，分支为 `backup/restart-20261222`。逐文件校验 3,862 个文件，5 项原本已删除，Git 变更清单 645 项相同。备份的改动在该工作树中，单独检出备份分支只会得到其基线。另有本地 stash `ee865ef2a46a2ee73e3499bbc8729efaacf70eda`，包含未跟踪文件。旧 out 与 .next 也移至备份工作树。本地环境文件和签名材料留在原目录，未复制到备份。

## 原版手机录入

**2026-12-22 验收结果**。规格检查、两次 Next.js 静态构建、录入按钮相关 25 个单元测试通过。新增 6 个 Playwright 用例在原版上 2 通过、4 失败，修复后 6 个全部通过，未重试。在同一 Chrome 和 390×844 内嵌视口下，日记、待办、文字输入三组前后 PNG 的 SHA-256 分别相同。仓库构建配置跳过类型检查，本次未做全量回归、真机输入法及真实后端验收。

主代理编写规格和 Playwright 测试。Sol 仅修改 `features/recording/components/text-bottom-sheet.tsx` 处理选词回车。预览工具在仓库外 `../v2note-tools/original22/serve.mjs`，访问 `http://127.0.0.1:3347/mobile`。内嵌页提供测试用户和示例日记、待办。原始导出入口无网关，不能用于真实登录或评估同步。

Chrome 模拟触屏测试使用独立的返回用户与本机接口回放。原始导出使用临时本机端口 3350，输入法组合状态和键码 229 分别在两页失败，换行后回车与按钮提交成功。重跑使用 `WEB_URL=http://127.0.0.1:3347` 和 `playwright test e2e/mobile-text-composition.spec.ts --retries=0`。日志、失败证据和前后截图放在 `test-results/original22/`。

### 2026-12-22 安卓交互工作流与独立样例

总指挥完成 原版实验室设计（已归档）、项目技能 `.agents/skills/android-feel` 和 `tools/interaction-lab/lab.test.mjs`。Sol 实现 `scripts/android-doctor.ps1` 与 `tools/interaction-lab/` 试玩页、反馈组件及服务。技能通过 quick_validate.py 检查。保持正式界面与构建配置原样。

主代理复现弹趣模式松手后立刻开启模拟录音与减少动态，修复前输出没有断开，15 个动画仍在运行。修复后立即断开短音、清空动画和粒子并保留勾选。运行 `node.exe --test tools/interaction-lab/lab.test.mjs`，Chrome 触屏模拟 6 组均通过。覆盖三种手感、取消、反馈中断、减少动态和录音、加载后断网连点 10 次、三种手机尺寸及桌面尺寸。已看手机和桌面截图。证据在 `test-results/interaction-lab/` 下的 test.log、mobile-final.png、desktop-final.png。声音检查为浏览器音频节点调用，振动为模拟调用。

本机已核对 Java 21、SDK 36 和 Gradle 9.3.1 离线版本。Gradle 项目的 JDK 与 SDK 路径仍指向其他环境。预检显示 0 台在线设备、模拟器加速不可用。待用独立应用 ID 的测试构建接通真实录音、原生反馈和帧时间测试。此样例不计入正式 Android 验收。

### 2026-12-22 原版待办与滑动实验室

总指挥核对移动首页、日期和项目两种视图、录入和同步路径，整理移动交互地图（已归档），补充 specs/app-mobile-views-todo.md 的 4A 场景。规格和 android-feel 技能校验通过。实验室原先只有圆圈，新增左右拖动两例均在旧样例上失败。Sol 仅改 tools/interaction-lab 的两个脚本模块、页面、样式和页面控制器。主代理编写与运行两套测试并查看手机及桌面画面，复核左滑标题露出。未修改正式交互、接口和用户数据。

- `node.exe --test tools/interaction-lab/lab.test.mjs` 共 11 组通过。两卡切换时确认前一张在退场期间立即不可交互，动画结束后只剩一组操作。另测三个手感、触屏与鼠标、阈值、取消、静默和断网连点。
- `$env:WEB_URL='http://127.0.0.1:3347'` 后运行 `pnpm.cmd exec playwright test e2e/mobile-todo-swipe.spec.ts --retries=0 --workers=1 --output=test-results/todo-swipe-app`。当前原版前端配隔离接口，五例通过，涵盖切周与点按编辑、右滑完成并撤销、推迟、删除及项目详情发出完成请求。
- 实验室和原版证据在 `test-results/interaction-lab/`。见 swipe-before.log、swipe-after.log、original-swipe.log、swipe-*.png 与 app-*.png。独立诊断 `pnpm.cmd exec tsx test-results/interaction-lab/app-probe.ts` 的结果见 probe.log。原版推迟和删除撤销、详情状态、系统中断和取消勾选提示存在问题，未作通过判定。无线上数据、真实后端或真机结论。

## 2026-12-22　交互实验室与开发指令消融

[本地工作台](http://127.0.0.1:3358/studio) 提供 43 个入口，含 9 个页面路由、首页的 15 个面板、待办滑动及模拟录音。样例可调手感，原版预览保留自身动效。反馈只存在当前浏览器，复制时附设置和场景链接。真实服务与用户授权均未接入实验室。预览依赖静态导出和首页构建结果，目录变更由契约检查发现，构建兼容性由浏览器巡检验证。

[评分卡](../../reports/context/index.html)　[预登记](../../reports/context/preregister.json)　[清单](../../reports/context/inventory.csv)　[片段分类](../../reports/context/claims.csv.gz)　[原根指令复核](../../reports/context/root-review.csv)　[九次结果](../../reports/context/scorecard.json)

- 唯一任务是修复待办行滑动中断及再次拖动。九个独立干净提交共享 111 份源文件，仅开发文本不同。A 有 343 份，B 有 7 份，C 仅根指令。每组各 3 次。实现用 gpt-6.2-sol，盲评用 gpt-6.3-astra。按预先登记的规则，大组中位数须增加至少 2/20，依次比较 B 与 C、A 与胜者。
- 开启根指令及目标源文件后，选读均为零。复核了 27 个独立会话的读文件请求和输出事件。使用受控选读，每次最多 5 个文件各 16,000 字节。评委只收到无注释匿名差异及编译产物。最初模拟 DOM 缺少坐标 API，全部产物统一改用 Chrome 复测，并对照评委输入中的 JS 字节。A 得 18、18、18，B 得 17、18、18，C 得 18、18、18。C 相比 A 的两阶段输入正文中位数从 68,496 字节降至 19,226 字节，含系统提示的输入 token 中位数从 48,477 降至 34,211。未观察到额外资料带来中位数改善，单项任务和受控选读不支持对个别文件作因果推断。
- 9 次都漏掉已展开后连续移动、短拖保持展开两项。已加入 Vitest 并修复原版滑动。修复前 Chrome 探测 9/16，修复后 16/16。CI 增加前端类型阻断、实验室构建、浏览器测试、上下文及产品提示保护。已用语法与 AST 检查替换未安装的 ESLint 入口。归档后仍检查新增规格回写、密钥和格式，取消 SDD_SKIP 旁路。
- 569 项共 13,282,096 字节，487 项移出工作区、6 项精简、76 项保留。未发现 Cursor 专用规则。43,228 个片段按模式分类，D 11,900、E 10,426、J 20,902。E 中 301 个命中规则或测试关键词，10,125 个仅为候选。匹配不等于强制覆盖。旧规格含未逐条复核的业务要求，可按清单哈希恢复。网关运行提示与产品资料单独保留。
- 同级目录 `../v2note-tools/ablation-2212/` 保存原文 before.zip、原始移出文件 retired 及包括输入、输出、脚本与读记录的 evidence.zip。SHA-256 依次为 `3E48578B376F8D3F991FC79AC8DD2A759BC240CA6D11F9A52792FB84869DBAB8` 和 `D2E0E4566BC0F66F1C9758C030073C70E17AC6CF4FD5C2353855331634F94AC0`。两个压缩包仅在本机，未推送。
- 验收日志位于 `test-results/interaction-lab/`。前端全量 1,056 项、网关日期及模板同步 44 项、仓库契约 10 项、前后端类型、语法及全量日期锁检查通过。首次直接构建误用非本地网关，原版 E2E 仅 4/11 通过，详见 pre-local-fix.log。改用本地构建包装器后 3347 健康探测 200，Chrome 单 worker 无重试，原版输入及左右滑 11/11，实验室复跑 17/17。基础数据均为模拟。另修复鸿蒙 PCM 拼接，未做设备录音验证。未执行网关全量、GitHub 远程工作流、真机、发布或迁移。上节列出的其他待办状态问题仍需单独验收。

## 2026-12-22　待办日期交互探索

[并排试玩](http://127.0.0.1:3358/studio?scene=date-split&compare=1) 围绕「找一天，安排一件事」保留原版对照。A 参考 [Stringers 弹性分屏实现](https://stringers.io/motion/code/expo/split-screen-elastic-sheet.tsx) 和 [参考实录](https://stringers.io/motion/videos/expo/split-screen-elastic-sheet.mp4)，手指带动上下两块区域，中心点按新增。B 借鉴 [半圆触感转盘](https://stringers.io/en/motion/semicircle-tactile-wheel-picker/) 探索按任务量选日。两版用相同的独立示例数据。任务随刷新重置，专题想法与场景文字反馈可另存本机。手动加载参考文件仅在本页预览。

- 先用 Chrome 触控事件复现子元素移交指针时误取消、快速切周后点击失效，以及沙箱内无法新增。修复并保留回归用例。实验室 26/26、仓库契约 10/10、pnpm lint 通过。未改变原版产品和网关。
- 浏览器录屏与日志在 test-results/interaction-lab/ 的 prototype-split.webm、prototype-dial.webm、checkall.log、date-contract.log、date-lint.log 和 date-raf.json。桌面无头 Chrome 390×844 四次手势采样含静止时间，两个方案的帧回调间隔中位数均为 16.7ms，P95 均为 16.8ms，超过 33ms 的间隔分别为 4 次和 1 次。ADB 未检测到设备，未验证安卓实际呈现帧率、功耗或振动。

## 2026-12-22　中缝速记与日记排版

- [待办创建对照](http://127.0.0.1:3358/studio?scene=date-compose&compare=1) 的验收目标是单手选日后就地录入。轻点中缝输入，拖动收放日历，长按松手只生成可编辑示例，左滑或中断取消。中文组词回车不发送，提交和撤销仅作用于选中日期与当前方案。更多选项中提醒仅展示。
- [日记排版对照](http://127.0.0.1:3358/studio?scene=journal-folio&compare=1) 用同一组内容比较连续阅读与按时刻找原话。A 一日一页按段落全文排列，B 时光长卷点选和拖动时间轴切换展开项。滑动日期栏翻日，正文可滚动。两边均可调整字号、全屏阅读、随手写。待办和日记示例变更在刷新后清空。
- 可执行规格见 tools/interaction-lab/compose-journal.test.mjs。Chrome 触控模拟新增 7 组通过，完整实验室串行回归 34/34，仓库契约 10/10，语法、pitfall-lint 与 check-contracts 均通过。直接访问 3358 验证左右隔离及 18:25 语音条目定位，3347 应用已渲染，3347 和 3001 健康检查均为 ok。日志在 test-results/interaction-lab/ 下的 lab-final-check.log、compose-contracts.log、compose-lint.log、compose-live.log。
- 误用全局 pnpm 12 导致依赖重建中断。已保留中断目录，并使用 pnpm 10.32.1、冻结锁文件、离线缓存和 --ignore-scripts 恢复全部 810 个依赖，见 restore-local-store.log。未进行安卓真机、真实录音、通知和云同步验收。此次原型未改原版交互，未发布。

## 2026-12-22　原版 UI 走查与讨论

用户决定保留原版日记。本轮只调查和出具[走查报告](ui-walk-2026-12-22.md)，未修改产品。原版预览 41 场景逐屏取证，现有触控和输入回归 11/11，本机同步 2/2。新增走查复现保存失败后原文消失、未显示首次云处理选择、撤销推迟和删除无效、未来日期推迟反向、状态提示不一致、搜索结果打不开全文等问题。日志、截图和探索脚本在 test-results/ui-walk。仅用本机测试账号与样例，未连安卓真机，未发布。优化次序等待讨论。

## 2026-12-22　原版功能修复与验收

保留原版日记和左右滑。按[验收规格](ui-walk-2026-12-22.md)执行，未发布。所有证据文件位于本机 test-results/ui-repair，测试只操作合成账号与隔离数据。

- 增强的待办检查在旧构建上 2 通过、7 失败，见 before-todo.log。现版推迟基于原计划与今天中较晚的日期，保持钟点。删除暂存 3.5 秒，到期提交。若浏览器已关，原账号下次打开待办时继续。关闭窗口前撤销会保留原任务。完成/取消提示、项目计数、开始时间排序、窄屏删除键已修正。
- 文字和录音主入口先落本机。首次允许仅处理当条及后续新内容。授权按账号保存。历史缺损的同 ID 请求会收到冲突响应，不覆盖旧行。事务保存原文、摘要、标签与录入时间。服务端创建时间保留给增量同步，客户端时刻单独存储。快捷录入沿用已有授权，未授权时仅本机，需从主录入或设置选择。已发出的待办如果丢失回执，保留原话并显示待确认，无自动重发。
- 第一轮拒绝麦克风后出现输入框又被抬手关掉，见 mic-watch.log，已修复。夜间首开进入后有内容再刷新仍可显示有效日报，更新测试覆盖这一分支。搜索点开全文并返回、聊天按账号恢复草稿，地图工具栏可切换。旧报告的桌面地图截图已在复验时更新，原始遮挡证据保留在 test-results/ui-walk/pc.log 与 nav-map.png。
- 最终 [E2E 27/27](../../test-results/ui-repair/e2e-final.log)，单 worker 无重试。包括本机网关联调、触控模拟、合成录音和故障注入。另用本机网关测试推迟、删除与撤销，等待 3.5 秒窗口结束后重载，四项原始 ID、时刻和完成状态不变，见 [接口记录](../../test-results/ui-repair/real-undo.log) 和 [刷新截图](../../test-results/ui-repair/live-restored.png)。[360 宽编辑](../../test-results/ui-repair/nav-edit.png) · [首次选择](../../test-results/ui-repair/nav-consent.png) · [地图](../../test-results/ui-repair/nav-map.png) · [草稿](../../test-results/ui-repair/nav-draft.png)。
- [前端专项 578/578](../../test-results/ui-repair/frontend-final.log) · [网关专项 63/63](../../test-results/ui-repair/gateway-final.log) · [两端类型](../../test-results/ui-repair/typecheck-final.log) · [静态检查与契约 10/10](../../test-results/ui-repair/lint-final.log) · [本地构建](../../test-results/ui-repair/build-final.log)通过。构建有 duration-[80ms] 类名歧义警告。本机 3347、3001 健康，3358 可用。
- 未做安卓真机、生产同步、真实语音识别、模型效果或全库回归。尚需讨论待办命令结果的服务端幂等与补查、识别语义、跨设备冲突及原生提醒。独立聊天、桌面写作等入口不在本轮云处理选择验收范围。未发布或迁移。
