# 决斗推演室 · YGO combo

纯前端的游戏王工具集：卡牌检索、起手算率、真实对局与 AI 代打（OCG 内核）、录像手坑复盘与 AI Skill 包。
技术栈：Vue 3 + TypeScript + Vite + Pinia + Vue Router + ocgcore-wasm，无后端。

## 功能

### 1. 卡牌检索

- 全卡池中文索引（约 14,300 张），本地检索、无需逐次请求。
- 支持按 **卡名 / 日文名 / 英文名 / 效果文本** 联合检索，多关键词空格分隔。
- 结构化筛选：卡片种类（怪兽 / 魔法 / 陷阱）、子类型（通常 / 效果 / 融合 / 同调 / 超量 / 连接 / 灵摆 / 调整 / 速攻 / 永续 / 反击…）、种族、属性、等级·阶级·连接、攻击力 / 守备力区间、灵摆刻度区间。
- 排序、无限加载、卡片详情抽屉（中文效果、日文名、英文名、卡号、连接标记）。

### 2. combo 路线（录像录入）

- combo 不再手工编排：打一局（或导入 `.yrp`）后「绑定到卡组」，录像就是这条构筑的路线样本。
- 每份录像解析成起手、逐步操作、连锁与手坑命中点；启动点按**录像起手**自动关联（起手包含启动条件的全部卡才算命中）。详见「AI Skill 包」。
- 每份录像可以一键导出**展开链长图**（`lib/replayPoster.ts`）：起手 + 按回合 / 阶段排下来的动作时间轴，命中手坑的步骤直接标在动作下面，可下载或复制进聊天窗。
- 整套卡组可以导出**检索网络图**（`lib/flowPoster.ts` + `lib/duel/replayFlows.ts`）：汇总该卡组全部录像里「哪张卡把哪张卡从哪个区域挪到哪个区域」，卡片围成一圈，连线颜色代表区域转移类型（卡组→手卡 / 卡组→墓地 / 手卡→墓地 …），图例在图顶部。随机行为不算关系：抽卡、随机堆墓 / 随机除外不会在图上连成「谁检索到谁」，只画玩家真的选过的那张卡。弹窗里是活 canvas：点某张卡只留它与直接关联的卡和线，再点一次恢复。每份录像也能单独生成自己的检索图（只看这一条展开）。
- **手坑报告**（`lib/handtrapReport.ts`）分两个入口，互不混合：卡组维度在页面右上角，看每个手坑总共能卡住几步、占全部展开步数的比例、命中多少份录像；单份维度在每份录像的按钮上，看这条展开一共几步、哪几步会吃手坑。两边都能导出 Markdown，「步数」与展开链长图同口径。报告不统计尼比鲁与锁鸟（它们是固定计数 / 一次性生效，读不出检索链信息），但录像里的手坑点照旧包含。单份报告还有第二块**抽卡型手坑**：按回合估算「对手在这一刻丢增殖的 G / 欢聚友伴，这回合还能抽几张」（欢聚友伴按手卡 / 卡组额外 / 墓地除外分别对应噗露莉娅 / 浮华洛丝 / 喵露丝）。录像名可以随时改（对战区结束时可填写，对战分析里点「改名」）。
- 录像字节与解析结果存 IndexedDB，删除卡组不会连带清掉录像。

### 3. 起手与启动率

按主卡组构成算启动率（`lib/rates.ts` / `lib/starter.ts` / `lib/odds.ts`，重计算跑在 Web Worker 里）：

- **启动条件**是「组间满足其一、组内全部满足」，每条检查约束一组卡的**合计张数区间**（`≥1`、`≥2 ≤3`、`≤0`），所以废件可以直接写成「合计 ≤0」。
- **抽滤**（看 N 张拿 M 张 / 丢 N 张）按顺序建模，启动率因此是一条逐步推进的随机过程：精确解用「等价类压缩 + 对算子值迭代」，超出预算自动退回蒙特卡洛，还能用「交叉校验」拿同一份配置再仿真一遍对照。
- **打开页面不自动计算**：点「开始计算」才跑；配置一改，旧结果会标成「已过期」。
- 页面底部有「废件上手率 / 手坑上手率」两块**独立查表**（超几何）：手填张数，看「恰好上手 k 张」和「至少 1 张」，不参与启动率计算，张数随卡组保存。
- 「导出图片」生成竖版长图（卡组名与先后手、各启动组概率、抽滤 pp、两块上手率），先弹预览，再选「下载图片」或「复制到剪贴板」。

