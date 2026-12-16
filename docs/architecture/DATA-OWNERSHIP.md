# 数据所有权

| 数据 | 唯一事实来源 | 说明 |
|---|---|---|
| 用户、Web Session、Agent Profile、Session 归属、任务与运行历史、知识元数据、配置历史索引 | `app/bugpaw.sqlite3` | WAL、外键开启、Migration 管理 |
| Provider、凭据、Pi Settings | `pi/models.json`、`pi/auth.json`、`pi/settings.json` | 保持 Pi 原生格式；事务式原子替换 |
| 对话消息 | Pi Session JSONL | SQLite 不复制消息正文 |
| Agent Prompt、头像、Workspace、知识原文/解析文本 | 受管文件目录 | SQLite 只保存引用和元数据 |
| 知识全文索引 | LanceDB | 可由原文和元数据重建 |
| Runtime Event Journal | 内存 | 有界窗口；检查点只保存恢复投影，不复制完整事件 |

每个 Agent（包括 `default`）的 Pi Session 固定保存到 `pi/sessions/<agentId>/`。本轮部署会按约定清空旧数据，因此不保留根目录 Session 的兼容读取；该隔离保证删除一个 Agent 时不会移动其他 Agent 的会话。

Agent 与 Session 使用保护性外键。未明确选择“同时删除关联 Sessions”时，有 Session 的 Agent 删除请求返回 `AGENT_HAS_SESSIONS`；确认后 Session 元数据和 Agent 在同一 SQLite 事务中删除，随后才提交已暂存的 Session 文件。

删除单个 Session 时，Runtime 先阻止该 Session 的新修改并把 JSONL 原子移动到同卷暂存名；随后 SQLite 在一个事务内删除 Session 元数据及其绑定定时任务。数据库失败时恢复 JSONL，数据库提交后再清理暂存文件。清理失败只记录结构化后台错误，不把已经提交的删除伪装成可重试失败。

MCP 客户端及授权保存在 SQLite 的 `aigc_mcp_clients`，上传归属由 `aigc_mcp_uploads` 维护。永久删除先持久化撤销状态，再按任务历史保留引用的文件并清理该客户端未引用的上传，最后删除客户端行并级联移除上传索引。任务中的 `mcpOrigin.clientId` 保留原始 ID。清理失败后保留已撤销记录以便重试。

禁止恢复 `config.json`、`agent-order.json`、`sessions.json`、`session-metadata.json` 等旧应用 JSON Store。敏感凭据不得进入 SQLite、接口、日志、测试或文档。

修改持久化结构必须新增只前进 Migration，覆盖事务回滚、外键和关闭重开测试，并更新本文件。

Migration 009 增加 media_libraries 和 media_files。SQLite 负责名称、版本、归属与唯一性，原件和 JPEG 缩略图由 app/media-library/<文件 UUID>/ 独占。上传先完整接收、解码并写入独立目录，再于一个事务中插入元数据并更新库版本。整库删除在写事务内验证库名、版本和数量，级联删除全部文件记录后清理受管目录。清理错误通过 API 返回，旧链接随事务提交失效。服务在实例锁内启动时按 UUID 目录和数据库重新核对并回收中断操作的遗留文件。已有数据无需转换。旧代码无法读取媒体库，回滚代码须保留数据库与媒体目录，迁移没有降级脚本。

Migration 010 为 media_libraries 增加非空文本列 note，存量库使用空字符串，沿用原有标识与版本。库名和备注由同一 SQLite 事务保存。回滚到 009 对应的程序时保留该列，旧界面只提供原有功能。

二期媒体授权随 Agent Profile JSON 保存，媒体引用由库和文件的 UUID 组成。结果归档后由媒体库独立管理原件。接受执行时将媒体原件复制到 AIGC 私有入参、公共文件或 DAG 运行资产。DAG 资产的服务端元数据保存本次允许公网传输的判定，公网节点读取该元数据。授权与一次执行的输入不依赖名称匹配。现有库、文件及 Profile 无需离线转换。

Migration 012 为 `aigc_mcp_clients` 增加可空 BLOB 列 `token_ciphertext`。历史行保留 NULL。新签发的令牌只在内存中处理明文，哈希与密文在同一条 INSERT 中保存。鉴权仍只使用 SHA-256 哈希。AES-256-GCM 以客户端 ID 作为附加认证数据，列中依次保存 12 字节 IV、16 字节认证标签和密文。撤销时在同一条 UPDATE 中清空密文。加密文件 `app/aigc-mcp-encryption.key` 独立于 SQLite，首次签发时创建，权限为 0600。备份和恢复要同时保护匹配的文件与数据库。

迁移只向前执行。回滚旧程序时保留新增列和加密文件，旧程序可以继续按哈希鉴权，无法复制，回滚期间签发的 Key 只有哈希。旧程序撤销时可能保留密文，再次升级后仍按撤销状态拒绝读取。
