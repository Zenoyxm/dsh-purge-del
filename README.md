# dsh-purge-del（彻底清理）

给 DeepSeek Harness 补上缺失的「真删除」：官方会话菜单只有**归档**（把会话藏起来，日志、缓存、记账全留在磁盘），官方「删除工作区」也只删注册记录。本插件在会话行 `…` 菜单里加入「**删除会话（dsh-purge-del）**」（标签带插件名，与「彻底删除工作区（dsh-purge-del）」同款标识），点击后先弹出确认框预览将发生什么，确认后真实删除。

> 状态：**M3b 交付完毕**（会话删除 + 工作区彻底删除 + 应用内回收站 + 设置开关 + i18n zh/en + 设置页专属空间）。设计与决策历史见 `docs/设计方案.md`。

## 删除什么

确认对话框会显示会话标题、所属工作区、归档状态、**子代理会话清单（默认全勾选，可取消）**、引用该会话的**未结束定时任务**提醒，然后一次性清理：

| 位置 | 内容 |
|------|------|
| `~/.dsh/sessions/<分组>/session-<id>/` | 会话日志（`session.v4.jsonl.zstd`） |
| `~/.dsh/storages/session_projcache/sessions/session-<id>.json` | 投影缓存 |
| 工作区账本 | 该工作区 `sessionIds` 席位（经注册表写队列，内存与磁盘一起改） |
| 全局集合 | 归档集合与置顶集合中的该会话 id |
| 内存 | 活会话先 flush 再 detach（触发官方 `session/disposed` 收尾），防止「删完复活到未分组」 |
| 勾选的子代理会话 | 每个子会话走同样的 guards（活跃检查 → 卸载 → 租约 → 删文件 → 记账） |

**去向**：进**应用内回收站**（`$DSH_HOME/trash/<entry-id>/`，同卷 rename，毫秒级；见下文「回收站」一节）。

## 安全边界

- **活跃拒绝**：有正在跑的回合/后台任务/定时唤醒/活子代理时返回 409 并指名是哪一族，不写入任何东西（复用官方 `workspace/session-activity` 瀑布事件——归档前问的就是它）。
- **写租约**：detach 之后探测持久化写租约（指数退避 20→200ms），确无活跃写者才动文件；删后校验（持久化服务 stat 应为空、目录应消失），不符即报错。
- **只认 id 不认路径**：客户端只发 `sessionId`（严格格式校验，挡路径穿越），所有路径由 Host 从 `$DSH_HOME` 推导。
- **路由鉴权**：DSH 0.3.x 的 webServer 路由默认 `auth: required`，来源与凭据检查由 web 服务器层在进入 handler 之前完成；裸脚本调用得到 401（这也是"路由活着"的最快验证方式）。
- **附件不动**：`attachments/v1/objects` 是跨会话共享的内容寻址存储，无引用计数，误删风险高，不纳入。
- **成本账本不动**：`cost-meter/ledger.json` 是单个大文件，M1 不重写它。

## 回收站（M3）

入口：**DSH 设置 → 侧栏「彻底清理」→ 「打开回收站…」**。这是**应用内**回收站，不是本机回收站：

- 所有删除（会话菜单、工作区深删除、批量）先把文件 **rename 进** `$DSH_HOME/trash/<entry-id>/`，并在 `~/.dsh/storages/purge-del-trash.json` 记一条账：标题、原路径、成员列表、归档/置顶状态、大小。
- 回收站里勾选后：**恢复** = 按记录逆序移回原位 + 重写账本；工作区恢复 = `registry.create` 重建 + 成员**倒序 attach** 还原原顺序 + 恢复归档/置顶状态；**彻底删除** = 删勾选条目的回收站目录；**全部清空** = 两步确认，清掉所有。
- 工作区行 `⋯` 菜单的「彻底删除工作区（dsh-purge-del）」（order 310，与宿主菜单项同一数据贡献契约；标签带插件名，一眼可辨执行者）打开同一个确认框；**目录默认一起进回收站，无勾选**（用户决策）。确认后成员会话与目录进应用内回收站。任一成员在跑则整体拒绝（409）。
- 恢复后若内存里还留着删除前那个 detached agent（它的 Session 已被 detach，续发消息会报 `cannot append outside a SessionStore`），恢复流程会把它的 Session 重新 `enter` + `announce` 进 SessionStore，让续发直接可用。
- 扫描诊断视图（未分组/幽灵/残留缓存）已退役；`/dsh-purge-del/scan` 路由保留作诊断。

## 设置（M3b）

入口：**DSH 设置 → 侧栏「彻底清理」（回收站图标，order 40）→ 专属空间内「设置」**。两个开关存 `~/.dsh/storages/purge-del-settings.json`：

| 开关 | 默认 | 语义 |
|---|---|---|
| 删除时询问 | 开 | 关 = 点菜单直接删；活跃会话仍拒绝，拒绝原因弹框显示 |
| 子会话不询问直接级联 | 关 | 开 = 子代理会话跟着父会话一起删、不再列出勾选；关且询问关 = 子会话保留 |

## 已知限制（M3）

- 刷新是**条件式**的：仅当当前打开的会话在被删/被恢复集合里才整页刷新（探针经 `conversation.composer.dock` 槽捕获选中态）；其余情况侧栏靠实时快照掉行，别的标签页草稿与滚动位置保留。跑着的任务在 host 里继续，不受刷新波及。
- 界面文案 zh/en 双Locale（内嵌字典 + `ctx.locale` 绑定），跟随 DSH 语言设置。
- 删除/恢复后的列表刷新是**条件式**的：仅当当前打开的会话在被删/被恢复集合里才整页刷新；其余靠客户端 `sessions.refresh()` 与 host 补发投影边掉行/加行。
- 定时任务引用只在确认框里**提醒**，不清理（M3）。
- 批量删除不级联子会话；原生「删除工作区」对话框仍是只删注册的语义，彻底删除在工作区行菜单里。
- 应用内回收站占用 `$DSH_HOME` 直到清空；「全部清空」与「彻底删除」不可逆（没有本机回收站兜底）。

## 安装

```sh
dsh plugin --profile desktop add <本目录>
```

或在 DSH 的 **插件** 页用「添加插件」选择本目录。安装后重启/重组合 profile 生效。

## 测试

```sh
node test/smoke.mjs        # 112 项断言：路由鉴权、活跃拒绝、404、租约退避、级联子会话、记账清理、诊断日志等
```

## 诊断日志

客户端在关键节点（菜单点击、对话框开合、删除起止与失败、刷新触发/跳过）向 Host 上报一行日志，落在
`~/.dsh/storages/dsh-purge-del-client.log`（超过 256KB 自动轮转）。Host 侧另有 `purge-start` /
`purge-phase`（逐相位毫秒）/ `trash-entry`（含总耗时）/ `trash-restore` 落在
`~/.dsh/storages/dsh-purge-del-host.log`。排查「点了没反应/卡住/幽灵行」时先看这两个文件。

## License

MIT

## 发现与安装

- **发现页**：启用实验性组合包「自定义插件索引」，添加索引源 `git+https://github.com/Zenoyxm/dsh-purge-del.git`（索引文件 `index.json` 在仓库根），在「发现」标签页搜索「彻底清理」或 `dsh-purge-del` 安装。
- **直装**（需本机有 git）：`dsh plugin --profile desktop add "git+https://github.com/Zenoyxm/dsh-purge-del.git#a30c98951612a0ee03674f5eed635195a4a78f99"`。
- 社区市场按 `dsh-plugin` 等 topic 自动抓取公开仓库；未被收录前也可添加上面的索引源。
