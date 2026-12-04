# opencode-voice-input

Dictate prompts in the [OpenCode](https://github.com/anomalyco/opencode) terminal UI. Words show up while you speak.
Press Enter to send them, or Esc to edit first.

| Key | What happens |
|---|---|
| `/voice` or `ctrl+x v` | Start listening |
| Enter | Stop and send |
| Esc | Stop and keep the text in the prompt to edit |
| `ctrl+c` | Cancel and discard |

While you speak, the line under the prompt shows the live transcript (`● 0:04 list the failing pods…`). When you stop,
the text goes in at the cursor.

## Engines

| Engine | Platforms | Live words | Needs |
|---|---|---|---|
| `apple` | macOS 26+ | yes | Nothing extra. Recognition happens on the device. The helper builds from source on first use, which needs the Xcode Command Line Tools. |
| `command` | any | yes | Any command that prints transcript lines, such as `whisper-stream` from whisper.cpp or a Vosk script |
| `openai` | any | when you stop | An OpenAI-compatible `/audio/transcriptions` endpoint (OpenAI, Groq, or a local whisper.cpp server, LM Studio or speaches) and a recorder (`ffmpeg`, `arecord` or `sox`) |

`engine: "auto"` (the default) picks the first engine that can run: `apple`, then `command` if you configured it, then
`openai`.

## Install

Add the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["opencode-voice-input"]
}
```

Options go in the object form:

```json
{
  "plugins": [
    {
      "package": "opencode-voice-input",
      "options": {
        "engine": "auto",
        "locale": "en-US",
        "words": ["Kubernetes", "Grafana"],
        "replacements": { "\\bopen code\\b": "OpenCode" }
      }
    }
  ]
}
```

### Linux or Windows with a local Whisper server

```json
{
  "engine": "openai",
  "openai": { "baseURL": "http://localhost:8080/v1", "model": "whisper-1" }
}
```

On Windows, set the recorder yourself because device names differ:

```json
{ "openai": { "recorder": ["ffmpeg", "-f", "dshow", "-i", "audio=Microphone (Realtek)", "-ac", "1", "-ar", "16000", "-y", "{file}"] } }
```

### Streaming with whisper.cpp

```json
{
  "engine": "command",
  "command": { "args": ["whisper-stream", "-m", "/path/to/ggml-base.en.bin", "--step", "500", "--length", "5000"], "mode": "append" }
}
```

## Options

| Option | Default | Meaning |
|---|---|---|
| `engine` | `"auto"` | `auto`, `apple`, `openai` or `command` |
| `locale` | `"en-US"` | Recognition language |
| `words` | a list of developer terms | Vocabulary hints, passed to engines that support them |
| `replacements` | built-in fixes | Regular expressions to correct common mishearings, for example `name space` → `namespace` |
| `inline` | `false` | Stream words into the prompt itself instead of the preview line. This relies on OpenCode internals and may break between releases. |
| `openai.baseURL`, `openai.model`, `openai.apiKeyEnv`, `openai.recorder`, `openai.language` | OpenAI defaults | Settings for the `openai` engine |
| `command.args`, `command.mode` | `[]`, `"append"` | Settings for the `command` engine. In `replace` mode, each line is the whole transcript so far. |

## How it writes into the prompt

When OpenCode provides `context.ui.prompt.insert` (proposed in anomalyco/opencode#51209), the plugin uses it. Older
releases don't have that API, so the plugin falls back to the focused text area.

## Privacy

`apple` and `command` never send audio over the network. `openai` sends the recording to whichever endpoint you set.

## Development

See [TESTING.md](./TESTING.md) for the full test guide. In short:

```sh
bun run test                                   # unit tests
OPENCODE_SRC=../opencode bun run typecheck     # against a local opencode checkout
bun test/accuracy.ts                           # word error rate with synthesized speech (macOS)
uv run --with pyte test/e2e/tui_e2e.py --runs 5 # drives the real TUI (macOS; plays audio out loud)
```

Measured on an Apple silicon Mac (macOS 26+) with the `apple` engine:

- About 1.3 s from speech to the first word, then continuous updates.
- About 0.1 s from stop to final text.
- 4.2% word error rate on the benchmark after corrections.
