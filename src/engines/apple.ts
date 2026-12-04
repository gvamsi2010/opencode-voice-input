import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import type { Engine, Listener, Options } from "../engine"

const native = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "native", "macos")

function macosMajor() {
  if (process.platform !== "darwin") return 0
  const result = spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" })
  return Number.parseInt(result.stdout ?? "0", 10)
}

/** Builds the helper from source when no binary is present. Needs the Xcode Command Line Tools. */
function ensureHelper(path: string) {
  if (existsSync(path)) return undefined
  const build = spawnSync("zsh", [join(native, "build.sh")], { encoding: "utf8" })
  if (build.status === 0 && existsSync(path)) return undefined
  return `Could not build the macOS helper. Install the Command Line Tools (xcode-select --install). ${build.stderr ?? ""}`.trim()
}

export function apple(options: Options): Engine {
  const helper = options.apple.helper ?? join(native, "voice-stream")
  return {
    name: "apple",
    streaming: true,
    unavailable() {
      if (process.platform !== "darwin") return "The apple engine needs macOS."
      if (macosMajor() < 26) return "The apple engine needs macOS 26 or later."
      return undefined
    },
    start(listener: Listener) {
      listener.status("starting")
      const problem = ensureHelper(helper)
      if (problem) {
        listener.error(problem)
        return { stop: () => Promise.resolve(""), cancel() {} }
      }
      const args = ["--locale", options.locale]
      if (options.words.length > 0) args.push("--words", options.words.join(","))
      const child = spawn(helper, args, { stdio: ["pipe", "pipe", "ignore"] })
      let latest = ""
      let cancelled = false
      child.stdin.on("error", () => {})
      const exited = new Promise<void>((resolve) => {
        child.on("close", () => resolve())
        child.on("error", (error) => {
          listener.error(`Voice helper failed: ${error.message}`)
          resolve()
        })
      })
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (cancelled) return
        const message = parse(line)
        if (!message) return
        if (message.error) return listener.error(message.error)
        if (message.status === "listening") return listener.status("listening")
        if (message.status === "downloading-model") return listener.status("starting")
        if (typeof message.text !== "string") return
        latest = message.text
        listener.text(latest)
      })
      return {
        async stop() {
          child.kill("SIGINT")
          const timeout = new Promise<void>((resolve) => setTimeout(resolve, 3000))
          await Promise.race([exited, timeout])
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL")
            await exited
          }
          return latest
        },
        cancel() {
          cancelled = true
          child.kill("SIGKILL")
        },
      }
    },
  }
}

function parse(line: string): { text?: string; status?: string; error?: string } | undefined {
  try {
    const value: unknown = JSON.parse(line)
    if (typeof value === "object" && value !== null) return value
  } catch {}
  return undefined
}
