import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import type { Engine, Listener, Options } from "../engine"

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\r/g

/**
 * Runs a user-supplied speech-to-text command and reads its stdout.
 * mode "replace": each line is the full transcript so far.
 * mode "append": each line is a new finished segment (e.g. whisper-stream).
 */
export function command(options: Options): Engine {
  const config = options.command
  return {
    name: "command",
    streaming: true,
    unavailable() {
      if (config.args.length === 0) return 'Set "command.args" to a speech-to-text command that prints text lines.'
      return undefined
    },
    start(listener: Listener) {
      const child = spawn(config.args[0], config.args.slice(1), { stdio: ["pipe", "pipe", "ignore"] })
      const segments: string[] = []
      let latest = ""
      let cancelled = false
      child.stdin.on("error", () => {})
      const exited = new Promise<void>((resolve) => {
        child.on("close", () => resolve())
        child.on("error", (error) => {
          listener.error(`${config.args[0]} failed: ${error.message}`)
          resolve()
        })
      })
      child.on("spawn", () => listener.status("listening"))
      createInterface({ input: child.stdout }).on("line", (raw) => {
        if (cancelled) return
        const line = raw.replace(ANSI, "").trim()
        if (!line) return
        if (config.mode === "replace") latest = line
        if (config.mode === "append") {
          segments.push(line)
          latest = segments.join(" ")
        }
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
