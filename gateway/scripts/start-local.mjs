import { randomBytes } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DB_HOST = "127.0.0.1";
const DB_PORT = 55432;
const DB_NAME = "v2note_local_ready";
const SYSTEM_ENV = ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"];

function readLocalEnvironment() {
  const env = process.env;
  if (env.RDS_HOST !== DB_HOST || env.RDS_PORT !== String(DB_PORT) || env.RDS_DATABASE !== DB_NAME) {
    throw new Error(`Set RDS_HOST=${DB_HOST}, RDS_PORT=${DB_PORT}, and RDS_DATABASE=${DB_NAME} explicitly.`);
  }
  if (!env.RDS_USER?.trim() || !env.RDS_PASSWORD) {
    throw new Error("Set RDS_USER and RDS_PASSWORD for the local PostgreSQL database.");
  }
  if (env.RDS_SSL && env.RDS_SSL !== "false") {
    throw new Error("Set RDS_SSL=false or leave it unset for the local database.");
  }

  const port = env.LOCAL_GATEWAY_PORT ?? "3001";
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error("LOCAL_GATEWAY_PORT must be an integer from 1 to 65535.");
  }

  const systemEnv = Object.fromEntries(
    SYSTEM_ENV.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]),
  );
  return {
    ...systemEnv,
    RDS_HOST: DB_HOST,
    RDS_PORT: String(DB_PORT),
    RDS_DATABASE: DB_NAME,
    RDS_USER: env.RDS_USER,
    RDS_PASSWORD: env.RDS_PASSWORD,
    RDS_SSL: "false",
    LOCAL_GATEWAY_PORT: port,
    GATEWAY_PORT: port,
    GATEWAY_LOCAL_ONLY: "1",
    NO_CLUSTER: "1",
    NODE_ENV: "production",
  };
}

async function checkDatabase(env) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    host: DB_HOST,
    port: DB_PORT,
    database: DB_NAME,
    user: env.RDS_USER,
    password: env.RDS_PASSWORD,
    ssl: false,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  const requiredTables = [
    "app_user", "refresh_token", "device", "record", "transcript", "summary",
    "tag", "record_tag", "notebook", "todo",
  ];
  try {
    await client.connect();
    const { rows: [result] } = await client.query(`
      SELECT current_database() AS database, ARRAY(
        SELECT required.table_name
        FROM unnest($1::text[]) AS required(table_name)
        WHERE NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_class AS relation
          JOIN pg_catalog.pg_namespace AS schema ON relation.relnamespace = schema.oid
          WHERE schema.nspname = 'public'
            AND relation.relname = required.table_name
            AND relation.relkind IN ('r', 'p')
        )
      ) AS missing_tables
    `, [requiredTables]);
    if (result.database !== DB_NAME) {
      throw new Error(`PostgreSQL selected an unexpected database: ${result.database}`);
    }
    if (result.missing_tables.length > 0) {
      throw new Error(`Local database is missing required public tables: ${result.missing_tables.join(", ")}`);
    }
  } finally {
    await client.end();
  }
}

function hasPrivateMode(stat) {
  // Windows uses the access control list inherited from the user's profile directory.
  return process.platform === "win32" || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
}

async function readSigningSecret(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || !hasPrivateMode(stat) || stat.size !== 64) {
    throw new Error("The local gateway signing file must be a private, regular 64-byte file.");
  }
  const secret = await readFile(path, "utf8");
  if (!/^[a-f0-9]{64}$/.test(secret)) {
    throw new Error("The local gateway signing file is invalid.");
  }
  return secret;
}

async function loadSigningSecret(directory) {
  const path = join(directory, "gateway-jwt-secret");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || !hasPrivateMode(stat)) {
    throw new Error("The .v2note-local directory must be a private directory in the user profile.");
  }

  try {
    return await readSigningSecret(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const stagingDirectory = await mkdtemp(join(directory, "gateway-key-"));
  const stagedFile = join(stagingDirectory, "secret");
  try {
    await writeFile(stagedFile, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
    try {
      // Publish a complete key atomically, without replacing an already active key.
      await link(stagedFile, path);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    await unlink(stagedFile).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await rmdir(stagingDirectory);
  }
  return readSigningSecret(path);
}

async function runGateway(env) {
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(env, name)) delete process.env[name];
  }
  Object.assign(process.env, env);

  // PostgreSQL is the only outbound connection used in this process.
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (port, host, ...rest) {
    if (port !== DB_PORT || host !== DB_HOST) {
      throw new Error("Outbound connections are disabled in the local gateway.");
    }
    return connect.call(this, port, host, ...rest);
  };
  globalThis.fetch = async () => {
    throw new Error("Outbound HTTP is disabled in the local gateway.");
  };

  await checkDatabase(env);
  const localDirectory = join(homedir(), ".v2note-local");
  process.env.JWT_SECRET = await loadSigningSecret(localDirectory);
  process.env.CACHE_DIR = join(localDirectory, "cache");
  const { register } = await import("tsx/esm/api");
  register({ tsconfig: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) });
  await import("../src/index.ts");
}

try {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if ((major !== 22 || minor < 13) && major < 24) {
    throw new Error("Use Node.js 22.13 or later in the 22.x series, or Node.js 24 or newer.");
  }
  await runGateway(readLocalEnvironment());
} catch (error) {
  console.error(`[local-gateway] ${error.message}`);
  process.exitCode = 1;
}
