/**
 * Minimal in-memory Supabase PostgREST HTTP server for E2E journey tests.
 *
 * Lets the real Nitro/Vite HTTP server run complete request-to-database
 * flows (cookies, CSRF, Zod, scrypt, caching, audit logs, CSV export)
 * without external credentials or database dependencies.
 */

import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";

export type Row = Record<string, unknown>;

export interface FakePostgrestHandle {
  url: string;
  tables: Map<string, Row[]>;
  seed: (table: string, rows: Row[]) => void;
  getRows: (table: string) => Row[];
  failTable: (table: string, status?: number, message?: string) => void;
  clearFailures: () => void;
  reset: () => void;
  close: () => Promise<void>;
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let depth = 0;
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      buf += ch;
    } else if (!inQuotes && ch === "(") {
      depth++;
      buf += ch;
    } else if (!inQuotes && ch === ")") {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (!inQuotes && depth === 0 && ch === ",") {
      if (buf.trim()) parts.push(buf.trim());
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function unquote(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function likeToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      out += pattern[++i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    } else if (ch === "%") {
      out += ".*";
    } else if (ch === "_") {
      out += ".";
    } else {
      out += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`, caseInsensitive ? "i" : "");
}

function matchCondition(row: Row, col: string, expr: string): boolean {
  const raw = row[col];
  if (expr.startsWith("not.")) {
    return !matchCondition(row, col, expr.slice(4));
  }
  if (expr === "is.null") return raw === null || raw === undefined;
  if (expr === "is.true") return raw === true;
  if (expr === "is.false") return raw === false;

  if (expr.startsWith("eq.")) {
    const target = unquote(expr.slice(3));
    return String(raw ?? "") === target;
  }
  if (expr.startsWith("neq.")) {
    const target = unquote(expr.slice(4));
    return String(raw ?? "") !== target;
  }
  if (expr.startsWith("ilike.")) {
    const pattern = unquote(expr.slice(6)).replace(/\*/g, "%");
    if (raw === null || raw === undefined) return false;
    return likeToRegex(pattern, true).test(String(raw));
  }
  if (expr.startsWith("like.")) {
    const pattern = unquote(expr.slice(5)).replace(/\*/g, "%");
    if (raw === null || raw === undefined) return false;
    return likeToRegex(pattern, false).test(String(raw));
  }
  if (expr.startsWith("in.(") && expr.endsWith(")")) {
    const values = splitTopLevelCommas(expr.slice(4, -1)).map(unquote);
    return values.includes(String(raw ?? ""));
  }
  if (expr.startsWith("gte.")) return String(raw ?? "") >= unquote(expr.slice(4));
  if (expr.startsWith("lte.")) return String(raw ?? "") <= unquote(expr.slice(4));
  if (expr.startsWith("gt.")) return String(raw ?? "") > unquote(expr.slice(3));
  if (expr.startsWith("lt.")) return String(raw ?? "") < unquote(expr.slice(3));
  return true;
}

function matchOrClause(row: Row, clause: string): boolean {
  const inner = clause.startsWith("(") && clause.endsWith(")") ? clause.slice(1, -1) : clause;
  const branches = splitTopLevelCommas(inner);
  return branches.some((branch) => {
    const dot = branch.indexOf(".");
    if (dot < 0) return false;
    const col = branch.slice(0, dot);
    const expr = branch.slice(dot + 1);
    return matchCondition(row, col, expr);
  });
}

function filterRows(rows: Row[], searchParams: URLSearchParams): Row[] {
  let result = [...rows];
  for (const [key, value] of searchParams.entries()) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(key)) {
      continue;
    }
    if (key === "or") {
      result = result.filter((r) => matchOrClause(r, value));
      continue;
    }
    result = result.filter((r) => matchCondition(r, key, value));
  }
  return result;
}

function sortRows(rows: Row[], orderParam: string | null): Row[] {
  if (!orderParam) return rows;
  const specs = splitTopLevelCommas(orderParam).map((part) => {
    const [col, dir] = part.split(".");
    return { col, desc: dir === "desc" };
  });
  return [...rows].sort((a, b) => {
    for (const s of specs) {
      const av = String(a[s.col] ?? "");
      const bv = String(b[s.col] ?? "");
      if (av === bv) continue;
      return (av < bv ? -1 : 1) * (s.desc ? -1 : 1);
    }
    return 0;
  });
}

function projectRow(row: Row, selectParam: string | null): Row {
  if (!selectParam || selectParam === "*") return { ...row };
  const cols = selectParam.split(",").map((c) => c.trim()).filter(Boolean);
  if (cols.includes("*")) return { ...row };
  const out: Row = {};
  for (const col of cols) {
    if (col in row) out[col] = row[col];
  }
  return out;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk.toString()));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

export async function startFakePostgrest(): Promise<FakePostgrestHandle> {
  const tables = new Map<string, Row[]>();
  const failures = new Map<string, { status: number; message: string }>();

  const ensureTable = (name: string): Row[] => {
    let arr = tables.get(name);
    if (!arr) {
      arr = [];
      tables.set(name, arr);
    }
    return arr;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      if (!parsed.pathname.startsWith("/rest/v1/")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not found" }));
        return;
      }

      const table = decodeURIComponent(parsed.pathname.slice("/rest/v1/".length));
      const failure = failures.get(table);
      if (failure) {
        res.writeHead(failure.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: "PGRST_FAIL", message: failure.message }));
        return;
      }

      const method = (req.method || "GET").toUpperCase();
      const accept = req.headers.accept || "";
      const prefer = req.headers.prefer || "";
      const wantsObject = accept.includes("application/vnd.pgrst.object+json");
      const wantsReturn = prefer.includes("return=representation");
      const wantsMerge = prefer.includes("resolution=merge-duplicates");
      const wantsCount = prefer.includes("count=exact");
      const selectParam = parsed.searchParams.get("select");

      if (method === "GET" || method === "HEAD") {
        let rows = filterRows(ensureTable(table), parsed.searchParams);
        const total = rows.length;
        rows = sortRows(rows, parsed.searchParams.get("order"));

        const rangeHeader = req.headers.range;
        const limitParam = parsed.searchParams.get("limit");
        const offsetParam = parsed.searchParams.get("offset");
        let start = offsetParam ? Math.max(0, Number(offsetParam) || 0) : 0;
        let end = rows.length;

        if (rangeHeader && /^items=\d+-\d+$/.test(rangeHeader)) {
          const [s, e] = rangeHeader.slice(6).split("-").map(Number);
          start = s;
          end = e + 1;
        } else if (limitParam !== null) {
          const lim = Number(limitParam);
          if (!Number.isFinite(lim)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ code: "PGRST100", message: "Invalid limit" }));
            return;
          }
          end = start + Math.max(0, lim);
        }

        const sliced = rows.slice(start, end).map((r) => projectRow(r, selectParam));
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (wantsCount) {
          headers["Content-Range"] =
            sliced.length > 0 ? `${start}-${start + sliced.length - 1}/${total}` : `*/${total}`;
        }

        if (wantsObject) {
          if (sliced.length !== 1) {
            res.writeHead(406, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                code: "PGRST116",
                message: "JSON object requested, multiple (or no) rows returned",
              }),
            );
            return;
          }
          res.writeHead(200, headers);
          res.end(method === "HEAD" ? undefined : JSON.stringify(sliced[0]));
          return;
        }

        res.writeHead(200, headers);
        res.end(method === "HEAD" ? undefined : JSON.stringify(sliced));
        return;
      }

      const rawBody = await readBody(req);
      const payload = rawBody ? JSON.parse(rawBody) : null;

      if (method === "POST") {
        const items: Row[] = Array.isArray(payload) ? payload : payload ? [payload] : [];
        const onConflict = parsed.searchParams.get("on_conflict")?.split(",").map((c) => c.trim());
        const target = ensureTable(table);
        const now = new Date().toISOString();
        const saved: Row[] = [];

        for (const item of items) {
          let existingIdx = -1;
          if (wantsMerge && onConflict && onConflict.length > 0) {
            existingIdx = target.findIndex((r) =>
              onConflict.every((col) => String(r[col] ?? "") === String(item[col] ?? "")),
            );
          }

          if (existingIdx >= 0) {
            target[existingIdx] = {
              ...target[existingIdx],
              ...item,
              updated_at: (item.updated_at as string) || now,
            };
            saved.push(target[existingIdx]);
          } else {
            const row: Row = {
              id: (item.id as string) || crypto.randomUUID(),
              created_at: (item.created_at as string) || now,
              updated_at: (item.updated_at as string) || now,
              ...item,
            };
            target.push(row);
            saved.push(row);
          }
        }

        if (wantsObject) {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(projectRow(saved[0] ?? {}, selectParam)));
          return;
        }
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          wantsReturn
            ? JSON.stringify(saved.map((r) => projectRow(r, selectParam)))
            : JSON.stringify([]),
        );
        return;
      }

      if (method === "PATCH") {
        const target = ensureTable(table);
        const matched = filterRows(target, parsed.searchParams);
        const updated: Row[] = [];
        const patch = (payload && typeof payload === "object" ? payload : {}) as Row;
        for (const row of matched) {
          Object.assign(row, patch);
          updated.push(row);
        }

        if (wantsObject) {
          if (updated.length !== 1) {
            res.writeHead(406, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ code: "PGRST116", message: "No single row updated" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(projectRow(updated[0], selectParam)));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          wantsReturn || selectParam
            ? JSON.stringify(updated.map((r) => projectRow(r, selectParam)))
            : JSON.stringify([]),
        );
        return;
      }

      if (method === "DELETE") {
        const target = ensureTable(table);
        const matchedSet = new Set(filterRows(target, parsed.searchParams));
        const kept = target.filter((r) => !matchedSet.has(r));
        tables.set(table, kept);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify(
            wantsReturn || selectParam
              ? Array.from(matchedSet).map((r) => projectRow(r, selectParam))
              : [],
          ),
        );
        return;
      }

      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: `Method ${method} not supported` }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    tables,
    seed(table, rows) {
      tables.set(
        table,
        rows.map((r) => ({ ...r })),
      );
    },
    getRows(table) {
      return [...(tables.get(table) ?? [])];
    },
    failTable(table, status = 500, message = "Simulated database outage") {
      failures.set(table, { status, message });
    },
    clearFailures() {
      failures.clear();
    },
    reset() {
      tables.clear();
      failures.clear();
    },
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
