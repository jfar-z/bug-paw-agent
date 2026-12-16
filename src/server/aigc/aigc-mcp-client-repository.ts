import type { Database } from "../database/database";

/** 客户端撤销先独立落库，文件清理失败也不能恢复授权。 */
export class AigcMcpClientRepository {
  constructor(private readonly database: Database) {}

  /** 普通撤销只接受有效客户端，永久删除还允许清理历史撤销记录。 */
  revoke(id: string, includeRevoked = false): boolean {
    return this.database.write(
      `UPDATE aigc_mcp_clients SET revoked_at = COALESCE(revoked_at, ?)
       WHERE id = ? AND (revoked_at IS NULL OR ? = 1)`,
      [new Date().toISOString(), id, Number(includeRevoked)],
    ).changes > 0;
  }

  /** 外键级联仅移除上传归属索引，任务记录和资产文件独立保存。 */
  deleteRevoked(id: string): boolean {
    return this.database.write(
      "DELETE FROM aigc_mcp_clients WHERE id = ? AND revoked_at IS NOT NULL", [id],
    ).changes > 0;
  }
}
