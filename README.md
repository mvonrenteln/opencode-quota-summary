# opencode-quota-summary

A small local [OpenCode](https://opencode.ai) plugin that adds a compact `quota_summary` tool for task planning.

It reads the JSON export written by [`@slkiser/opencode-quota`](https://github.com/slkiser/opencode-quota) directly from disk and reduces it deterministically. No network request, no CLI process, no provider credentials.

## Requirements

- OpenCode 2
- `@slkiser/opencode-quota` with `"system": { "exportFile": true }`
- Export file at `~/.cache/opencode/quota-export.json` (or `$XDG_CACHE_HOME/opencode/quota-export.json`)

## Install

Copy `quota-summary.js` into your OpenCode plugin folder:

```sh
# global
mkdir -p ~/.config/opencode/plugins
cp quota-summary.js ~/.config/opencode/plugins/quota-summary.js

# or per project
mkdir -p .opencode/plugins
cp quota-summary.js .opencode/plugins/quota-summary.js
```

OpenCode discovers local plugins automatically.

## Settings template

`settings.example.jsonc` is a placeholder template for `~/.config/opencode/opencode-quota/settings.jsonc`:

- shows a generic `remote-api` custom provider with a `json-v1` monthly budget adapter
- uses only synthetic placeholder ids, labels, URLs and paths
- contains no real provider data and no credentials
- keeps the custom provider disabled until reviewed and enabled

Replace the placeholders (`example-provider`, `gateway.example`, JSON paths, reset literal) with your own values. Never put API keys, tokens or cookies in the settings file.

## Path configuration

Default paths follow XDG conventions and can be overridden:

| Environment variable | Default |
| --- | --- |
| `OPENCODE_QUOTA_EXPORT_PATH` | `$XDG_CACHE_HOME/opencode/quota-export.json` or `~/.cache/opencode/quota-export.json` |
| `OPENCODE_QUOTA_SETTINGS_PATH` | `$XDG_CONFIG_HOME/opencode/opencode-quota/settings.jsonc` or `~/.config/opencode/opencode-quota/settings.jsonc` |

## Tool

```ts
quota_summary({ provider?: string })
```

- Reads the export file and returns compact text: data age, remaining quotas, reset times, balances and spend.
- `provider` optionally filters by provider id (case-insensitive).
- Percent entries (`quota` / `budget`) use `provider account window percent% reset=...`.
- Value entries (`balance` / `usage` / `budget`) use `provider account label value`.
- For monthly windows without `resetAt`, the reset is derived as the next UTC calendar month start.
- Missing or invalid export files return a short error message.

Example output:

```text
age=42s
provider-a - 5h 78% reset=142m
provider-b acct Monthly 9.2% reset=7231m
provider-b acct Spending $45.41
```

All names and values in this example are synthetic.

## Monthly reset literals

Some `json-v1` adapters need a literal reset timestamp for calendar-month budgets. While OpenCode runs, this plugin keeps `resetTime.literal` timestamps in the configured settings file that are set to the first day of a UTC month current (checked on start and once per minute). It only changes that timestamp inside the settings file.

## Test

Requires Node.js 22+:

```sh
npm test
# or
node --test
```

## Privacy

The plugin reads local OpenCode files only and makes no network requests. It does not read credentials.

## License

MIT — see [LICENSE](LICENSE).