### 4. 真实对局（OCG 内核）

- 用 `ocgcore-wasm` 跑真实规则：可以自己操作，也可以让对手当沙包自动响应。
- 支持导入 `.yrp` 录像回放、暂存 / 恢复到任意步骤（内核确定性：同种子 + 同响应序列 → 同状态）。
- 打完可以「绑定到卡组」，成为下面的录像分析样本。
- 卡组可以一键导出成竖版长图（卡图走同源代理，画进 canvas 导出）。

### 5. 录像手坑分析

对绑定到卡组的 `.yrp` 逐份重放内核，从结构化事件流反推「假设对手手上正好有这些卡，能在第几步打断」。目前覆盖 7 张：**灰流丽、灵王的波动、无限泡影、屋敷童、幽鬼兔、锁鸟、原始生命态 尼比鲁**（抽卡型手坑如增殖的G、欢聚友伴系列故意不体现）。

判定要点：

- 召唤是否成功以内核的 `SUMMONED` / `SPSUMMONED` 为准，被神字辈无效的召唤不计入陨石次数。
- 灰流丽看「卡组 → 手卡 / 墓地 / 怪兽区」的实际移动；从卡组解放 / 当素材送墓不算。
- 屋敷童按结算结果判（墓地的卡被回收 / 回卡组 / 特召 / 除外），墓地发动的效果去卡组找牌是灰流丽的活。
- 灵王的波动按「效果里是否含特召」整次无效，命中点记在发动那一步。
- 幽鬼兔只能炸已经表侧表示在场的卡，卡片自身刚发动那一下炸不了。
- 锁鸟只在主要阶段、只由检索触发。
- **自排连锁**：同一时点自己排成 C1..Cn 时，对手只能响应最后一条，前面几条会被标成「已规避」——保留这些点是为了说明自排连锁的意义。
- 判定本身产出**全量**命中点；**skill 包与录像列表只取前 20 步**（再往后已经不算「展开被拦」），而**展开链长图与手坑报告用全量**，所以长图里能看到第 24 步这种靠后的手坑点。
- 解析结果按规则版本号缓存在 IndexedDB，规则改动后会自动标为「手坑分析已过期」并提示重新解析。

### 6. AI Skill 包

把卡组、启动率配置、手坑定义与**绑定的 .yrp 录像**拼成一套 Markdown（`00-router.md` + 分片文件）或全量文档，方便直接喂给 AI 学习这套展开与应对。

combo 通过录像录入：每份可解析的录像按**起手**挂到对应的启动点（单卡动点要求起手有那张卡，两卡 combo 要求两张同时在起手），生成 `20-replay-*.md`；启动点路由表里的 `file` 字段就指向这份路线文件。

除了本地推导，还可以点「**AI 生成 skill 包**」（需要先在「AI 设置」页开启 AI）：把卡组构筑、录像分片与手坑报告一起发给模型，让它改写 `00-router.md` / `90-fallback.md` 或新增对局思路分片（如 `10-matchup.md`），再与本地推导的骨架合并。模型失败时不会动现有包。

生成结果（本地 / AI 都一样）按卡组存在浏览器里，切页、刷新后继续显示，**只有再次点生成才会覆盖**；每个文件都能直接编辑，也可以自己新增文件（「自定义」分组），改完保存即落盘。

### 7. AI 设置与 AI 代打

AI 相关配置集中在独立的「**AI 设置**」tab：只有总开关、接口协议（OpenAI 兼容 / Anthropic）、接口地址、密钥、模型五项，改动即时保存到 localStorage。**总开关没开（或没填密钥）时，「对战区」的 AI 代打与「对战分析」的 AI 生成 skill 包都会置灰。**

