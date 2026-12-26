import { readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function exportFilePath(env = process.env, home = homedir()) {
  const override = env.OPENCODE_QUOTA_EXPORT_PATH?.trim();
  if (override) return override;
  const cacheHome = env.XDG_CACHE_HOME?.trim();
  return join(cacheHome || join(home, ".cache"), "opencode", "quota-export.json");
}

export function settingsFilePath(env = process.env, home = homedir()) {
  const override = env.OPENCODE_QUOTA_SETTINGS_PATH?.trim();
  if (override) return override;
  const configHome = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(configHome, "opencode", "opencode-quota", "settings.jsonc");
}

export function nextUtcMonthStartIso(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    .toISOString()
    .replace(".000Z", "Z");
}

export async function syncMonthlyResetLiterals(now = new Date(), path = settingsFilePath()) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return false;
  }
  const iso = nextUtcMonthStartIso(now);
  const resetPattern = /("resetTime"\s*:\s*\{)([^{}]*)(\})/g;
  const literalPattern = /("literal"\s*:\s*")(\d{4}-\d{2}-01T00:00:00(?:\.000)?Z)(")/;
  let changed = false;
  const updated = raw.replace(resetPattern, (whole, open, body, close) => {
    const literal = literalPattern.exec(body);
    if (!literal || literal[2].slice(0, 10) === iso.slice(0, 10)) return whole;
    changed = true;
    return open + body.replace(literalPattern, `$1${iso}$3`) + close;
  });
  if (!changed) return false;
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, updated, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, path);
  return true;
}

function cleanLine(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatPercent(value) {
  return String(Math.round(value * 10) / 10);
}

function isCalendarMonthWindow(windowName) {
  return /\b(?:month|monthly|30d|30 d)\b/i.test(windowName);
}

function nextUtcMonthStartSeconds(nowSeconds) {
  const now = new Date(nowSeconds * 1000);
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000);
}

function resetMinutes(resetAt, nowSeconds, windowName) {
  let target = resetAt;
  if ((typeof target !== "number" || !Number.isFinite(target)) && isCalendarMonthWindow(windowName)) {
    target = nextUtcMonthStartSeconds(nowSeconds);
  }
  if (typeof target !== "number" || !Number.isFinite(target)) return "unknown";
  return `${Math.max(0, Math.ceil((target - nowSeconds) / 60))}m`;
}

function isQuotaPercentEntry(entry) {
  return (
    entry &&
    typeof entry === "object" &&
    (entry.resultType === "quota" || entry.resultType === "budget") &&
    typeof entry.percentRemaining === "number" &&
    Number.isFinite(entry.percentRemaining)
  );
}

function isValueEntry(entry) {
  return (
    entry &&
    typeof entry === "object" &&
    entry.renderType === "value" &&
    typeof entry.value === "string" &&
    entry.value.trim() !== "" &&
    (entry.resultType === "balance" ||
      entry.resultType === "budget" ||
      entry.resultType === "usage")
  );
}

function entryIdentity(providerId, entry) {
  const id = typeof entry.id === "string" ? entry.id : "";
  const customPrefix = `${providerId}.custom.`;
  if (providerId === "quota-providers" && id.startsWith(customPrefix)) {
    const rest = id.slice(customPrefix.length);
    const separator = rest.indexOf(".");
    if (separator > 0) {
      return {
        providerId: rest.slice(0, separator),
        label: rest.slice(separator + 1),
      };
    }
  }
  const prefix = `${providerId}.`;
  return {
    providerId,
    label: id.startsWith(prefix) ? id.slice(prefix.length) : id || "?",
  };
}

