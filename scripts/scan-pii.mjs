#!/usr/bin/env node
// Dependency-free PII / secret scanner.
// Prints only "file:line: rule" — never the matched value.
// Usage: node scripts/scan-pii.mjs [--exclude <path>]... [path...]
// With no paths, scans git-tracked + untracked (non-ignored) files.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const args = process.argv.slice(2);
const excludes = new Set(["scripts/scan-pii.mjs", "package-lock.json"]);
const roots = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--exclude") excludes.add(args[++i]);
  else roots.push(args[i]);
}

let files = roots;
if (!files.length) {
  try {
    files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
      encoding: "utf8",
    }).split("\n").filter(Boolean);
  } catch {
    console.error("scan-pii: git ls-files failed; pass explicit paths");
    process.exit(2);
  }
}

const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|eot|mp4|mov|bin|lock)$/i;
const PLACEHOLDER =
  /(your[-_]|example|placeholder|changeme|replace-with|ci[-_]only|mock|dummy|fake|synthetic|test[-_]|<[^>]+>|\$\{|process\.env|import\.meta\.env|redacted|xxxx|\.\.\.|^$)/i;

const RULES = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:ghp_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/],
  ["supabase-secret-key", /\bsb_secret_[A-Za-z0-9_-]{10,}\b/],
  ["generic-api-key", /\bsk-(?:live|prod)-[A-Za-z0-9_-]{16,}\b/],
];

function isSyntheticAadhaar(digits) {
  // Allow clearly synthetic fixtures: any 0000 group, all-same-digit, sequential.
  return digits.includes("0000") || /^(\d)\1{11}$/.test(digits) || digits === "123456789012";
}

let findings = 0;
for (const file of files) {
  if (excludes.has(file) || BINARY.test(file)) continue;
  let text;
  try {
    if (statSync(file).size > 2_000_000) continue;
    text = readFileSync(file, "utf8");
  } catch { continue; }
  if (text.includes("\0")) continue;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hit = (rule) => { findings++; console.log(`${file}:${i + 1}: ${rule}`); };
    for (const [rule, re] of RULES) if (re.test(line)) hit(rule);
    // Aadhaar-like: 12 digits, optionally grouped 4-4-4 with space/hyphen.
    for (const m of line.matchAll(/\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b/g)) {
      if (!isSyntheticAadhaar(m[0].replace(/[ -]/g, ""))) hit("aadhaar-like-12-digit");
    }
    // Secret assignment with a quoted literal value (not placeholder/env ref,
    // not a route/label string: require digit+mixed-case or long symbol mix).
    const assign = line.match(
      /\b[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|SERVICE_ROLE_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*[:=]\s*(["'`])([^"'`\s]{12,})\1/,
    );
    if (assign && !PLACEHOLDER.test(assign[2])) {
      const v = assign[2];
      const strong = (/\d/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v)) ||
        (v.length >= 24 && /[^A-Za-z0-9]/.test(v));
      if (strong) hit("secret-assignment");
    }
    // Env-style unquoted assignment in config files: KEY=value
    if (/\.(env|ya?ml|toml|ini|cfg)$/.test(file) || file.endsWith(".env.example")) {
      const envAssign = line.match(
        /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY)[A-Z0-9_]*\s*=\s*(\S{12,})/,
      );
      if (envAssign && !PLACEHOLDER.test(envAssign[1])) hit("secret-assignment");
    }
  }
}
if (findings) {
  console.error(`scan-pii: ${findings} finding(s); values intentionally not printed`);
  process.exit(1);
}
console.log("scan-pii: clean");
