// @vitest-environment node

import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AigcMcpClient } from "../../shared/aigc-contracts";
import { hashPassword } from "../auth";
import { openDatabase } from "../database/database";
import { runMigrations } from "../database/migrator";
import { registerApiV1Namespace } from "../http/api-versioning";
import { createIdentityRepository } from "../identity/identity-repository";
import { createDataPaths } from "../paths";
import { registerAigcMcpRoutes } from "../routes/aigc-mcp";
import { createAuthService } from "../routes/auth";
import { registerOriginProtection } from "../routes/origin-protection";
import { AigcAssetService } from "./aigc-asset-service";
import { AigcMcpService } from "./aigc-mcp-service";
import { AigcTaskRepository } from "./aigc-task-repository";

const roots: string[] = [];
const base = "/api/v1/aigc/mcp";
const scope = { name: "同名客户端", interfaceIds: ["image"], operations: ["list", "upload", "get", "download"] as const };

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** 在临时目录使用真实的授权、任务历史和文件存储，无需连接生成渠道。 */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bugpaw-mcp-delete-"));
  roots.push(root);
  const paths = await createDataPaths(root);
  const database = openDatabase(paths.databaseFile);
  runMigrations(database);
  const assets = new AigcAssetService(root);
  const tasks = new AigcTaskRepository(join(root, "tasks.json"));
  const getInterface = vi.fn(async () => ({ mcpPublishEnabled: true }));
  const service = new AigcMcpService({
    database, keyFile: join(root, "mcp.key"), assets, interfaces: { get: getInterface } as never,
    tasks: { listRecords: () => tasks.list(), get: (id: string) => tasks.get(id) } as never,
    connections: {} as never, publicFiles: {} as never, workflows: {} as never,
  });
  const issue = () => service.create({ ...scope, operations: [...scope.operations] });
  const upload = (client: AigcMcpClient) =>
    service.upload(client, Readable.from("image"), "input.png", "image/png");
  return { root, paths, database, service, tasks, assets, getInterface, issue, upload };
}

