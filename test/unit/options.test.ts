import { describe, expect, test } from "bun:test"
import { pickEngine, resolveOptions } from "../../src/engines"
import { defaultRecorder } from "../../src/engines/openai"
import { DEFAULT_WORDS } from "../../src/text"

describe("resolveOptions", () => {
  test("defaults", () => {
    const options = resolveOptions({})
    expect(options.engine).toBe("auto")
    expect(options.locale).toBe("en-US")
    expect(options.words).toEqual(DEFAULT_WORDS)
    expect(options.openai.baseURL).toBe("https://api.openai.com/v1")
    expect(options.command.mode).toBe("append")
  })

  test("ignores values of the wrong type", () => {
    const options = resolveOptions({ engine: "nope", locale: 5, words: [1, 2], command: { args: "x", mode: "?" } })
    expect(options.engine).toBe("auto")
    expect(options.locale).toBe("en-US")
    expect(options.words).toEqual(DEFAULT_WORDS)
    expect(options.command.args).toEqual([])
  })

  test("keeps valid values", () => {
    const options = resolveOptions({
      engine: "openai",
      words: ["Terraform"],
      openai: { baseURL: "http://localhost:8080/v1", model: "large-v3", recorder: ["rec", "{file}"] },
      command: { args: ["whisper-stream"], mode: "replace" },
    })
    expect(options.engine).toBe("openai")
    expect(options.words).toEqual(["Terraform"])
    expect(options.openai.model).toBe("large-v3")
    expect(options.openai.recorder).toEqual(["rec", "{file}"])
    expect(options.command.mode).toBe("replace")
  })
})

describe("pickEngine", () => {
  test("explicit engine reports why it can't run", () => {
    const result = pickEngine(resolveOptions({ engine: "command" }))
    expect("error" in result && result.error).toContain("command.args")
  })

  test("auto prefers a configured command over openai", () => {
    const result = pickEngine(resolveOptions({ command: { args: ["cat"] } }))
    const name = "engine" in result ? result.engine.name : result.error
    expect(name).toBe(process.platform === "darwin" ? "apple" : "command")
  })
})

describe("defaultRecorder", () => {
  const only = (names: string[]) => (bin: string) => names.includes(bin)
  test("macOS uses ffmpeg avfoundation", () => {
    expect(defaultRecorder("darwin", only(["ffmpeg"]))?.slice(0, 5)).toEqual(["ffmpeg", "-loglevel", "error", "-f", "avfoundation"])
  })
  test("linux prefers arecord, then ffmpeg pulse, then sox", () => {
    expect(defaultRecorder("linux", only(["arecord", "ffmpeg"]))?.[0]).toBe("arecord")
    expect(defaultRecorder("linux", only(["ffmpeg"]))).toContain("pulse")
    expect(defaultRecorder("linux", only(["rec"]))?.[0]).toBe("rec")
  })
  test("windows needs explicit config", () => {
    expect(defaultRecorder("win32", only(["ffmpeg", "rec"]))).toBeUndefined()
  })
  test("every recorder writes to {file}", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(defaultRecorder(platform, () => true)).toContain("{file}")
    }
  })
})
