import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspectSource } from "./check-contracts.mjs";

const sourceRoots = ["app", "features", "shared", "components", "gateway/src", "lib"];
const generated = /(?:^|\/)(?:node_modules|dist|\.next|graphify-out|e2e)(?:\/|$)/;
const normalize = (path: string) => path.replaceAll("\\", "/");

function git(...args: string[]) {
  return execFileSync("git", ["-c", "core.safecrlf=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
}

function changedFiles() {
  let base: string;
  try {
    base = git("merge-base", "origin/main", "HEAD").trim();
  } catch {
    base = "";
  }
  const diff = ["diff", "--name-only", "--diff-filter=ACMRT", "-z"];
  if (base) {
    diff.push(base);
  } else {
    console.log("[pitfall-lint] No origin/main merge base. Checking staged, unstaged, and untracked files.");
    diff.push("--cached");
  }
  const pathspec = ["--", ".", ":(exclude)e2e/**"];
  const changes = git(...diff, ...pathspec);
  const unstaged = base ? "" : git("diff", "--name-only", "--diff-filter=ACMRT", "-z", ...pathspec);
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z", ...pathspec);
  return (changes + unstaged + untracked).split("\0");
}

function fullSourceFiles() {
  return sourceRoots.flatMap((root) => globSync(`${root}/**/*.{ts,tsx}`, {
    exclude: ["**/node_modules", "**/dist", "**/.next", "**/graphify-out", "**/e2e"],
  }));
}

function pitfallRule(path: string, diagnostic: ReturnType<typeof inspectSource>[number]) {
  switch (diagnostic.id) {
    case "TZ-001":
      // Preserve the old distinction between ISO chains and preexisting timestamp strings.
      return /\.toISOString\(\)\.split\(/.test(diagnostic.fingerprint) ? "TZ-001" : "TZ-004";
    case "TZ-003":
      return path.startsWith("gateway/src/") ? "TZ-003" : "TZ-005";
    case "TZ-002":
    case "DB-001":
      return diagnostic.id;
  }
}

function main(args: string[]) {
  if (args.length && (args.length !== 1 || args[0] !== "--changed")) {
    console.error("Usage: pnpm exec tsx scripts/pitfall-lint.ts [--changed]");
    return 2;
  }
  const paths = args.includes("--changed") ? changedFiles() : fullSourceFiles();
  const files = [...new Set(paths.map(normalize))].filter((path) =>
    /\.tsx?$/.test(path) && !generated.test(path) && existsSync(resolve(path)),
  ).sort();
  console.log(`[pitfall-lint] Scanning ${files.length} files...`);

  let violations = 0;
  for (const file of files) {
    for (const diagnostic of inspectSource(file, readFileSync(file, "utf8"))) {
      const id = pitfallRule(file, diagnostic);
      if (!id) continue;
      const { line, column, message } = diagnostic;
      if (process.env.GITHUB_ACTIONS) {
        console.error(`::error file=${file},line=${line},col=${column}::${id}: ${message}`);
      } else {
        console.error(`${file}:${line}:${column} [${id}] ${message}`);
      }
      violations++;
    }
  }
  if (violations) console.error(`[pitfall-lint] Found ${violations} violation(s).`);
  else console.log("[pitfall-lint] No violations found.");
  return violations ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error("[pitfall-lint] Fatal error:", error);
  process.exitCode = 2;
}
