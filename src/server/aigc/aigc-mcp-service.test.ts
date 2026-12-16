// @vitest-environment node

import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AigcTaskRecord } from "../../shared/aigc-contracts";
import { hashPassword } from "../auth";
import { registerApiV1Namespace } from "../http/api-versioning";
import { createIdentityRepository } from "../identity/identity-repository";
import { createDataPaths } from "../paths";
import { registerAigcMcpRoutes } from "../routes/aigc-mcp";
import { createAuthService } from "../routes/auth";
import { registerOriginProtection } from "../routes/origin-protection";
import { openDatabase } from "../database/database";
import { runMigrations } from "../database/migrator";
import { AigcMcpService } from "./aigc-mcp-service";

const roots: string[] = [];

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

/** 令牌与任务归属使用真实数据库，生成上游以可观察的存根代替。 */
describe("AIGC MCP 服务", () => {
  it("撤销后令牌立即失效且删除密文", async () => {
    const fixture = await createFixture();
    try {
      const issued = await fixture.service.create({ name: "外部绘图", interfaceIds: ["interface-1"], operations: ["list", "run"] });
      expect(issued.token).toMatch(/^bpmcp_/);
      expect(fixture.service.listClients()[0]).not.toHaveProperty("token");
      expect(fixture.service.authenticate(issued.token)?.id).toBe(issued.client.id);
      expect(fixture.service.authenticate("invalid")).toBeUndefined();
      await fixture.service.revoke(issued.client.id);
      expect(fixture.service.listClients()[0]).toMatchObject({ canCopyKey: false, revokedAt: expect.any(String) });
      expect(fixture.database.readOne("SELECT token_ciphertext FROM aigc_mcp_clients")).toEqual({ token_ciphertext: null });
      expect(fixture.service.authenticate(issued.token)).toBeUndefined();
      await expect(fixture.service.list(issued.client, { offset: 0 })).rejects.toMatchObject({ code: "MCP_ACCESS_DENIED" });
    } finally { fixture.close(); }
  });

  it("两个客户端重开后仍能独立复制，接口下线不影响复制，密文错配不能取回", async () => {
    const first = await createFixture();
    const a = await first.service.create({ name: "甲", interfaceIds: ["interface-1"], operations: ["list"] });
    const b = await first.service.create({ name: "乙", interfaceIds: ["interface-1"], operations: ["list"] });
    first.close();
    expect((await stat(first.keyFile)).mode & 0o777).toBe(0o600);
    const bytes = await readFile(first.paths.databaseFile);
    for (const value of [a.token, b.token, await readFile(first.keyFile)]) expect(bytes.includes(value)).toBe(false);

    const { service, database, getInterface, close } = await createFixture(first.paths.rootDir);
    try {
      getInterface.mockResolvedValue(undefined);
      for (const issued of [a, b, a]) expect(service.copyKey(issued.client.id)).toEqual({ token: issued.token });
      expect(service.listClients()).toHaveLength(2);
      database.write("UPDATE aigc_mcp_clients SET token_ciphertext = (SELECT token_ciphertext FROM aigc_mcp_clients WHERE id = ?) WHERE id = ?",
        [b.client.id, a.client.id]);
      expect(() => service.copyKey(a.client.id)).toThrow(/解密失败/);
      expect(service.authenticate(a.token)).toEqual(a.client);
      expect(service.copyKey(b.client.id)).toEqual({ token: b.token });
    } finally { close(); }
  });

  it("从 011 升级中断后可重试，保留上传归属及历史 Key 的鉴权和编辑能力", async () => {
    const root = await mkdtemp(join(tmpdir(), "bugpaw-mcp-upgrade-"));
    roots.push(root);
    const paths = await createDataPaths(root);
    const db = openDatabase(paths.databaseFile);
    const token = `bpmcp_${randomBytes(32).toString("base64url")}`;
    try {
      runMigrations(db, { throughVersion: 11 });
      db.write("INSERT INTO aigc_mcp_clients VALUES (?,?,?,?,?,?,NULL)",
        ["old", "旧", createHash("sha256").update(token).digest("hex"), '["interface-1"]', '["list"]', new Date().toISOString()]);
      db.write("INSERT INTO aigc_mcp_uploads VALUES ('file','old','test.png','image/png',1,?)", [new Date().toISOString()]);
      expect(() => db.transaction(() => { runMigrations(db); throw new Error("模拟迁移中断"); })).toThrow("模拟迁移中断");
      expect(db.readOne("SELECT 1 FROM schema_migrations WHERE version = 12")).toBeUndefined();
      runMigrations(db);
      expect(db.read("PRAGMA foreign_key_check")).toEqual([]);
      expect(db.readOne("SELECT client_id FROM aigc_mcp_uploads")).toEqual({ client_id: "old" });
    } finally { db.close(); }
    const { service, close } = await createFixture(root);
    try {
      expect(service.listClients()[0]).toMatchObject({ id: "old", canCopyKey: false });
      const edited = await service.update("old", { name: "改名", interfaceIds: ["interface-1"], operations: ["run"] });
      expect(edited.canCopyKey).toBe(false);
      expect(service.authenticate(token)).toEqual(edited);
      expect(() => service.copyKey("old")).toThrow(/历史 Key/);
    } finally { close(); }
  });

  it("管理接口每次校验真实会话，禁止缓存，文件丢失或撤销后不返回明文", async () => {
    const { service, database, keyFile, paths, close } = await createFixture();
    const app = Fastify();
    try {
      const repository = createIdentityRepository(database);
      const password = randomBytes(24).toString("hex");
      await repository.initializeUser({ id: "owner", password: await hashPassword(password), displayName: "测试", now: new Date().toISOString() });
      const authService = createAuthService(paths, { identityRepository: repository });
      await app.register(cookie);
      registerApiV1Namespace(app);
      registerOriginProtection(app);
      registerAigcMcpRoutes(app, { service, authService });
      const login = async () => {
        const result = await authService.login(password, "local");
        if (result.status !== "authenticated") throw new Error("测试登录未通过");
        return result.token;
      };
      const session = await login();
      const headers = { cookie: `pi_agent_session=${session}` };
      const base = "/api/v1/aigc/mcp/clients";
      const payload = { name: "新客户端", interfaceIds: ["interface-1"], operations: ["list"] };
      const issued = await app.inject({ method: "POST", url: base, headers, payload });
      expect(issued.statusCode).toBe(201);
      expect(issued.headers["cache-control"]).toBe("no-store");
      const { client, token } = issued.json();
      const summary = { ...payload, id: client.id, createdAt: client.createdAt, canCopyKey: true };
      expect(client).toEqual(summary);
      expect((await app.inject({ method: "GET", url: base, headers })).json()).toEqual({ clients: [summary] });
      expect((await app.inject({ method: "PATCH", url: `${base}/${client.id}`, headers, payload })).json()).toEqual({ client: summary });
      const url = `${base}/${client.id}/copy-key`;
      const copy = (requestHeaders: Record<string, string>) => app.inject({ method: "POST", url, headers: requestHeaders });
      const withoutSession: Record<string, string>[] = [{}, { authorization: `Bearer ${token}` }];
      for (const h of withoutSession) {
        const denied = await copy(h);
        expect(denied.statusCode).toBe(401);
        expect(denied.json().error).toEqual({ code: "AUTH_REQUIRED", message: "请先登录", requestId: expect.any(String) });
      }
      expect((await copy({ ...headers, origin: "https://other.invalid" })).statusCode).toBe(403);
      await authService.logout(session);
      expect((await copy(headers)).statusCode).toBe(401);
      headers.cookie = `pi_agent_session=${await login()}`;
      const success = await copy(headers);
      expect(success.statusCode).toBe(200);
      expect(success.headers["cache-control"]).toBe("no-store");
      expect(success.json()).toEqual({ token });

      const file = await readFile(keyFile);
      await unlink(keyFile);
      const failed = await copy(headers);
      expect(failed.statusCode).toBe(500);
      expect(failed.json().error).toEqual({ code: "MCP_KEY_STORAGE_FAILED",
        message: "复制 MCP Key 时解密失败，请检查加密文件与数据库是否完整且匹配", requestId: expect.any(String) });
      expect((await app.inject({ method: "POST", url: base, headers, payload })).statusCode).toBe(500);
      await expect(stat(keyFile)).rejects.toMatchObject({ code: "ENOENT" });
      expect(service.authenticate(token)).toEqual(summary);
      expect(service.listClients()).toEqual([summary]);
      await writeFile(keyFile, file, { mode: 0o600 });
      expect((await copy(headers)).json()).toEqual({ token });
      database.write("UPDATE aigc_mcp_clients SET token_ciphertext = NULL WHERE id = ?", [client.id]);
      const legacy = await copy(headers);
      expect(legacy.statusCode).toBe(409);
      expect(legacy.json().error).toEqual({ code: "MCP_KEY_LEGACY",
        message: "历史 Key 无法再次复制。若已遗失，请签发新 Key 并更新客户端配置。", requestId: expect.any(String) });
      await service.revoke(client.id);
      const revoked = await copy(headers);
      expect(revoked.statusCode).toBe(404);
      expect(revoked.json().error).toEqual({ code: "MCP_CLIENT_NOT_FOUND", message: "MCP 客户端不存在或已撤销", requestId: expect.any(String) });
    } finally { await app.close(); close(); }
  });

  it("编辑授权保留原令牌，并对已认证请求即时应用接口及操作变更", async () => {
    const fixture = await createFixture();
    try {
      fixture.getInterface.mockImplementation(async (id: string) => ["interface-1", "interface-2"].includes(id) ? { ...fixture.item, id } : undefined);
      const issued = await fixture.service.create({ name: "原客户端", interfaceIds: ["interface-1"], operations: ["list", "run"] });
      const hashBefore = fixture.database.readOne<{ token_hash: string }>("SELECT token_hash FROM aigc_mcp_clients WHERE id = ?", [issued.client.id])?.token_hash;
      const staleClient = { ...issued.client };
      const updated = await fixture.service.update(issued.client.id, { name: "新名称", interfaceIds: ["interface-2"], operations: ["list"] });
      expect(updated).toEqual({ ...issued.client, name: "新名称", interfaceIds: ["interface-2"], operations: ["list"] });
      expect(fixture.service.copyKey(updated.id)).toEqual({ token: issued.token });
      expect(fixture.service.authenticate(issued.token)).toEqual(updated);
      expect(fixture.database.readOne<{ token_hash: string }>("SELECT token_hash FROM aigc_mcp_clients WHERE id = ?", [issued.client.id])?.token_hash).toBe(hashBefore);
      expect((await fixture.service.list(staleClient, {})).interfaces.map((item) => item.id)).toEqual(["interface-2"]);
      await expect(fixture.service.list(staleClient, { interfaceId: "interface-1" })).rejects.toMatchObject({ code: "MCP_INTERFACE_UNAVAILABLE" });
      await expect(fixture.service.run(staleClient, { interfaceId: "interface-2", requestKey: "removed-run", parameters: [{ name: "prompt", value: "图片" }] }))
        .rejects.toMatchObject({ code: "MCP_ACCESS_DENIED" });
      await fixture.service.update(issued.client.id, { name: "新名称", interfaceIds: ["interface-2"], operations: ["list", "run"] });
      expect((await fixture.service.run(staleClient, { interfaceId: "interface-2", requestKey: "restored-run", parameters: [{ name: "prompt", value: "图片" }] })).status).toBe("queued");
    } finally { fixture.close(); }
  });

  it("任务提交前的异步配置检查期间撤除 run 权限也会阻止提交", async () => {
    const fixture = await createFixture();
    try {
      const issued = await fixture.service.create({ name: "客户端", interfaceIds: ["interface-1"], operations: ["run", "list"] });
      fixture.getInterface.mockImplementationOnce(async () => fixture.item).mockImplementationOnce(async () => {
        await fixture.service.update(issued.client.id, { name: "客户端", interfaceIds: ["interface-1"], operations: ["list"] });
        return fixture.item;
      });
      await expect(fixture.service.run(issued.client, { interfaceId: "interface-1", requestKey: "permission-race", parameters: [{ name: "prompt", value: "图片" }] }))
        .rejects.toMatchObject({ code: "MCP_ACCESS_DENIED" });
      expect(fixture.createRun).not.toHaveBeenCalled();
    } finally { fixture.close(); }
  });

  it("拒绝未开放接口、重复范围及已撤销客户端的授权编辑", async () => {
    const fixture = await createFixture();
    try {
      const issued = await fixture.service.create({ name: "客户端", interfaceIds: ["interface-1"], operations: ["list"] });
      await expect(fixture.service.update(issued.client.id, { name: "客户端", interfaceIds: ["missing"], operations: ["list"] }))
        .rejects.toMatchObject({ code: "MCP_INTERFACE_UNAVAILABLE" });
      await expect(fixture.service.update(issued.client.id, { name: "客户端", interfaceIds: ["interface-1", "interface-1"], operations: ["list"] })).rejects.toBeInstanceOf(TypeError);
      expect(fixture.service.authenticate(issued.token)?.interfaceIds).toEqual(["interface-1"]);
      await fixture.service.revoke(issued.client.id);
      await expect(fixture.service.update(issued.client.id, { name: "客户端", interfaceIds: ["interface-1"], operations: ["list"] }))
        .rejects.toMatchObject({ code: "MCP_CLIENT_NOT_FOUND" });
      expect(fixture.service.authenticate(issued.token)).toBeUndefined();
    } finally { fixture.close(); }
  });

  it("重复请求不会重复创建任务，其他客户端不能读取任务", async () => {
    const fixture = await createFixture();
    try {
      const first = (await fixture.service.create({ name: "客户端一", interfaceIds: ["interface-1"], operations: ["run", "get"] })).client;
      const second = (await fixture.service.create({ name: "客户端二", interfaceIds: ["interface-1"], operations: ["run", "get"] })).client;
      const input = { interfaceId: "interface-1", requestKey: "cover-1", parameters: [{ name: "prompt", value: "封面" }] };
      const created = await fixture.service.run(first, input);
      expect((await fixture.service.run(first, input)).taskId).toBe(created.taskId);
      expect(fixture.createRun).toHaveBeenCalledTimes(1);
      await expect(fixture.service.run(first, { ...input, parameters: [{ name: "prompt", value: "其他封面" }] }))
        .rejects.toMatchObject({ code: "MCP_IDEMPOTENCY_CONFLICT" });
      await expect(fixture.service.get(second, created.taskId)).rejects.toMatchObject({ code: "MCP_TASK_NOT_FOUND" });
      expect((await fixture.service.get(first, created.taskId)).status).toBe("queued");
    } finally { fixture.close(); }
  });

  it("媒体上传和产物读取均限制在客户端归属内", async () => {
    const fixture = await createFixture();
    try {
      const operations = ["run", "upload", "get", "download"] as const;
      const first = (await fixture.service.create({ name: "客户端一", interfaceIds: ["interface-1"], operations: [...operations] })).client;
      const second = (await fixture.service.create({ name: "客户端二", interfaceIds: ["interface-1"], operations: [...operations] })).client;
      const upload = await fixture.service.upload(first, Readable.from(Buffer.from("image")), "reference.png", "image/png");
      const input = { interfaceId: "interface-1", requestKey: "image-1", parameters: [
        { name: "prompt", value: "编辑图片" }, { name: "image", value: upload.inputId },
      ] };
      await expect(fixture.service.run(second, input)).rejects.toMatchObject({ code: "MCP_INPUT_NOT_FOUND" });
      const submitted = await fixture.service.run(first, input);
      expect(fixture.records[0].inputs.image).toMatchObject({ assetId: upload.inputId });
      fixture.records[0].status = "succeeded";
      fixture.records[0].assets = [{ id: "output-1", name: "result.png", mediaType: "image/png", size: 6,
        outputId: "result", outputName: "result", createdAt: new Date().toISOString() }];
      const result = await fixture.service.get(first, submitted.taskId);
      expect(result.files[0].downloadPath).toContain("/api/v1/aigc/mcp/tasks/");
      expect((await fixture.service.readSmallOutput(first, submitted.taskId, "output-1")).base64).toBe(Buffer.from("output").toString("base64"));
      await expect(fixture.service.output(second, submitted.taskId, "output-1")).rejects.toMatchObject({ code: "MCP_TASK_NOT_FOUND" });
    } finally { fixture.close(); }
  });

  it("删除立即拒绝新请求，等待已通过鉴权的任务写入后再清理上传", async () => {
    const { service, createRun, records, removeInput, close } = await createFixture();
    try {
      const { client, token } = await service.create({ name: "客户端", interfaceIds: ["interface-1"], operations: ["upload", "run"] });
      const file = await service.upload(client, Readable.from("image"), "file.png", "image/png");
      const persist = createRun.getMockImplementation()!;
      let deletion: Promise<void> | undefined;
      createRun.mockImplementationOnce(async (...args) => {
        deletion = service.deleteClient(client.id);
        expect(service.authenticate(token)).toBeUndefined();
        // 让清理有机会读到任务提交前的快照。
        await new Promise<void>(resolve => setImmediate(resolve));
        return persist(...args);
      });
      const submitted = await service.run(client, { interfaceId: "interface-1", requestKey: "running", parameters: [
        { name: "prompt", value: "编辑" }, { name: "image", value: file.inputId },
      ] });
      await deletion;
      expect(service.listClients()).toEqual([]);
      expect(records[0]).toMatchObject({ id: submitted.taskId, inputs: { image: { assetId: file.inputId } } });
      expect(removeInput).not.toHaveBeenCalled();
    } finally { close(); }
  });

  it("图片编辑接受有序 inputId 列表，并逐个校验客户端归属", async () => {
    const fixture = await createFixture();
    try {
      const operations = ["list", "run", "upload"] as const;
      const first = (await fixture.service.create({ name: "客户端一", interfaceIds: ["interface-1"], operations: [...operations] })).client;
      const second = (await fixture.service.create({ name: "客户端二", interfaceIds: ["interface-1"], operations: [...operations] })).client;
      const firstImage = await fixture.service.upload(first, Readable.from("first"), "first.png", "image/png");
      const secondImage = await fixture.service.upload(first, Readable.from("second"), "second.png", "image/png");
      const foreignImage = await fixture.service.upload(second, Readable.from("foreign"), "foreign.png", "image/png");
      const detail = await fixture.service.list(first, { interfaceId: "interface-1" });
      expect(detail.interfaces[0]).toHaveProperty("fields", expect.arrayContaining([
        expect.objectContaining({ name: "image", source: "upload", multiple: true, maxItems: 16 }),
      ]));
      const parameters = [{ name: "prompt", value: "组合" }, { name: "image", value: [firstImage.inputId, secondImage.inputId] }];
      await fixture.service.run(first, { interfaceId: "interface-1", requestKey: "multi", parameters });
      expect((fixture.records[0].inputs.image as { assetId: string }[]).map((asset) => asset.assetId))
        .toEqual([firstImage.inputId, secondImage.inputId]);
      await expect(fixture.service.run(first, { interfaceId: "interface-1", requestKey: "foreign",
        parameters: [{ name: "prompt", value: "组合" }, { name: "image", value: [firstImage.inputId, foreignImage.inputId] }],
      })).rejects.toMatchObject({ code: "MCP_INPUT_NOT_FOUND" });
      await fixture.service.revoke(first.id);
      expect(fixture.removeInput).not.toHaveBeenCalled();
    } finally { fixture.close(); }
  });
});

