import { test, expect } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";

test.skip(process.env.RUN_LOCAL_SYNC !== "1", "仅用于本机隔离数据库");
test.use({ trace: "off", video: "off", screenshot: "off" });

test("本机 MCP 创建和 HTTP 原话回查，重复投递只写一条", async () => {
  const call = (path: string, data?: object, token?: string) => fetch("http://127.0.0.1:3001" + path, {
    method: data ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: data && JSON.stringify(data),
  });
  const envelope = (method: string, params: object = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
  expect((await call("/mcp", envelope("tools/list"))).status).toBe(401);
  const registration = await call("/api/v1/auth/register", {
    phone: "138" + String(Date.now()).slice(-8), password: randomBytes(16).toString("hex"),
  });
  expect(registration.ok).toBe(true);
  const { accessToken } = await registration.json();
  const rpc = async (method: string, params?: object, token = accessToken) => {
    const res = await call("/mcp", envelope(method, params), token);
    expect(res.status).toBe(200);
    const reply = await res.json();
    expect(reply.error).toBeUndefined();
    return reply.result;
  };
  expect((await rpc("initialize")).capabilities.tools).toBeDefined();
  const { tools } = await rpc("tools/list");
  const create = tools.find((tool: { name: string }) => tool.name === "create_record");
  expect(create).toBeDefined();
  expect(create.inputSchema.required).toContain("content");
  expect(create.inputSchema.properties.content.type).toBe("string");
  const query = "收集验收" + randomUUID().slice(0, 8);
  const content = "本机测试，周五改到周六 " + query;
  const write = () => rpc("tools/call", { name: "create_record", arguments: { content } });
  const replies = await Promise.all([write(), write()]);
  replies.push(await write());
  for (const result of replies) {
    expect(result.isError, result.isError ? result.content?.[0]?.text : undefined).toBe(false);
    expect(result.structuredContent.record_id).toBeTruthy();
    expect(result.content[0].text).toContain("日记");
  }
  const notes = await call("/api/v1/records", undefined, accessToken);
  expect(notes.ok).toBe(true);
  const records = await notes.json();
  expect(records).toHaveLength(1);
  expect(records[0].transcript.text).toBe(content);
  for (const result of replies) expect(result.structuredContent.record_id).toBe(records[0].id);
  const detail = await call("/api/v1/records/" + records[0].id, undefined, accessToken);
  expect((await detail.json()).transcript.text).toBe(content);
  const search = { name: "search", arguments: { scope: "records", query } };
  const matches = (await rpc("tools/call", search)).structuredContent.results;
  expect(matches).toEqual([{ id: records[0].id, title: expect.any(String), snippet: expect.stringContaining(query) }]);
  const other = await call("/api/v1/auth/register", {
    phone: "137" + String(Date.now()).slice(-8), password: randomBytes(16).toString("hex"),
  });
  const b = await other.json();
  const isolated = await rpc("tools/call", search, b.accessToken);
  expect(isolated.structuredContent.results).toEqual([]);
  const own = await rpc("tools/call", { name: "create_record", arguments: { content } }, b.accessToken);
  expect(own.structuredContent.record_id).not.toBe(records[0].id);
});
