# @glasshome/widget-cli

CLI for building and publishing widgets for [GlassHome](https://glasshome.app), the local-first dashboard for Home Assistant. The [widget development guide](https://glasshome.app/docs/widget-development) covers the full flow.

## Install

```bash
bun add -g @glasshome/widget-cli
```

## Quick Start

```bash
# Create a new widget project (interactive)
bunx @glasshome/widget-cli

# Or explicitly
bunx @glasshome/widget-cli create
```

## Commands

| Command | Description |
|---------|-------------|
| `create` | Create a new widget project |
| `add` | Add a new widget to an existing project |
| `build` | Build all widgets |
| `dev` | Rebuild on every save; `--dash <url>` uploads to a running dashboard, `--png` renders example images |
| `publish` | Build and publish a widget to GlassHome Hub; logs in when it must |
| `upgrade` | Upgrade @glasshome/widget-sdk to the newest release of its major; an SDK 1 project moves to SDK 2 |

`build` and `dev` compile SDK 2 projects with the Vite and `@solidjs/vite-plugin` this CLI ships, so a project installs neither. A project on `@glasshome/widget-sdk` 1 is refused with `sdk_major_unsupported`; `bunx @glasshome/widget-cli@1 upgrade` moves it to SDK 2.

Running `glasshome-widget` with no command inside a widget project shows help.

## Publishing

```bash
glasshome-widget publish --bump patch --scope ada
```

`--name` is needed only when the project holds several widgets, and `--scope` defaults to the package name's scope (`@ada/widgets`). The Hub assigns the version from `--bump` and the last one it published; `publish` writes no source file and logs in itself (`--re-auth` starts over).

`--notes "<text>"` or `--notes-file <path>` says what is new in this version: plain text, up to 4000 characters.

## Environment

| Variable | Effect |
|----------|--------|
| `GLASSHOME_NO_UPDATE_NOTIFIER` | Set to skip the daily check for a newer CLI or SDK (`~/.glasshome/update-check.json`) |
| `CI` | Set to skip the same check |
| `CHROMIUM_PATH` | A system Chromium that previews and `dev --png` use where Playwright's own build is absent |
| `XDG_CACHE_HOME` | Base of the dash stage cache that previews keep |
| `BUN_INSTALL_CACHE_DIR` | Bun's global package cache; the CLI never resolves an SDK from it |
| `BUN_INSTALL` | Bun's install root, the default home of that cache |

Your Hub login lives in `~/.glasshome/auth.json`. A login written by an older CLI is refused with `legacy_login`; `glasshome-widget publish --re-auth` replaces it.

## Documentation

Full docs at [glasshome.app/docs](https://glasshome.app/docs)

## License

MIT