async function createFixture(existingRoot?: string) {
  const root = existingRoot ?? await mkdtemp(join(tmpdir(), "bugpaw-mcp-test-"));
  if (!existingRoot) roots.push(root);
  const paths = await createDataPaths(root);
  const keyFile = join(paths.appDir, "aigc-mcp-encryption.key");
  const database = openDatabase(paths.databaseFile);
  runMigrations(database);
  const item = { id: "interface-1", name: "图片", description: "图片生成", protocol: "openai", capability: "image-edit",
    channelId: "channel-1", enabled: true, toolPublishEnabled: false, mcpPublishEnabled: true, config: { model: "gpt-image" },
    createdAt: "2026-10-03T00:00:00.000Z", updatedAt: "2026-10-03T00:00:00.000Z" };
  const getInterface = vi.fn(async (id: string) => id === item.id ? item : undefined);
  const records: AigcTaskRecord[] = [];
  const removeInput = vi.fn(async () => undefined);
  const createRun = vi.fn(async (request: { inputs: AigcTaskRecord["inputs"] }, _agentOrigin: unknown, mcpOrigin: AigcTaskRecord["mcpOrigin"]) => {
    const task: AigcTaskRecord = { id: `task-${records.length + 1}`, interfaceId: item.id, interfaceName: item.name,
      channelId: item.channelId, status: "queued", inputs: request.inputs, assets: [], mcpOrigin,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    records.push(task);
    return task;
  });
  const service = new AigcMcpService({ database, keyFile,
    interfaces: { get: getInterface } as never,
    connections: { read: async () => ({ channels: [{ id: "channel-1", enabled: true, type: "openai" }] }) } as never,
    workflows: {} as never,
    assets: { saveInput: vi.fn().mockImplementationOnce(async () => ({ id: "input-1", name: "reference.png", mediaType: "image/png", size: 5 }))
      .mockImplementationOnce(async () => ({ id: "input-2", name: "second.png", mediaType: "image/png", size: 6 }))
      .mockImplementationOnce(async () => ({ id: "input-3", name: "foreign.png", mediaType: "image/png", size: 7 })),
      resolveInputPath: async (id: string) => ["input-1", "input-2", "input-3"].includes(id) ? `/private/${id}` : undefined,
      resolveOutputPath: async (_taskId: string, id: string) => id === "output-1" ? "/private/output-1" : undefined,
      readOutput: async () => Buffer.from("output"), removeInput } as never,
    publicFiles: {} as never,
    tasks: { listRecords: async () => records, createRun, get: async (id: string) => records.find((task) => task.id === id) } as never,
  });
  return { service, database, paths, keyFile, item, getInterface, createRun, records, removeInput, close: () => database.close() };
}
