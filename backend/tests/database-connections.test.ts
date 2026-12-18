import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  getSupabaseServerConfig,
  checkSupabaseAdminHealth,
} from "../integrations/supabase/client.server.ts";

describe("Tier 3: Database Connections, Reliability & Security Tests", () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    process.env = { ...envBackup };
  });

  afterEach(() => {
    process.env = { ...envBackup };
  });

  describe("1. Supabase PostgreSQL Configuration & Key Isolation Tests", () => {
    it("getSupabaseServerConfig() reads server environment variables and rejects VITE_ service keys", () => {
      process.env.SUPABASE_URL = "https://test.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "server_role_secret_key";
      // Intentionally set VITE_ version to simulate misconfiguration
      process.env.VITE_SUPABASE_SERVICE_ROLE_KEY = "client_leaked_key";

      const config = getSupabaseServerConfig();
      assert.equal(config.url, "https://test.supabase.co");
      assert.equal(config.serviceRoleKey, "server_role_secret_key");
      assert.notEqual(
        config.serviceRoleKey,
        "client_leaked_key",
        "Must ignore VITE_ prefixed service role keys",
      );
    });

    it("checkSupabaseAdminHealth() returns NOT_CONFIGURED when credentials are missing", async () => {
      delete process.env.SUPABASE_URL;
      delete process.env.VITE_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.SUPABASE_SECRET_KEY;

      const health = await checkSupabaseAdminHealth();
      assert.equal(health.status, "NOT_CONFIGURED");
      assert.equal(health.connected, false);
    });
  });
});
