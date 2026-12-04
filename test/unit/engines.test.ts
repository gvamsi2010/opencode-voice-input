import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Listener } from "../../src/engine"
import { resolveOptions } from "../../src/engines"
import { apple } from "../../src/engines/apple"
import { command } from "../../src/engines/command"

const dir = mkdtempSync(join(tmpdir(), "voice-test-"))

function script(name: string, body: string) {
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

function collect() {
  const texts: string[] = []
  const statuses: string[] = []
  const errors: string[] = []
  const listener: Listener = {
    text: (value) => texts.push(value),
    status: (value) => statuses.push(value),
    error: (value) => errors.push(value),
  }
  return { texts, statuses, errors, listener }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(check: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition")
    await wait(10)
  }
}

describe("command engine", () => {
  test("append mode joins segments and strips terminal escapes", async () => {
    const bin = script("append.sh", `printf '\\033[2K\\rhello there\\n'; printf 'general kenobi\\n'; trap 'exit 0' INT; while true; do sleep 0.05; done`)
    const result = collect()
    const recording = command(resolveOptions({ command: { args: [bin] } })).start(result.listener)
    await until(() => result.texts.length === 2)
    expect(await recording.stop()).toBe("hello there general kenobi")
    expect(result.statuses).toContain("listening")
    expect(result.texts.at(-1)).toBe("hello there general kenobi")
  })

  test("replace mode keeps only the latest line", async () => {
    const bin = script("replace.sh", `echo show; echo show me; echo show me pods; trap 'exit 0' INT; while true; do sleep 0.05; done`)
    const result = collect()
    const recording = command(resolveOptions({ command: { args: [bin], mode: "replace" } })).start(result.listener)
    await until(() => result.texts.length === 3)
    expect(await recording.stop()).toBe("show me pods")
    expect(result.texts).toEqual(["show", "show me", "show me pods"])
  })

  test("stop kills a command that ignores SIGINT", async () => {
    const bin = script("stubborn.sh", `trap '' INT; echo ok; while true; do sleep 0.05; done`)
    const result = collect()
    const recording = command(resolveOptions({ command: { args: [bin] } })).start(result.listener)
    await until(() => result.texts.length === 1)
    const started = Date.now()
    expect(await recording.stop()).toBe("ok")
    expect(Date.now() - started).toBeLessThan(4000)
  })

  test("cancel ignores later output", async () => {
    const bin = script("late.sh", `sleep 0.3; echo too late`)
    const result = collect()
    command(resolveOptions({ command: { args: [bin] } }))
      .start(result.listener)
      .cancel()
    await wait(500)
    expect(result.texts).toEqual([])
  })

  test("cancel stops a command that ignores SIGINT and SIGTERM", async () => {
    const pidFile = join(dir, "immortal.pid")
    const bin = script("immortal.sh", `trap '' INT TERM; echo $$ > "${pidFile}"; while true; do sleep 0.05; done`)
    const recording = command(resolveOptions({ command: { args: [bin] } })).start(collect().listener)
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "")
    const pid = Number(readFileSync(pidFile, "utf8"))
    recording.cancel()
    await until(() => !alive(pid), 2000)
  })

  test("missing binary reports an error", async () => {
    const result = collect()
    const recording = command(resolveOptions({ command: { args: [join(dir, "nope")] } })).start(result.listener)
    expect(await recording.stop()).toBe("")
    expect(result.errors[0]).toContain("failed")
  })
})

describe("apple engine protocol", () => {
  test("reads JSON lines from the helper and finishes on SIGINT", async () => {
    const helper = script(
      "helper.sh",
      `echo '{"status":"listening"}'
echo 'not json'
echo '{"text":"Show","final":false}'
echo '{"text":"Show me the pods","final":false}'
trap 'echo "{\\"text\\":\\"Show me the pods.\\",\\"final\\":true}"; exit 0' INT
while true; do sleep 0.05; done`,
    )
    const engine = apple(resolveOptions({ apple: { helper } }))
    const result = collect()
    const recording = engine.start(result.listener)
    await until(() => result.texts.length === 2)
    expect(await recording.stop()).toBe("Show me the pods.")
    expect(result.statuses).toEqual(["starting", "listening"])
    expect(result.texts).toEqual(["Show", "Show me the pods", "Show me the pods."])
    expect(result.errors).toEqual([])
  })

  test("surfaces helper errors", async () => {
    const helper = script("broken.sh", `echo '{"error":"Locale xx is not supported"}'`)
    const result = collect()
    const recording = apple(resolveOptions({ apple: { helper } })).start(result.listener)
    await until(() => result.errors.length === 1)
    await recording.stop()
    expect(result.errors).toEqual(["Locale xx is not supported"])
  })
})