export function formatQuotaSummary(data, options = {}) {
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const providerFilter =
    typeof options.provider === "string" ? options.provider.trim().toLowerCase() : "";

  if (!data || typeof data !== "object" || !data.providers || typeof data.providers !== "object") {
    return "error: invalid quota export (missing providers)";
  }

  const exportedAt = Number.isFinite(data.exportedAt) ? data.exportedAt : nowSeconds;
  const cacheAge = Number.isFinite(data.cacheAgeSeconds) ? Math.max(0, data.cacheAgeSeconds) : 0;
  const ageSeconds = Math.max(0, Math.round(cacheAge + nowSeconds - exportedAt));
  const lines = [`age=${ageSeconds}s`];
  const providers = Object.entries(data.providers);

  const matchesFilter = (providerKey, provider) => {
    if (!providerFilter) return true;
    if (providerKey.toLowerCase() === providerFilter) return true;
    const entries = Array.isArray(provider?.entries) ? provider.entries : [];
    return entries.some(
      (entry) => entryIdentity(providerKey, entry).providerId.toLowerCase() === providerFilter,
    );
  };
  const selectedProviders = providerFilter
    ? providers.filter(([key, provider]) => matchesFilter(key, provider))
    : providers;

  if (providerFilter && selectedProviders.length === 0) {
    const available = new Set();
    for (const [id, provider] of providers) {
      const cleanId = cleanLine(id);
      if (cleanId) available.add(cleanId);
      for (const entry of Array.isArray(provider?.entries) ? provider.entries : []) {
        const identityId = cleanLine(entryIdentity(id, entry).providerId);
        if (identityId) available.add(identityId);
      }
    }
    lines.push(
      `provider=${cleanLine(options.provider)} not-found available=${[...available].sort().join(",") || "none"}`,
    );
    return lines.join("\n");
  }

  let rows = 0;
  for (const [rawProviderId, provider] of selectedProviders) {
    const providerKey = cleanLine(rawProviderId);
    if (!provider || typeof provider !== "object" || provider.status !== "ok") {
      if (providerFilter) {
        const status = cleanLine(provider?.status ?? "unknown");
        const error = provider?.error ? ` error=${cleanLine(provider.error)}` : "";
        lines.push(`${providerKey} status=${status}${error}`);
      }
      continue;
    }

    const entries = Array.isArray(provider.entries) ? provider.entries : [];
    let providerRows = 0;
    for (const entry of entries) {
      const identity = entryIdentity(rawProviderId, entry);
      const identityProvider = cleanLine(identity.providerId);
      if (
        providerFilter &&
        rawProviderId.toLowerCase() !== providerFilter &&
        identityProvider.toLowerCase() !== providerFilter
      ) {
        continue;
      }
      if (isQuotaPercentEntry(entry)) {
        const account = entry.account === undefined ? "-" : cleanLine(entry.account);
        const windowName = cleanLine(entry.window ?? identity.label ?? "?");
        const reset = resetMinutes(entry.resetAt, nowSeconds, windowName);
        lines.push(
          `${identityProvider} ${account} ${windowName} ${formatPercent(entry.percentRemaining)}% reset=${reset}`,
        );
        providerRows += 1;
        rows += 1;
      } else if (isValueEntry(entry)) {
        const account = entry.account === undefined ? "-" : cleanLine(entry.account);
        const label = cleanLine(identity.label || "?");
        lines.push(`${identityProvider} ${account} ${label} ${cleanLine(entry.value)}`);
        providerRows += 1;
        rows += 1;
      }
    }
    if (providerFilter && providerRows === 0) lines.push(`${providerKey} no quota rows`);
  }

  if (rows === 0 && !providerFilter) lines.push("no quota data");
  return lines.join("\n");
}

export default {
  id: "local.quota-summary",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "quota_summary",
        description:
          "Get remaining provider quotas, balances, reset times and data age for task planning. " +
          "Reads the OpenCode Quota JSON export; use provider to filter to one provider id.",
        input: {
          type: "object",
          properties: {
            provider: {
              type: "string",
              description: "Optional provider id to filter.",
            },
          },
          additionalProperties: false,
        },
        async execute(input) {
          const path = exportFilePath();
          try {
            const data = JSON.parse(await readFile(path, "utf8"));
            return { content: formatQuotaSummary(data, { provider: input?.provider }) };
          } catch (error) {
            if (error && typeof error === "object" && error.code === "ENOENT") {
              return {
                content: `error: quota export not found at ${path} (enable system.exportFile)`,
              };
            }
            const message = error instanceof Error ? error.message : String(error);
            return { content: `error: cannot read quota export at ${path}: ${message}` };
          }
        },
      });
    });
    await syncMonthlyResetLiterals().catch(() => {});
    const timer = setInterval(() => void syncMonthlyResetLiterals().catch(() => {}), 60_000);
    timer.unref?.();
    return () => clearInterval(timer);
  },
};
