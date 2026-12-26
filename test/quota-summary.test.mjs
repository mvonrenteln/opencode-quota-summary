import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import plugin, {
  exportFilePath,
  formatQuotaSummary,
  nextUtcMonthStartIso,
  settingsFilePath,
  syncMonthlyResetLiterals,
} from "../quota-summary.js";

test("paths use XDG defaults and environment overrides", () => {
  assert.equal(
    exportFilePath({}, "/home/tester"),
    "/home/tester/.cache/opencode/quota-export.json",
  );
  assert.equal(
    exportFilePath({ XDG_CACHE_HOME: "/cache" }, "/home/tester"),
    "/cache/opencode/quota-export.json",
  );
  assert.equal(
    exportFilePath(
      { XDG_CACHE_HOME: "/cache", OPENCODE_QUOTA_EXPORT_PATH: "/custom/export.json" },
      "/home/tester",
    ),
    "/custom/export.json",
  );
  assert.equal(
    settingsFilePath({}, "/home/tester"),
    "/home/tester/.config/opencode/opencode-quota/settings.jsonc",
  );
  assert.equal(
    settingsFilePath({ XDG_CONFIG_HOME: "/config" }, "/home/tester"),
    "/config/opencode/opencode-quota/settings.jsonc",
  );
  assert.equal(
    settingsFilePath(
      { XDG_CONFIG_HOME: "/config", OPENCODE_QUOTA_SETTINGS_PATH: "/custom/settings.jsonc" },
      "/home/tester",
    ),
    "/custom/settings.jsonc",
  );
});

test("formatQuotaSummary renders compact percent and value rows", () => {
  const data = {
    exportedAt: 1000,
    cacheAgeSeconds: 5,
    providers: {
      "alpha-provider": {
        status: "ok",
        entries: [
          {
            id: "alpha-provider.five_hour",
            resultType: "quota",
            renderType: "percent",
            window: "5h",
            account: "acct",
            percentRemaining: 78,
            resetAt: 1000 + 142 * 60,
          },
          {
            id: "alpha-provider.monthly",
            resultType: "budget",
            renderType: "percent",
            window: "Monthly",
            account: "acct",
            percentRemaining: 9.177241252,
          },
          {
            id: "alpha-provider.reset_credits",
            resultType: "balance",
            renderType: "value",
            account: "acct",
            value: "0",
          },
          {
            id: "alpha-provider.usage",
            resultType: "usage",
            renderType: "percent",
            percentRemaining: 10,
          },
        ],
      },
      "beta-provider": {
        status: "ok",
        entries: [
          {
            id: "beta-provider.spending",
            resultType: "usage",
            renderType: "value",
            account: "work",
            value: "$45.41",
          },
        ],
      },
      "broken-provider": { status: "error", error: "Sign in again" },
    },
  };

  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1012 }),
    [
      "age=17s",
      "alpha-provider acct 5h 78% reset=142m",
      "alpha-provider acct Monthly 9.2% reset=44624m",
      "alpha-provider acct reset_credits 0",
      "beta-provider work spending $45.41",
    ].join("\n"),
  );
  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1012, provider: "beta-provider" }),
    ["age=17s", "beta-provider work spending $45.41"].join("\n"),
  );
  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1012, provider: "broken-provider" }),
    ["age=17s", "broken-provider status=error error=Sign in again"].join("\n"),
  );
  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1012, provider: "unknown" }),
    [
      "age=17s",
      "provider=unknown not-found available=alpha-provider,beta-provider,broken-provider",
    ].join("\n"),
  );
  assert.match(formatQuotaSummary(null), /invalid quota export/);
});

