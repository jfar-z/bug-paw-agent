import type { AigcMcpClient, AigcMcpOperation } from "../../shared/aigc-contracts";
import type { Database } from "../database/database";

interface ClientRow extends Record<string, unknown> {
  id: string; name: string; interface_ids_json: string; operations_json: string;
  created_at: string; revoked_at: string | null; can_copy_key: number;
}

// 常规查询只投影可复制标记，避免将密文加载到列表或鉴权结果中。
const summary = `SELECT id,name,interface_ids_json,operations_json,created_at,revoked_at,
  (revoked_at IS NULL AND token_ciphertext IS NOT NULL) AS can_copy_key FROM aigc_mcp_clients`;

function toClient(row: ClientRow): AigcMcpClient {
  return { id: row.id, name: row.name, interfaceIds: JSON.parse(row.interface_ids_json) as string[],
    operations: JSON.parse(row.operations_json) as AigcMcpOperation[], createdAt: row.created_at,
    canCopyKey: row.can_copy_key === 1, ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}) };
}

/** 客户端授权、鉴权摘要及按需读取的密文共用同一行。 */
export class AigcMcpClientRepository {
  constructor(private readonly database: Database) {}

  insert(client: AigcMcpClient, hash: string, ciphertext: Buffer): void {
    this.database.write(
      `INSERT INTO aigc_mcp_clients(id,name,token_hash,token_ciphertext,interface_ids_json,operations_json,created_at)
       VALUES (?,?,?,?,?,?,?)`,
      [client.id, client.name, hash, ciphertext, JSON.stringify(client.interfaceIds), JSON.stringify(client.operations), client.createdAt],
    );
  }

  update(id: string, scope: Pick<AigcMcpClient, "name" | "interfaceIds" | "operations">): boolean {
    return this.database.write(
      "UPDATE aigc_mcp_clients SET name = ?, interface_ids_json = ?, operations_json = ? WHERE id = ? AND revoked_at IS NULL",
      [scope.name, JSON.stringify(scope.interfaceIds), JSON.stringify(scope.operations), id],
    ).changes > 0;
  }

  /** 普通撤销只接受有效客户端，永久删除还允许清理历史撤销记录。 */
  revoke(id: string, includeRevoked = false): boolean {
    return this.database.write(
      `UPDATE aigc_mcp_clients SET revoked_at = COALESCE(revoked_at, ?), token_ciphertext = NULL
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

  list(): AigcMcpClient[] {
    return this.database.read<ClientRow>(`${summary} ORDER BY created_at DESC`).map(toClient);
  }

  activeById(id: string): AigcMcpClient | undefined {
    const row = this.database.readOne<ClientRow>(`${summary} WHERE id = ? AND revoked_at IS NULL`, [id]);
    return row && toClient(row);
  }

  activeByHash(hash: string): AigcMcpClient | undefined {
    const row = this.database.readOne<ClientRow>(`${summary} WHERE token_hash = ? AND revoked_at IS NULL`, [hash]);
    return row && toClient(row);
  }

  hasCiphertext(): boolean {
    return !!this.database.readOne("SELECT 1 FROM aigc_mcp_clients WHERE token_ciphertext IS NOT NULL LIMIT 1");
  }

  activeKey(id: string) {
    return this.database.readOne<{ token_ciphertext: Uint8Array | null; token_hash: string }>(
      "SELECT token_ciphertext, token_hash FROM aigc_mcp_clients WHERE id = ? AND revoked_at IS NULL", [id],
    );
  }
}