describe("永久删除 MCP 客户端", () => {
  it("接口下线后仍能删除，保留执行中和已完成任务的文件及同名客户端", async () => {
    const { root, paths, database, service, tasks, assets, getInterface, issue, upload } = await fixture();
    const first = await issue();
    const second = await issue();
    try {
      const running = await upload(first.client);
      const done = await upload(first.client);
      const unused = await upload(first.client);
      const other = await upload(second.client);
      const output = await assets.saveOutput("done", Buffer.from("result"), "result.png", "image/png");
      const now = new Date().toISOString();
      for (const [id, file] of [["running", running], ["done", done]] as const) {
        const input = { assetId: file.inputId, name: file.name, mediaType: file.mediaType };
        await tasks.create({
          id, interfaceId: "image", interfaceName: "图片", channelId: "test",
          status: id === "done" ? "succeeded" : "running", createdAt: now, updatedAt: now,
          mcpOrigin: { clientId: first.client.id, requestKey: id, requestHash: id },
          inputs: { image: id === "done" ? [input] : input }, assets: id === "done" ? [output] : [],
        });
      }
      const before = await tasks.list();
      const history = await readFile(join(root, "tasks.json"), "utf8");
      getInterface.mockClear();
      getInterface.mockResolvedValue({ mcpPublishEnabled: false });
      await service.deleteClient(first.client.id);
      expect(getInterface).not.toHaveBeenCalled();
      expect(service.authenticate(first.token)).toBeUndefined();
      expect(service.authenticate(second.token)).toEqual(second.client);
      expect(service.copyKey(second.client.id).token === second.token).toBe(true);
      expect(service.listClients()).toEqual([second.client]);
      expect(await assets.resolveInputPath(unused.inputId)).toBeUndefined();
      for (const file of [running, done, other]) expect(await assets.resolveInputPath(file.inputId)).toBeDefined();
      expect(await assets.readOutput("done", output.id, 100)).toEqual(Buffer.from("result"));
      expect(await tasks.list()).toEqual(before);
      expect(await readFile(join(root, "tasks.json"), "utf8")).toBe(history);
      getInterface.mockResolvedValue({ mcpPublishEnabled: true });
      const replacement = await issue();
      await expect(service.get(replacement.client, "running")).rejects.toMatchObject({ code: "MCP_TASK_NOT_FOUND" });
      await expect(service.output(replacement.client, "done", output.id)).rejects.toMatchObject({ code: "MCP_TASK_NOT_FOUND" });
      await expect(service.deleteClient(first.client.id)).rejects.toMatchObject({ code: "MCP_CLIENT_NOT_FOUND" });
      expect(service.authenticate(replacement.token)).toEqual(replacement.client);
    } finally { database.close(); }

    const reopened = openDatabase(paths.databaseFile);
    try {
      expect(reopened.readOne("SELECT id FROM aigc_mcp_clients WHERE id = ?", [first.client.id])).toBeUndefined();
      expect(reopened.read("SELECT client_id FROM aigc_mcp_uploads")).toEqual([{ client_id: second.client.id }]);
      expect(reopened.read("PRAGMA foreign_key_check")).toEqual([]);
    } finally { reopened.close(); }
  });

  it("可直接删除历史已撤销记录，不校验已删除的授权接口", async () => {
    const { database, service, getInterface } = await fixture();
    try {
      const now = new Date().toISOString();
      database.write(
        `INSERT INTO aigc_mcp_clients(id,name,token_hash,interface_ids_json,operations_json,created_at,revoked_at)
         VALUES (?,?,?,?,?,?,?)`,
        ["old", "历史客户端", randomBytes(32).toString("hex"), '["removed"]', '["list"]', now, now],
      );
      expect(service.listClients()).toMatchObject([{ id: "old", revokedAt: now }]);
      await service.deleteClient("old");
      expect(getInterface).not.toHaveBeenCalled();
      expect(service.listClients()).toEqual([]);
    } finally { database.close(); }
  });

  it("撤销和重复撤销保留记录，并发删除只有一次成功", async () => {
    const { database, service, issue } = await fixture();
    try {
      const { client } = await issue();
      await service.revoke(client.id);
      await expect(service.revoke(client.id)).rejects.toMatchObject({ code: "MCP_CLIENT_NOT_FOUND" });
      expect(service.listClients()).toMatchObject([{ id: client.id, revokedAt: expect.any(String) }]);
      const results = await Promise.allSettled([service.deleteClient(client.id), service.deleteClient(client.id)]);
      expect(results).toMatchObject([{ status: "fulfilled" }, { status: "rejected", reason: { code: "MCP_CLIENT_NOT_FOUND" } }]);
      expect(service.listClients()).toEqual([]);
    } finally { database.close(); }
  });

  it("仅工作台会话能删除，失败按阶段脱敏，撤销完成后可安全重试", async () => {
    const { paths, database, service, assets, issue, upload } = await fixture();
    const app = Fastify();
    try {
      const repository = createIdentityRepository(database);
      const password = randomBytes(24).toString("hex");
      await repository.initializeUser({ id: "owner", password: await hashPassword(password), displayName: "测试", now: new Date().toISOString() });
      const authService = createAuthService(paths, { identityRepository: repository });
      await app.register(cookie);
      registerApiV1Namespace(app);
      registerOriginProtection(app);
      registerAigcMcpRoutes(app, { authService, service });
      const login = async () => {
        const result = await authService.login(password, "local");
        if (result.status !== "authenticated") throw new Error("测试会话创建失败");
        return result.token;
      };
      const { client, token } = await issue();
      const file = await upload(client);
      const url = `${base}/clients/${client.id}`;
      const remove = (headers: Record<string, string>) => app.inject({ method: "POST", url: `${url}/delete`, headers });
      const bearer = { authorization: `Bearer ${token}` };
      const expired = await login();
      await authService.logout(expired);
      const unauthorized: Record<string, string>[] = [{}, bearer, { cookie: `pi_agent_session=${expired}` }];
      for (const headers of unauthorized) {
        const denied = await remove(headers);
        expect(denied.statusCode).toBe(401);
        expect(denied.json().error).toEqual({ code: "AUTH_REQUIRED", message: "请先登录", requestId: expect.any(String) });
      }
      const headers = { cookie: `pi_agent_session=${await login()}` };
      expect((await remove({ ...headers, origin: "https://other.invalid" })).statusCode).toBe(403);
      expect(service.authenticate(token)).toEqual(client);

      database.exec("CREATE TEMP TRIGGER fail_revoke BEFORE UPDATE ON aigc_mcp_clients BEGIN SELECT RAISE(ABORT, 'private'); END");
      const failed = await remove(headers);
      expect(failed.statusCode).toBe(500);
      expect(failed.json().error).toMatchObject({ code: "MCP_CLIENT_DELETE_FAILED", message: expect.stringContaining("无法写入撤销状态"), requestId: expect.any(String) });
      expect(service.authenticate(token)).toEqual(client);
      database.exec("DROP TRIGGER fail_revoke");

      vi.spyOn(assets, "removeInput").mockRejectedValueOnce(new Error(`/private/path ${token}`));
      const incomplete = await remove(headers);
      expect(incomplete.statusCode).toBe(500);
      expect(incomplete.json().error).toEqual({ code: "MCP_CLIENT_DELETE_INCOMPLETE",
        message: "MCP Key 已失效，清理未引用的临时上传失败，请检查任务记录和文件存储后重试删除",
        requestId: incomplete.headers["x-request-id"] });
      expect(service.authenticate(token)).toBeUndefined();
      // 即使文件清理中断，撤销状态和密文清除也应已同时提交。
      expect(database.readOne("SELECT token_ciphertext FROM aigc_mcp_clients WHERE id = ?", [client.id])).toEqual({ token_ciphertext: null });
      expect((await app.inject({ method: "POST", url: `${url}/copy-key`, headers })).statusCode).toBe(404);
      const revoked = service.listClients();
      expect(revoked[0].revokedAt).toBeTruthy();
      expect(await assets.resolveInputPath(file.inputId)).toBeDefined();
      database.exec("CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON aigc_mcp_clients BEGIN SELECT RAISE(ABORT, 'private'); END");
      const retained = await remove(headers);
      expect(retained.statusCode).toBe(500);
      expect(retained.json().error).toMatchObject({ code: "MCP_CLIENT_DELETE_INCOMPLETE", message: expect.stringContaining("删除客户端授权记录失败"), requestId: expect.any(String) });
      expect(service.listClients()).toEqual(revoked);
      expect(await assets.resolveInputPath(file.inputId)).toBeUndefined();
      database.exec("DROP TRIGGER fail_delete");

      expect((await remove(headers)).statusCode).toBe(204);
      expect((await app.inject({ method: "POST", url: `${url}/copy-key`, headers })).statusCode).toBe(404);
      const legacy = await issue();
      const legacyUrl = `${base}/clients/${legacy.client.id}`;
      expect((await app.inject({ method: "DELETE", url: legacyUrl, headers })).statusCode).toBe(204);
      expect((await app.inject({ method: "DELETE", url: legacyUrl, headers })).statusCode).toBe(404);
      expect(service.listClients()).toMatchObject([{ id: legacy.client.id, revokedAt: expect.any(String) }]);
      const active = await issue();
      const removed = await app.inject({ method: "POST", url: `${base}/clients/${active.client.id}/delete`, headers });
      expect(removed.statusCode).toBe(204);
      expect(removed.body).toBe("");
      expect(service.authenticate(active.token)).toBeUndefined();
      const stale = await remove(headers);
      expect(stale.statusCode).toBe(404);
      expect(stale.json().error).toEqual({ code: "MCP_CLIENT_NOT_FOUND", message: "MCP 客户端已不存在，请刷新列表", requestId: expect.any(String) });
      expect((await app.inject({ method: "PATCH", url, headers, payload: scope })).statusCode).toBe(404);
      for (const request of [{ method: "POST", url: base }, { method: "POST", url: `${base}/uploads` },
        { method: "GET", url: `${base}/tasks/done/assets/output` }] as const) {
        const denied = await app.inject({ ...request, headers: bearer });
        expect(denied.statusCode).toBe(401);
        expect(denied.json().error.code).toBe("MCP_AUTH_REQUIRED");
      }
    } finally { await app.close(); database.close(); }
  });
});