test("formatQuotaSummary unwraps custom provider rows", () => {
  const data = {
    exportedAt: 1000,
    cacheAgeSeconds: 0,
    providers: {
      "quota-providers": {
        status: "ok",
        entries: [
          {
            id: "quota-providers.custom.any-provider.Monthly",
            resultType: "budget",
            renderType: "percent",
            window: "Monthly",
            account: "Any Account",
            percentRemaining: 9.177241252,
          },
        ],
      },
    },
  };
  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1000 }),
    ["age=0s", "any-provider Any Account Monthly 9.2% reset=44624m"].join("\n"),
  );
  assert.equal(
    formatQuotaSummary(data, { nowSeconds: 1000, provider: "any-provider" }),
    ["age=0s", "any-provider Any Account Monthly 9.2% reset=44624m"].join("\n"),
  );
});

test("syncMonthlyResetLiterals advances month-start literals only", async () => {
  assert.equal(
    nextUtcMonthStartIso(new Date("2026-12-15T12:00:00Z")),
    "2027-01-01T00:00:00Z",
  );
  const dir = await mkdtemp(join(tmpdir(), "quota-summary-test-"));
  const path = join(dir, "settings.jsonc");
  await writeFile(
    path,
    `// keep this comment
{
  "providers": {
    "custom": [
      { "id": "provider-a", "resetTime": { "literal": "2026-12-01T00:00:00Z", "encoding": "iso-8601" } },
      { "id": "provider-b", "resetTime": { "literal": "2027-03-15T00:00:00Z", "encoding": "iso-8601" } }
    ]
  }
}
`,
    { mode: 0o600 },
  );

  assert.equal(await syncMonthlyResetLiterals(new Date("2026-12-15T12:00:00Z"), path), true);
  let updated = await readFile(path, "utf8");
  assert.match(updated, /"literal": "2027-01-01T00:00:00Z"/);
  assert.match(updated, /"literal": "2027-03-15T00:00:00Z"/);
  assert.match(updated, /\/\/ keep this comment/);

  assert.equal(await syncMonthlyResetLiterals(new Date("2026-12-20T12:00:00Z"), path), false);
  assert.equal(await readFile(path, "utf8"), updated);

  assert.equal(await syncMonthlyResetLiterals(new Date("2027-01-02T00:00:00Z"), path), true);
  updated = await readFile(path, "utf8");
  assert.match(updated, /"literal": "2027-02-01T00:00:00Z"/);
});

test("plugin registers quota_summary and reads configured export path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "quota-summary-plugin-"));
  const exportPath = join(dir, "quota-export.json");
  const nowSeconds = Math.floor(Date.now() / 1000);
  await writeFile(
    exportPath,
    JSON.stringify({
      exportedAt: nowSeconds,
      cacheAgeSeconds: 0,
      providers: {
        "provider-a": {
          status: "ok",
          entries: [
            {
              id: "provider-a.weekly",
              resultType: "quota",
              renderType: "percent",
              window: "Weekly",
              percentRemaining: 50,
              resetAt: nowSeconds + 60 * 60,
            },
          ],
        },
      },
    }),
  );
  const previousExport = process.env.OPENCODE_QUOTA_EXPORT_PATH;
  const previousSettings = process.env.OPENCODE_QUOTA_SETTINGS_PATH;
  process.env.OPENCODE_QUOTA_EXPORT_PATH = exportPath;
  process.env.OPENCODE_QUOTA_SETTINGS_PATH = join(dir, "missing-settings.jsonc");
  let tool;
  try {
    const cleanup = await plugin.setup({
      tool: {
        transform(callback) {
          callback({
            add(definition) {
              tool = definition;
            },
          });
        },
      },
    });
    assert.equal(tool.name, "quota_summary");
    const result = await tool.execute({ provider: "provider-a" }, {});
    assert.match(result.content, /age=\d+s\nprovider-a - Weekly 50% reset=(?:59|60)m$/);
    cleanup();
  } finally {
    if (previousExport === undefined) delete process.env.OPENCODE_QUOTA_EXPORT_PATH;
    else process.env.OPENCODE_QUOTA_EXPORT_PATH = previousExport;
    if (previousSettings === undefined) delete process.env.OPENCODE_QUOTA_SETTINGS_PATH;
    else process.env.OPENCODE_QUOTA_SETTINGS_PATH = previousSettings;
  }
});
