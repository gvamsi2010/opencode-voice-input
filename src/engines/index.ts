import type { Engine, Options } from "../engine"
import { DEFAULT_WORDS } from "../text"
import { apple } from "./apple"
import { command } from "./command"
import { openai } from "./openai"

export function resolveOptions(raw: Record<string, unknown>): Options {
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  const strings = (value: unknown) =>
    Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined
  const engine = raw.engine
  const openaiRaw = record(raw.openai)
  const commandRaw = record(raw.command)
  return {
    engine: engine === "apple" || engine === "openai" || engine === "command" ? engine : "auto",
    locale: typeof raw.locale === "string" ? raw.locale : "en-US",
    words: strings(raw.words) ?? DEFAULT_WORDS,
    apple: { helper: typeof record(raw.apple).helper === "string" ? String(record(raw.apple).helper) : undefined },
    openai: {
      baseURL: typeof openaiRaw.baseURL === "string" ? openaiRaw.baseURL : "https://api.openai.com/v1",
      model: typeof openaiRaw.model === "string" ? openaiRaw.model : "whisper-1",
      apiKeyEnv: typeof openaiRaw.apiKeyEnv === "string" ? openaiRaw.apiKeyEnv : "OPENAI_API_KEY",
      recorder: strings(openaiRaw.recorder),
      language: typeof openaiRaw.language === "string" ? openaiRaw.language : undefined,
    },
    command: {
      args: strings(commandRaw.args) ?? [],
      mode: commandRaw.mode === "replace" ? "replace" : "append",
    },
  }
}

/** The configured engine, or for "auto" the first one that can run here: apple, then command, then openai. */
export function pickEngine(options: Options): { engine: Engine } | { error: string } {
  const all = { apple: apple(options), command: command(options), openai: openai(options) }
  if (options.engine !== "auto") {
    const chosen = all[options.engine]
    const reason = chosen.unavailable()
    if (reason) return { error: reason }
    return { engine: chosen }
  }
  const order = [all.apple, all.command, all.openai]
  const found = order.find((engine) => engine.unavailable() === undefined)
  if (found) return { engine: found }
  return { error: order.map((engine) => `${engine.name}: ${engine.unavailable()}`).join("  ") }
}
