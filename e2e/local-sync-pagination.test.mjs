import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

test("本机同步可以分批读完同一微秒的 51 条记录", {
  skip: process.env.RUN_LOCAL_SYNC !== "1", timeout: 20000,
}, async () => {
  const env = process.env;
  assert.equal(env.RDS_HOST, "127.0.0.1");
  assert.equal(env.RDS_PORT, "55432");
  assert.equal(env.RDS_DATABASE, "v2note_local_ready");
  const { Client } = createRequire(new URL("../gateway/package.json", import.meta.url))("pg");
  const db = new Client({
    host: env.RDS_HOST, port: 55432, database: env.RDS_DATABASE,
    user: env.RDS_USER, password: env.RDS_PASSWORD, ssl: false,
    connectionTimeoutMillis: 4000,
  });
  await db.connect();
  const url = "http://127.0.0.1:3347/api/v1";
  const ids = [];
  let owner;
  try {
    const response = await fetch(url + "/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "139" + randomInt(10000000, 100000000), password: randomBytes(20).toString("hex") }),
    });
    assert.equal(response.status, 201);
    const { user, accessToken } = await response.json();
    owner = user.id;
    const { rows } = await db.query(
      "INSERT INTO record(user_id, status, source, created_at) SELECT $1, 'completed', 'manual', " +
      "date_trunc('second', now()) + interval '123456 microseconds' FROM generate_series(1,51) RETURNING id",
      [owner],
    );
    ids.push(...rows.map(row => row.id));
    const pull = async (cursor = "", code = 200) => {
      const res = await fetch(url + "/sync/pull?cursor=" + encodeURIComponent(cursor), {
        headers: { Authorization: "Bearer " + accessToken },
      });
      assert.equal(res.status, code);
      return res.json();
    };
    const first = await pull("2000-01-01T00:00:00.000Z");
    assert.equal(first.records.length, 50);
    const next = await pull(first.cursor);
    assert.equal(next.records.length, 1);
    assert.deepEqual([...first.records, ...next.records].map(row => row.id), ids.toSorted());
    const last = await pull(next.cursor);
    assert.equal(last.records.length, 0);
    assert.equal(last.cursor, next.cursor);
    await pull("invalid-cursor", 400);
  } finally {
    try {
      if (ids.length) await db.query("DELETE FROM record WHERE user_id=$1 AND id=ANY($2::uuid[])", [owner, ids]);
    } finally {
      await db.end();
    }
  }
});