温度、max_tokens、超时、工具轮数、skill 注入上限这些**仍然可以改**，只是默认值就是给本系统调好的那一组（`lib/ai/config.ts` 的 `RECOMMENDED_TUNING`）：决策要稳定所以温度 0.2、决策 512 token 够一个 JSON、超时 60 秒给慢网关留余量。一般不用动；遇到网关返回空白正文、输出被截断之类的问题再调，改坏了点「恢复推荐参数」整组写回。生成 skill 包时会自动把 max_tokens / 超时抬到推荐下限（8192 token / 180 秒），不需要单独设置。

对局页可以开「AI 代打」，让模型接管我方操作。策略是**先规划、再执行、被打断才重规划**：

- **起手规划**：第一次轮到我方操作时，把起手、卡组构成与 skill 索引交给模型，产出一条路线（终场目标、执行顺序、要避免的坑、手坑应对）。模型可以用 `read_skill` 工具按需拉取具体分片，不必一次塞进全文。
- **沿路线执行**：路线在手就**全部本地执行**，一步一问模型的情况不会出现——候选能按路线里的卡名 + 动作对上就照路线走，对不上退确定性策略（连锁放弃响应、主要阶段收尾、取牌按 墓地 > 卡组 > 手卡 > 场上 顺序）。解放 / 弃手卡 / 格位这些岔路也走本地裁定。
- **打断重规划**：事件流里出现对手连锁或我方效果被无效时标记打断，下一次主要阶段操作前带着「发生了什么」重新规划；路线连续 3 步对不上局面同样视为偏离。**只有「还没有路线」或「刚被打断」才走单步决策**（`decide()` 的 json 小 prompt）。

单步决策时候选统一编号再交给模型，回应只需给编号，编号 → 内核响应是确定性映射。两种回答形态：

- **单选**：主要阶段操作、连锁响应、是/否、效果分支、表示形式，`action` 给一个数字。
- **多选**：检索选卡、解放、凑数值，`action` 给编号数组，数量必须落在内核的 min–max 内。候选卡片会带区域、卡名与效果摘要，检索时模型据此判断该拿哪张。可选项正好等于必须选的数量时直接作答，不问模型。

格位放置与排列顺序仍走确定性策略（候选多、选错会被内核判非法，且对结果影响很小）。

模型输出不是合法 JSON、空白内容或编号越界都会重试一次，仍失败则退回最保守的合法动作（单选：放弃响应 > 结束回合；多选：按固定顺序取满足条件的前几张），保证内核不会卡死。

模型接入支持两套协议，配置存在 localStorage（`ygo-ai-config`），不进对局记录。**接口地址是自由输入框**，不绑定任何服务商——下面的反代只是「浏览器直连会被 CORS 挡掉」时的默认值：

- **OpenAI 兼容**：请求 `/chat/completions`，任何实现该格式的服务都能用（DeepSeek、OpenAI、OpenRouter、vLLM、One API / New API 网关…）。填根地址会自动补 `/chat/completions`，也可以直接填完整地址（含 query，如 Azure 的 `?api-version=`）。设置页有 DeepSeek / OpenAI / OpenRouter 的快捷填入，但它们只是示例。
- **Anthropic**：请求 `/v1/messages`，密钥走 `x-api-key` 并带 `anthropic-version`，工具调用在内部转换成 `tool_use` / `tool_result`。地址同样可以填官方域名、第三方兼容网关或自建反代；直连 `api.anthropic.com` 时会带上允许浏览器访问的请求头，但仍受 CORS 限制。
- 协议只决定**请求格式**，与地址无关：把 OpenAI 格式的服务地址填进「OpenAI 兼容」，把 Anthropic 格式的填进「Anthropic」即可。

