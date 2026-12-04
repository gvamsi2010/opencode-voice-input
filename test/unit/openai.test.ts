import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Listener } from "../../src/engine"
import { resolveOptions } from "../../src/engines"
import { openai } from "../../src/engines/openai"

const dir = mkdtempSync(join(tmpdir(), "voice-openai-"))
const requests: Array<{ auth: string | null; form: FormData }> = []
let reply: () => Response = () => Response.json({ text: "list the pods" })

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/audio/transcriptions") return new Response("not found", { status: 404 })
    requests.push({ auth: request.headers.get("authorization"), form: await request.formData() })
    return reply()
  },
})
afterAll(() => server.stop())

// A fake recorder: writes a WAV-sized file to {file} and exits on SIGINT, like arecord/sox.
const recorder = join(dir, "recorder.sh")
writeFileSync(recorder, `#!/bin/sh\nhead -c 4000 /dev/zero > "$1"\ntouch "$2"\ntrap 'exit 0' INT\nwhile true; do sleep 0.05; done\n`)
chmodSync(recorder, 0o755)
const silent = join(dir, "silent.sh")
writeFileSync(silent, `#!/bin/sh\ntrap 'exit 0' INT\nwhile true; do sleep 0.05; done\n`)
chmodSync(silent, 0o755)

function listen() {
  const out = { texts: [] as string[], statuses: [] as string[], errors: [] as string[] }
  const listener: Listener = {
    text: (value) => out.texts.push(value),
    status: (value) => out.statuses.push(value),
    error: (value) => out.errors.push(value),
  }
  return { out, listener }
}

let runs = 0
const marker = () => join(dir, `ready-${++runs}`)

async function until(check: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

let current = ""
const options = (extra: Record<string, unknown> = {}) =>
  resolveOptions({
    words: ["Kafka", "EKS"],
    openai: { baseURL: `http://localhost:${server.port}/v1`, model: "test-model", recorder: [recorder, "{file}", current], apiKeyEnv: "VOICE_TEST_KEY", ...extra },
  })

describe("openai engine", () => {
  test("uploads the recording and returns the transcript", async () => {
    process.env.VOICE_TEST_KEY = "secret"
    const result = listen()
    current = marker()
    const recording = openai(options()).start(result.listener)
    await until(() => existsSync(current))
    expect(await recording.stop()).toBe("list the pods")
    expect(result.out.statuses).toEqual(["listening", "transcribing"])
    const sent = requests.at(-1)
    expect(sent?.auth).toBe("Bearer secret")
    expect(sent?.form.get("model")).toBe("test-model")
    expect(sent?.form.get("language")).toBe("en")
    expect(sent?.form.get("prompt")).toBe("Kafka, EKS")
    expect((sent?.form.get("file") as File).size).toBe(4000)
    delete process.env.VOICE_TEST_KEY
  })

  test("reports server errors", async () => {
    reply = () => new Response("model not found", { status: 400 })
    const result = listen()
    current = marker()
    const recording = openai(options()).start(result.listener)
    await until(() => existsSync(current))
    expect(await recording.stop()).toBe("")
    expect(result.out.errors[0]).toContain("400 model not found")
    reply = () => Response.json({ text: "list the pods" })
  })

  test("an unreachable server rejects stop so the plugin can show the error", async () => {
    current = marker()
    const recording = openai(
      resolveOptions({ openai: { baseURL: "http://127.0.0.1:9/v1", recorder: [recorder, "{file}", current], apiKeyEnv: "VOICE_TEST_KEY" } }),
    ).start(listen().listener)
    await until(() => existsSync(current))
    expect(recording.stop()).rejects.toThrow()
  })

  test("no audio means no upload", async () => {
    const before = requests.length
    const result = listen()
    const recording = openai(options({ recorder: [silent, "{file}"] })).start(result.listener)
    await until(() => result.out.statuses.includes("listening"))
    expect(await recording.stop()).toBe("")
    expect(result.out.errors[0]).toContain("No audio")
    expect(requests.length).toBe(before)
  })

  test("hosted OpenAI without a key is unavailable", () => {
    const engine = openai(resolveOptions({ openai: { recorder: [recorder], apiKeyEnv: "VOICE_MISSING_KEY" } }))
    expect(engine.unavailable()).toBe("Set VOICE_MISSING_KEY.")
  })
})
