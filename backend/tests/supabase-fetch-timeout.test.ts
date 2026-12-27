import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createSupabaseFetch,
  resolveSupabaseFetchTimeoutMs,
  DEFAULT_SUPABASE_FETCH_TIMEOUT_MS,
  MIN_SUPABASE_FETCH_TIMEOUT_MS,
  MAX_SUPABASE_FETCH_TIMEOUT_MS,
} from "../integrations/supabase/supabase-fetch.ts";

describe("resolveSupabaseFetchTimeoutMs", () => {
  it("defaults when unset, invalid, or non-positive", () => {
    const saved = process.env["SUPABASE_FETCH_TIMEOUT_MS"];
    delete process.env["SUPABASE_FETCH_TIMEOUT_MS"];
    try {
      assert.equal(resolveSupabaseFetchTimeoutMs(), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    } finally {
      if (saved !== undefined) process.env["SUPABASE_FETCH_TIMEOUT_MS"] = saved;
    }
    assert.equal(resolveSupabaseFetchTimeoutMs("not-a-number"), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    assert.equal(resolveSupabaseFetchTimeoutMs(""), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    assert.equal(resolveSupabaseFetchTimeoutMs(0), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    assert.equal(resolveSupabaseFetchTimeoutMs(-5), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    assert.equal(resolveSupabaseFetchTimeoutMs(Number.NaN), DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
  });

  it("accepts a configured value and clamps it to the sane range", () => {
    assert.equal(resolveSupabaseFetchTimeoutMs("2500"), 2500);
    assert.equal(resolveSupabaseFetchTimeoutMs(1234.6), 1235);
    assert.equal(resolveSupabaseFetchTimeoutMs("1"), MIN_SUPABASE_FETCH_TIMEOUT_MS);
    assert.equal(resolveSupabaseFetchTimeoutMs("999999"), MAX_SUPABASE_FETCH_TIMEOUT_MS);
  });

  it("reads SUPABASE_FETCH_TIMEOUT_MS from the environment", () => {
    const saved = process.env["SUPABASE_FETCH_TIMEOUT_MS"];
    process.env["SUPABASE_FETCH_TIMEOUT_MS"] = "3000";
    try {
      assert.equal(resolveSupabaseFetchTimeoutMs(), 3000);
    } finally {
      if (saved === undefined) delete process.env["SUPABASE_FETCH_TIMEOUT_MS"];
      else process.env["SUPABASE_FETCH_TIMEOUT_MS"] = saved;
    }
  });
});

/** A fetch that never settles on its own; only an abort signal ends it. */
function hangingFetch(): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return; // hangs forever: the bug this guards against
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

describe("createSupabaseFetch timeout", () => {
  it("aborts a hanging request at the configured bound instead of hanging", async () => {
    const fetchWithTimeout = createSupabaseFetch("test-key", {
      baseFetch: hangingFetch(),
      timeoutMs: 150,
    });
    const started = Date.now();
    await assert.rejects(
      fetchWithTimeout("https://example.invalid/rest/v1/cadets"),
      (err: unknown) => err instanceof Error && err.name === "TimeoutError",
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 100, `aborted too early (${elapsed}ms)`);
    assert.ok(elapsed < 5_000, `aborted too late (${elapsed}ms)`);
  });

  it("still honours a caller-supplied abort signal before the timeout", async () => {
    const fetchWithTimeout = createSupabaseFetch("test-key", {
      baseFetch: hangingFetch(),
      timeoutMs: 30_000,
    });
    const controller = new AbortController();
    const pending = fetchWithTimeout("https://example.invalid/rest/v1/cadets", {
      signal: controller.signal,
    });
    controller.abort(new Error("caller cancelled"));
    await assert.rejects(pending, /caller cancelled/);
  });

  it("preserves method/body/headers and sets apikey, stripping new-key bearer", async () => {
    let seen: { input: unknown; init?: RequestInit } | undefined;
    const baseFetch: typeof fetch = async (input, init) => {
      seen = { input, init };
      return new Response("{}", { status: 200 });
    };
    const fetchWithTimeout = createSupabaseFetch("sb_secret_test", {
      baseFetch,
      timeoutMs: 5_000,
    });
    const res = await fetchWithTimeout("https://example.invalid/rest/v1/cadets", {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
      headers: {
        Authorization: "Bearer sb_secret_test",
        "x-custom": "kept",
      },
    });
    assert.equal(res.status, 200);
    assert.equal(seen?.init?.method, "POST");
    assert.equal(seen?.init?.body, JSON.stringify({ a: 1 }));
    const headers = new Headers(seen?.init?.headers);
    assert.equal(headers.get("apikey"), "sb_secret_test");
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("x-custom"), "kept");
    assert.ok(seen?.init?.signal instanceof AbortSignal, "timeout signal must be attached");
  });

  it("keeps a real user bearer token for new-format keys", async () => {
    let seenHeaders: Headers | undefined;
    const baseFetch: typeof fetch = async (_input, init) => {
      seenHeaders = new Headers(init?.headers);
      return new Response("{}", { status: 200 });
    };
    const fetchWithTimeout = createSupabaseFetch("sb_publishable_test", {
      baseFetch,
      timeoutMs: 5_000,
    });
    await fetchWithTimeout("https://example.invalid/rest/v1/cadets", {
      headers: { Authorization: "Bearer user-jwt" },
    });
    assert.equal(seenHeaders?.get("authorization"), "Bearer user-jwt");
    assert.equal(seenHeaders?.get("apikey"), "sb_publishable_test");
  });
});
