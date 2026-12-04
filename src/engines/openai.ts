import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Engine, Listener, Options } from "../engine"

function has(bin: string) {
  const probe = process.platform === "win32" ? spawnSync("where", [bin]) : spawnSync("sh", ["-c", `command -v ${bin}`])
  return probe.status === 0
}

/** A recorder command for this platform that writes 16 kHz mono WAV to {file}. */
export function defaultRecorder(platform = process.platform, available = has): string[] | undefined {
  if (platform === "darwin" && available("ffmpeg"))
    return ["ffmpeg", "-loglevel", "error", "-f", "avfoundation", "-i", ":0", "-ac", "1", "-ar", "16000", "-y", "{file}"]
  if (platform === "linux" && available("arecord")) return ["arecord", "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "{file}"]
  if (platform === "linux" && available("ffmpeg"))
    return ["ffmpeg", "-loglevel", "error", "-f", "pulse", "-i", "default", "-ac", "1", "-ar", "16000", "-y", "{file}"]
  if (platform !== "win32" && available("rec")) return ["rec", "-q", "-c", "1", "-r", "16000", "-b", "16", "{file}"]
  return undefined
}

/** Records until stopped, then sends the audio to an OpenAI-compatible /audio/transcriptions endpoint. */
export function openai(options: Options): Engine {
  const config = options.openai
  return {
    name: "openai",
    streaming: false,
    unavailable() {
      if (!(config.recorder ?? defaultRecorder()))
        return 'No recorder found. Install ffmpeg (or arecord/sox), or set "openai.recorder". On Windows, set it to an ffmpeg dshow command.'
      if (config.baseURL.includes("api.openai.com") && !process.env[config.apiKeyEnv]) return `Set ${config.apiKeyEnv}.`
      return undefined
    },
    start(listener: Listener) {
      const dir = mkdtempSync(join(tmpdir(), "opencode-voice-"))
      const file = join(dir, "speech.wav")
      const recorder = (config.recorder ?? defaultRecorder() ?? []).map((arg) => arg.replaceAll("{file}", file))
      const child = spawn(recorder[0], recorder.slice(1), { stdio: ["pipe", "ignore", "pipe"] })
      let failure = ""
      child.stderr.on("data", (chunk) => (failure += chunk))
      const exited = new Promise<void>((resolve) => {
        child.on("close", () => resolve())
        child.on("error", (error) => {
          listener.error(`${recorder[0]} failed: ${error.message}`)
          resolve()
        })
      })
      child.stdin.on("error", () => {})
      child.on("spawn", () => listener.status("listening"))
      const finish = async () => {
        // ffmpeg finalizes the file on "q"; other recorders on SIGINT.
        if (recorder[0].endsWith("ffmpeg")) child.stdin.end("q")
        if (!recorder[0].endsWith("ffmpeg")) child.kill("SIGINT")
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
        if (child.exitCode !== null || child.signalCode !== null) return
        child.kill("SIGKILL")
        await exited
      }
      return {
        async stop() {
          await finish()
          try {
            if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) < 1000) {
              listener.error(failure.trim() || "No audio was recorded. Check microphone permission.")
              return ""
            }
            listener.status("transcribing")
            const form = new FormData()
            form.append("file", new Blob([readFileSync(file)], { type: "audio/wav" }), "speech.wav")
            form.append("model", config.model)
            const language = config.language ?? options.locale.split("-")[0]
            if (language) form.append("language", language)
            if (options.words.length > 0) form.append("prompt", options.words.join(", "))
            const key = process.env[config.apiKeyEnv]
            const response = await fetch(`${config.baseURL.replace(/\/$/, "")}/audio/transcriptions`, {
              method: "POST",
              headers: key ? { authorization: `Bearer ${key}` } : {},
              body: form,
            })
            if (!response.ok) {
              listener.error(`Transcription failed: ${response.status} ${(await response.text()).slice(0, 200)}`)
              return ""
            }
            const body: { text?: unknown } = await response.json()
            const text = typeof body.text === "string" ? body.text : ""
            listener.text(text)
            return text
          } finally {
            rmSync(dir, { recursive: true, force: true })
          }
        },
        cancel() {
          child.kill("SIGKILL")
          void exited.then(() => rmSync(dir, { recursive: true, force: true }))
        },
      }
    },
  }
}