**关于 API Key：我们不保存你的密钥。** 本站是纯前端页面，没有后端与任何服务端存储，密钥不会被上传、收集或写进数据库；为了不用每次重填，它只写在你本机浏览器的 localStorage（`ygo-ai-config`），由页面在发请求时读取。对局记录、导出的 AI 决策日志（该项固定写「密钥：已省略」）与 skill 包文件都不含密钥。换设备 / 清理浏览器数据后需要重新填写，想让某个 Key 立刻失效请去服务商后台吊销。

### 8. 使用说明与全站数据备份

「使用说明」页（`/guide`，导航最后一项）把整条链路讲一遍：卡组 → 实战录像 → 展开分析 → skill 包 → AI 代打，并附功能导航表、AI 开启步骤和常见问题。首页也放了入口。

同一页底部是**全站数据备份**（`lib/siteData.ts`）：

- **导出**：把 localStorage 里的卡组、手坑配置、自定义卡、skill 包、暂存、主题、AI 配置，和 IndexedDB `ygo-skill` 里的全部录像打包成一个 `.json`（录像字节转 base64）。**不含 API Key**（字段清空），**不含卡库缓存**（十几 MB，可随时重新下载）。
- **导入**：覆盖式恢复。同名 localStorage 项直接替换，录像库整表清空后重写；库里缺表时会按备份里的结构补建，所以换浏览器 / 换设备也能恢复。导入不会覆盖本机已有的 API Key，完成后自动刷新页面。

## 本地运行

```bash
npm install
npm run dev        # http://localhost:5173
npm run typecheck  # vue-tsc --noEmit
npm run build      # 产物输出到 dist/
npm run preview
```

对局内核需要的 Lua 脚本与卡名描述已经在 `duel-assets/` 里；内核升级导致脚本对不上时可以重新拉取：

```bash
npm run assets:duel              # 复用 .cache 里已经下过的上游包
npm run assets:duel -- --refresh # 忽略缓存，重新下载上游（想跟上刚出的新卡用这个）
```

卡组构建的禁卡表默认读 `public/banlists.json`，卡表更新后重新生成一份即可（站内也能点环境按钮从远端更新）：

```bash
npm run assets:banlist   # 拉 YGOPRODeck 的 TCG / OCG 禁卡表，覆盖 public/banlists.json
```

纯静态站点。若部署到 Nginx 等服务器，请为 History 路由配置回退到 `index.html`：

```nginx
location / {
  try_files $uri $uri/ /index.html;
}
```

要用「AI 代打」还需要把模型请求反代成同源（否则浏览器会被 CORS 挡掉）：

```nginx
# OpenAI 兼容（DeepSeek / 自建网关）
location /api/llm/ {
  proxy_pass https://api.deepseek.com/;
  proxy_set_header Host api.deepseek.com;
  proxy_read_timeout 120s;
}

# Anthropic（只有选了 Anthropic 协议才需要）
location /api/anthropic/ {
  proxy_pass https://api.anthropic.com/;
  proxy_set_header Host api.anthropic.com;
  proxy_read_timeout 120s;
}
```

不想在站点侧转发的话，也可以在 AI 设置里把接口地址填成自己的网关，模型请求完全由浏览器直连。dev 环境的两个反代目标可用 `VITE_LLM_PROXY_TARGET` / `VITE_ANTHROPIC_PROXY_TARGET` 覆盖。

## 数据来源

