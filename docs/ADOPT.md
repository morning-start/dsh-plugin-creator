# 规范化与优化：把一个已有插件收进标准

生成器管「从零起一个插件」（`dsh_plugin_new`）。这个能力管另一半：**已经写好、能跑的插件，怎么补齐到同一套标准**，以及**它离标准还差什么**。

判据只有一条：**这个项目能不能自己发现自己的问题、能不能按标准发版**。不是"代码写得好不好"——那是人的判断。

两个入口，同一引擎：对话里用 `dsh_plugin_adopt`（默认只出计划），终端里用 CLI。

```powershell
node scripts/adopt.mjs <目录>              # 只出计划（默认）
node scripts/adopt.mjs <目录> --dry-run    # 看它要写什么，不写
node scripts/adopt.mjs <目录> --apply      # 写安全的那几条
```

## 标准写在一处

`lib/standard.js` 是标准的唯一写法：一个标准项目有哪些文件、`checks.json` 声明哪些规则、`package.json` 要满足什么。**同一份数据既生成又度量**：

- 模板按它生成（`templates/bundle/`），
- 这个能力按它审计，
- `scripts/try-conform.mjs` 把两者对起来：每种形状生成一次、再量一遍，少一个文件或一条规则就红。

所以不存在「模板这样、检查那样」的漂移。

## 先认形状，再谈缺什么

形状从文件读出来，不看声明——**声称一种形状、实际另一种**，正是规范化要找的东西：

| 形状 | 怎么认 |
|---|---|
| `scope: host` / `preset` | patch 里有没有 Host 级 `insert` 行；没有、但覆写了某个预设 → `preset` |
| `withTool` | 有 `tools/`，或入口模块里调了 `ctx.tools.register` |
| `withSkill` | `skills/` 下有目录 |
| `hasZh` | 存在 `locale/zh.json` |
| `client` | `package.json` 里有 `dsh.client` |

形状决定了「标准要求哪些文件」：`preset` 形状必须有 `tools/index.js`（预设行挂的就是它），`host` 形状没有这一件；有中文才有 `locale/zh.json` 与 `locale:parity` 规则。

## 三类发现，只有一类会动手

| 类 | 含义 | 例子 |
|---|---|---|
| **auto** | 确定性、幂等、不会凭空造事实 | `repository` 字段、缺的标准文件（从模板渲染）、`checks.json` 里补它已经通过的规则、`.gitignore` 条目、`market.json` 草稿、发布 workflow |
| **decide** | 需要项目主人拍 | 工具挂哪个预设、要不要客户端半边、要不要发布（`engines.dsh` / `files` 白名单）、workflow 是不是别人的 |
| **manual** | 只报告 | patch 与出货预设漂移、Host 行带来的作用域问题、今天会红的规则 |

## 它会写什么

| 动作 | 判据 | 为什么安全 |
|---|---|---|
| `add-repository` | 无 `repository`，且有 git remote | 值来自 `git remote`，不可能写错 |
| `add-ci-workflow` | 没有发布 workflow | 逐字节复制模板（带所有权标记） |
| `update-ci-workflow` | 有 workflow、**带本工具打的标记**、且内容落后于模板 | 只替换自己能证明是自己生成的文件 |
| `add-checks-json` | 没有 `checks.json` | **只写入这个项目当前已经通过的规则**，并记下 `standard` 版本 |
| `merge-checks-rules` | 有 `checks.json`，缺标准规则 | 文本手术：保留原有键、顺序、缩进与单行写法，只追加通过了的规则 |
| `bump-checks-standard` | `standard` 缺失或落后 | 只改那个数字 |
| `append-gitignore` | 缺 `node_modules/` 或 `tmp/` | 只追加，不改已有行 |
| `add-market-json` | 没有 `market.json` | 描述取自项目自己的 locale/description，带 `_note` 要求人工读一遍 |
| `add-<骨架文件>` | 缺 `README.md`、`icon.svg`、`locale/en.json`、`.gitignore` 等 | 用模板渲染的骨架，create-only |

**「规范化」不等于「重写成模板那样」。** 人写的东西一概不动：不重排 `package.json`、不重写 `index.js`、不改规则里已有的参数。

## 六条硬约束

1. **不覆盖**：文件已存在就跳过；计划做完到写入之间文件出现了，也跳过（有测试守着这个竞态）。
2. **幂等**：跑第二遍零动作（`try-conform.mjs` 与 `try-adopt.mjs` 都验）。
3. **工作区脏就拒绝**：git 就是回滚手段，脏了没法回滚。`force` 可以硬来。
4. **不在 git 里不动手**：没有版本控制就没有后悔药；没有 remote 时 `repository` 只报告不猜。
5. **不猜**：不猜预设归属、不猜要不要发布、不重排代码。
6. **不让项目变红**：规则只在**已经通过**时才写入；一个项目如果用自己的 `files-listed` 把 `package.json#files` 当白名单，那么任何新文件都会先被判为「会让它自己变红」，降级成 `decide` 而不是写进去。

## 优化 = 那份报告

`dsh_plugin_adopt` 的 plan 里，**manual 与 decide 就是优化清单**，每条都带着「为什么」：

- `checks:failing` —— 标准规则里有几条今天在这个项目上会红；先修这些，再跑一次，它们就自动进 `checks.json`；
- `patch:drift` —— 覆写了出货预设的 patch 在 DSH 升级后会静默盖掉新增的行；要不要重抄需要知道当前出货声明的样子；
- `patch:scope` —— 有 Host 行，意味着每个会话都会加载；
- `bundle:*` —— `dsh_plugin_check` 判 fail 的项，修它需要插件自己的意图。

## 一次收敛

规则要在**项目的其余部分就位之后**才能判：发布 workflow 都没建，`release:pipeline` 当然不过。所以 `checks.json` 的写入排在最后，一次 `apply` 就能收敛，不需要跑两遍。

## 验证

```powershell
node scripts/try-conform.mjs      # 标准 ↔ 模板对账；conform 的计划、应用、合并、workflow 归属、各种拒绝
node scripts/try-adopt.mjs        # 前台契约：audit 的形状、三类分桶、六条拒绝
node scripts/check-project.mjs .  # 本仓库自己的规则
```

`try-conform.mjs` 里有两条反例值得记住：把「只加通过的规则」去掉，`checks:failing` 那条会红；把 workflow 的标记判断去掉，别人的 workflow 会被替换——所以这两条守卫不是装饰。

## 它不会替你做的判断

- 工具该挂在哪个预设（`cordis.patch.yml` 覆盖谁）；
- 要不要客户端半边（验证成本翻几倍）；
- 发布不发布；
- `cordis.patch.yml` 里的出货预设段是否已经随 DSH 升级过期——**只报告**，因为改它需要知道当前 DSH 的出货声明。