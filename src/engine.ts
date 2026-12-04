export type Status = "starting" | "listening" | "transcribing"

export interface Listener {
  /** Full transcript so far. Each call replaces the previous one. */
  text(value: string): void
  status(value: Status): void
  error(message: string): void
}

export interface Recording {
  /** Stops listening and resolves with the final transcript. */
  stop(): Promise<string>
  /** Stops listening and discards everything. */
  cancel(): void
}

export interface Engine {
  readonly name: string
  /** True when partial results stream while you speak. */
  readonly streaming: boolean
  /** Undefined when the engine can run here, otherwise the reason it can't. */
  unavailable(): string | undefined
  start(listener: Listener): Recording
}

export interface Options {
  engine: "auto" | "apple" | "openai" | "command"
  locale: string
  words: string[]
  apple: { helper?: string }
  openai: { baseURL: string; model: string; apiKeyEnv: string; recorder?: string[]; language?: string }
  command: { args: string[]; mode: "replace" | "append" }
}