- 卡牌数据：`https://ygocdb.com/api/v0/cards.zip`（中文卡库，约 2.4MB 压缩包）。首次打开时下载、解压并归一化，随后缓存到 IndexedDB，之后离线可用。
- 卡图：`https://cdn.233.momobako.com/ygopro/pics/{id}.jpg`，失败时回退 YGOPRODeck 图源。
- 卡库不可用时会自动退回 ygocdb 在线检索接口。
- 禁卡表（TCG / OCG）：`https://db.ygoprodeck.com/api/v7/cardinfo.php?banlist={tcg|ocg}`，按卡号的 `ban_tcg` / `ban_ocg`（Forbidden / Limited / Semi-Limited）取限用张数。接口不允许 `banlist=md`，所以站内不提供 Master Duel 环境。构建期快照由 `npm run assets:banlist` 生成到 `public/banlists.json`；站点运行时优先用 localStorage 缓存，其次快照，过期可手动从远端刷新。
- 对局脚本 / 描述：`duel-assets/`（`npm run assets:duel` 从 ocgcore 官方脚本、MyCard 先行服脚本与 ygopro 数据库拉取）。
- 先行卡：MyCard 客户端已经能打、KONAMI 还没正式发售的卡，CardScripts 里没有脚本，`assets:duel` 会从 `mycard/ygopro-scripts` 补一份到 `duel-assets/scripts/mycard/`。
- 这些脚本会用 `aux.AddXyzProcedure`、`aux.SelectFromOptions` 这类 EDOPro 公共脚本里没有的 MyCard 私有辅助函数。以前这类脚本只能整张跳过（硬塞进来会让卡注册失败、比没脚本更糟），现在补了一层兼容层：把 MyCard 的 `utility.lua` / `procedure.lua` 抄进来，并在两者之间插「快照 → 还原」脚本，保证 EDOPro 原有实现不被覆盖（MyCard 的 `utility.lua` 第一行是 `Auxiliary={}`，会清空整表）。顺序写死在 `src/lib/duel/scripts.ts` 的 `SUPER_PRE_HELPERS` 里，不要调整。
- 除了 `aux.*`，MyCard 还在**内核里内置**了一批 EDOPro 没有的 `Card.IsFusionType` / `Card.IsLinkType` / `Card.IsLinkAttribute` 这类判定（109 个脚本在用，公共脚本里根本没有定义）。这类缺失最阴的地方是**初始化不报错**：`aux.FilterBoolFunction` 只是把它包起来，等玩家真的去 Link / 融合召唤、求值召唤条件时才 `attempt to call a nil value`，表现就是「这张卡点了没反应、不能召唤」。`mycard-compat.lua` 里按 EDOPro 的基础判定补了这 10 个方法，新增超先行脚本时如果又出现「能加进卡组但出不了场」，先查脚本里有没有别的 MyCard 专有 API。
- 超先行服（`npm run assets:duel -- --superpre`）：数据源与 mycard.world 的 `#/superpre` 页面一致（`data/latest-tag.txt` 给出补丁包地址、`data/test-release-v2.json` 是卡表）。做两件事：
  1. 站内卡库能对上正式卡号的卡：脚本改名成 `c<正式卡号>.lua` 写进 `scripts/local/`；
  2. 还没定正式密码的新卡：沿用临时编号（`1013xxxxx` / `1002xxxxx`），脚本进 `scripts/superpre/`，卡数据（包里的 `test-release.cdb`）合并进 `cards.json`，卡图落到 `duel-assets/pics/superpre/`，前端卡库条目生成 `superpre-cards.json`（打开卡库时自动合并，搜索 / 编卡组 / 对战都能直接用，卡图走同源 `duel-assets`）。
- 刚公布、上游还没写脚本的卡（比如新卡情报阶段的 1307 卡）：把 `c<卡号>.lua` 放进 `duel-assets/scripts/local/`，`ScriptStore` 会优先读这一层，`assets:duel` 也不会删它。注意脚本要按 EDOPro 的公共脚本 API 写（`aux.Xxx` 用 EDOPro 的实现），否则初始化阶段会报错。
- 这种脚本可以自动导入，两个参数（可重复、可同时用）：

```bash
# 递归扫描任意本地目录（EDOPro 安装目录、MC 超先行补丁解压目录都行），
# 把上游还没收录的 c<卡号>.lua 补进 local/
npm run assets:duel -- --edopro="/path/to/EDOPro"

# 从任意脚本包补（tar.gz / zip 都认，MC 与 YGOMobile 的先行卡补丁是 zip）
npm run assets:duel -- --scripts-from="https://example.com/scripts.zip"
```

  导入规则：上游已收录的卡号跳过；`local/` 里已有的文件不覆盖（自己手改过的不受影响）；仍按 `aux` 引用筛一遍，MyCard 私有辅助函数写的脚本会被跳过。注意这两个参数只解决「脚本已经存在」的情况——CardScripts 本身没有这张卡时，用 `--edopro` 指向官方安装目录也读不出来。
