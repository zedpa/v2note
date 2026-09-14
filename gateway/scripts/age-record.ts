/**
 * E2E/运维辅助：把指定 record 的 updated_at 老化到 N 分钟前（模拟僵尸记录）。
 *
 * 用法：npx tsx scripts/age-record.ts <recordId> <minutesAgo>
 * 仅在非生产诊断/E2E 场景使用。
 */
import { config } from "dotenv";
config({ path: ".env" });
import pg from "pg";

async function main() {
  const [recordId, minutesArg] = process.argv.slice(2);
  const minutes = Number(minutesArg);
  if (!recordId || !Number.isFinite(minutes) || minutes <= 0) {
    console.error("usage: npx tsx scripts/age-record.ts <recordId> <minutesAgo>");
    process.exit(1);
  }
  const c = new pg.Client({
    host: process.env.RDS_HOST,
    port: Number(process.env.RDS_PORT ?? 5432),
    database: process.env.RDS_DATABASE,
    user: process.env.RDS_USER,
    password: process.env.RDS_PASSWORD,
    ssl: process.env.RDS_SSL === "false" ? false : { rejectUnauthorized: false },
  });
  await c.connect();
  const r = await c.query(
    `UPDATE record
        SET updated_at = now() - ($2 || ' minutes')::interval
      WHERE id = $1
      RETURNING id, status, updated_at`,
    [recordId, String(minutes)],
  );
  console.log(JSON.stringify(r.rows));
  await c.end();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
