/** 历史令牌只有哈希，保持空值并沿用原鉴权路径。 */
export const aigcMcpKeyMigration = {
  version: 12,
  sql: "ALTER TABLE aigc_mcp_clients ADD COLUMN token_ciphertext BLOB",
} as const;