- 正式服没收录的新卡 / 先行卡可以手动录入（只写卡名、种类、卡号与效果文本），与下载卡库合并使用。

## 目录结构

```
src/
  lib/
    infer.ts        # 效果文本 → 抽滤算子（启动率用）
    handtraps.ts    # 内置手坑定义（起手样本 / skill 包）
    cardDb.ts       # 卡库下载 / 解压 / 归一化 / IndexedDB 缓存
    search.ts       # 检索与筛选
    rates.ts        # 起手 / 启动率计算（+ ratesWorker.ts）
    ratesPoster.ts  # 启动率长图（启动组 / 抽滤 pp / 废件 / 手坑）
    smallWorld.ts   # 小世界现象：手卡 A → 中转 B → 目标 C 的检索路径
    deckPoster.ts   # 卡组竖版长图
    replayPoster.ts # 录像展开链长图
    flowPoster.ts   # 卡组检索网络图
    handtrapReport.ts # 手坑报告（单份录像 + 卡组维度）
    replayStore.ts  # 录像与解析结果（IndexedDB）
    skill.ts        # AI Skill 全量文档
    skillBundle.ts  # AI Skill 分片包
    skillBundleStore.ts # 生成好的 skill 包本地存档（按卡组）
    siteData.ts     # 全站数据备份 / 恢复（不含 API Key 与卡库缓存）
    ai/             # AI 代打 / AI 生成
      provider.ts   # 模型客户端（OpenAI 兼容 + Anthropic Messages）
      agent.ts      # 规划 → 执行 → 打断重规划的状态机
      question.ts   # 内核提问 → 编号候选动作
      board.ts      # 局面 → 文本
      prompt.ts     # 规划 / 决策 prompt 组装
      skillContext.ts # skill 分片索引与 read_skill 读取
      skillWriter.ts # 卡组 + 录像 + 手坑报告 → AI 改写 skill 包
      config.ts     # 模型配置（localStorage，含总开关与协议）
    duel/           # 真实对局引擎
      session.ts    # DuelSession：内核循环、提问、日志、信号
      types.ts      # DuelSignal / DuelStateView / DuelQuestion 等
      replay.ts     # .yrp → 步骤、决策、手坑命中点
      replayHandtraps.ts # 录像手坑判定规则
      replayFlows.ts # 卡 → 卡的区域转移归因（检索图数据源）
      yrp.ts / checkpoint.ts / interaction.ts / response.ts / auto.ts …
  components/       # 卡图、详情、选择器、步骤编辑器、流程树、抗性面板、对局面板
  views/            # 首页 / 使用说明 / 检索 / 卡组 / 起手率 / 对局 / 对战分析 / AI 设置
  stores/           # Pinia：卡库、卡组、手坑、主题
```

## 说明与局限

- 启动率是**模型**而不是裁定：抽滤按「看 N 张拿 M 张 / 丢 N 张」的算子序列近似，不考虑对手干扰，也不表达「必须精确检索某张」这类依赖；精确解给出的是最优操作下的结果。
- 「废件 / 手坑上手率」是纯超几何查表，只看起手张数里有没有抽到，不参与启动率计算。
- 录像分析是**潜在命中点**：录像里没有对手手牌，只表示「对手手上正好有这张卡」时的打断位置；自排连锁、成本 / 解放等特例已经在规则里处理，但仍是近似。
- 抽牌数按「手坑落地后仍成功执行的步骤」统计；如果某步被无效，则该步的召唤不计入抽牌。
- 陨石判定以「累计召唤次数」为阈值（只统计我方召唤），并按场上怪兽依赖判断清场后的可续性。

## 许可证

本项目以 [GNU Affero General Public License v3.0](./LICENSE) 授权（AGPL-3.0-only）。
修改后通过网络提供服务时，同样需要按 AGPL-3.0 提供对应源码。
