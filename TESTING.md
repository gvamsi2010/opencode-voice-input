# Testing

There are four layers of tests. Run the first two for every change. Run the last two before a release and when you
touch an engine or the TUI integration.

| Layer | Command | Needs | Time |
|---|---|---|---|
| Unit | `bun run test` | Bun 1.4+ | about 6 s |
| Types | `OPENCODE_SRC=../opencode bun run typecheck` | A local [opencode](https://github.com/anomalyco/opencode) checkout with `bun install` done | about 5 s |
| Accuracy | `bun test/accuracy.ts` | macOS 26+, the helper (`bun run build:macos`) | about 5 s |
| End to end | `uv run --with pyte test/e2e/tui_e2e.py` | macOS, OpenCode installed, speakers and microphone | about 9 s per run |

## Unit tests (`test/unit`)

These run everywhere: macOS, Linux and Windows under WSL. They don't need a microphone or network access.

- `text.test.ts`: cleanup, the built-in corrections such as `name space` → `namespace`, and the spacing before
  dictated text.
- `options.test.ts`: option parsing, engine selection and the recorder chosen for each platform.
- `engines.test.ts`:
  - The `command` engine, driven by small shell scripts that act like `whisper-stream`. Covers append and replace
    modes, terminal escape codes, SIGINT, a process that ignores SIGTERM, and a missing binary.
  - The `apple` engine's JSON-lines protocol, using a fake helper.
- `openai.test.ts`: the `openai` engine against a local `Bun.serve` stand-in for `/audio/transcriptions`, with a fake
  recorder. Covers the upload fields, server errors, an unreachable server, empty recordings and a missing API key.

Tests wait for conditions with `until()` and never sleep for a fixed time. Run them several times to catch flakes:

```sh
for i in 1 2 3 4 5; do bun run test 2>&1 | grep -E " (pass|fail)$"; done
```

## Types

The plugin imports `@opencode/plugin/tui`, which isn't published separately. `test/typecheck.sh` points TypeScript at
the real types in a local opencode checkout, so API drift shows up here first.

## Accuracy (`test/accuracy.ts`)

This script synthesizes 10 developer prompts plus 2 seconds of silence with `say`, runs them through the macOS helper
from audio files (no microphone involved), and reports:

- word error rate before and after the built-in corrections
- the number of partial results (whether streaming works)
- time per phrase

It fails if the corrected word error rate is above 10% or if silence produces any text. Synthetic speech is harder
than a real voice for some words. Don't add correction rules just to fix a synthetic voice.

## End to end (`test/e2e/tui_e2e.py`)

This drives the real OpenCode TUI in a pseudo-terminal, reads the rendered screen with
[pyte](https://github.com/selectel/pyte), and speaks a phrase with `say` through the speakers so the microphone hears
it.

> **Heads-up:** it plays audio out loud, about 25 times for `--runs 5`. Warn the people around you, or route `say`
> to a virtual loopback device such as BlackHole so it reaches the microphone without the speakers.

| Scenario | Checks |
|---|---|
| `esc` | Live words appear in the preview line while speaking; Esc stops and leaves the text in the prompt |
| `cancel` | ctrl+c stops and leaves nothing behind |
| `draft` | Text you already typed is kept, and dictation is added after it with a space |
| `toggle` | `ctrl+x v` starts and stops listening |
| `inline` | With `inline: true`, words stream into the prompt itself |
| `send` | Enter stops and sends (calls your model; opt in with `--send`) |
| `api` | Against a build with `ui.prompt`, the final text goes through the public API (opt in with `--only api`) |

```sh
uv run --with pyte test/e2e/tui_e2e.py --runs 5                          # the default scenarios, 5 times each
uv run --with pyte test/e2e/tui_e2e.py --only esc,cancel                 # a subset
uv run --with pyte test/e2e/tui_e2e.py --send                            # includes Enter-to-send
OPENCODE_CMD_CWD=../opencode OPENCODE_CMD="bun run dev:live {cwd}" \
  uv run --with pyte test/e2e/tui_e2e.py --only api                      # against an opencode dev build
```

Each run starts a fresh OpenCode in a temporary directory and stops the whole process group afterwards.

## Before a release

1. Unit tests pass 5 times in a row.
2. Typecheck against the latest opencode `dev`.
3. Accuracy: corrected word error rate ≤ 10%, and silence gives no text.
4. End to end: `--runs 5` passes all scenarios, plus `--send` once.
5. On Linux, try the `openai` engine with a local Whisper server and `arecord`, and the `command` engine with
   `whisper-stream`.
