import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("Tier 4: Realtime Socket Removal", () => {
  it("socket server and client modules are deleted", () => {
    for (const rel of [
      "backend/services/socket/socket.server.ts",
      "frontend/hooks/useSocket.ts",
      "frontend/lib/socket.ts",
      "frontend/hooks/useRealtimeData.ts",
      "frontend/hooks/useCalendarRealtime.ts",
      "frontend/hooks/useNotificationsRealtime.ts",
    ]) {
      assert.equal(existsSync(path.join(repoRoot, rel)), false, `${rel} must not exist`);
    }
  });

  it("socket.io dependencies are not declared", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    assert.equal(deps["socket.io"], undefined);
    assert.equal(deps["socket.io-client"], undefined);
  });
});
