// Accuracy benchmark for the apple engine. Speech is synthesized with `say`, so no microphone is needed.
// Run: bun test/accuracy.ts   (macOS 26+, helper built with `bun run build:macos`)
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compile, correct, DEFAULT_RULES, DEFAULT_WORDS } from "../src/text"

const helper = join(import.meta.dir, "..", "native", "macos", "voice-stream")
const rules = compile(DEFAULT_RULES)

const phrases = [
  "list all the pods in the spark namespace",
  "why is the driver pod stuck in pending state",
  "show me the kafka consumer lag for the last hour",
  "create a grafana dashboard for executor memory usage",
  "check the helm release status and roll back if it failed",
  "write a python script that reads a yaml file and prints the keys",
  "add a unit test for the parse config function",
  "what is the difference between a deployment and a statefulset",
  "refactor this function to return early instead of nesting",
  "explain why the build fails on linux but not on mac",
]

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)

function wordErrorRate(reference: string, hypothesis: string) {
  const ref = words(reference)
  const hyp = words(hypothesis)
  const row = Array.from({ length: hyp.length + 1 }, (_, index) => index)
  for (let i = 1; i <= ref.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= hyp.length; j++) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (ref[i - 1] === hyp[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[hyp.length] / Math.max(1, ref.length)
}

function transcribe(file: string) {
  const started = performance.now()
  const run = spawnSync(helper, ["--locale", "en-US", "--words", DEFAULT_WORDS.join(","), "--file", file], { encoding: "utf8" })
  const lines = run.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  const final = lines.findLast((line) => line.final === true)
  return { raw: final?.text ?? "", partials: lines.filter((line) => "text" in line).length, ms: performance.now() - started }
}

const dir = mkdtempSync(join(tmpdir(), "voice-accuracy-"))
let rawTotal = 0
let fixedTotal = 0
console.log("raw   fixed  partials   ms   transcript (after corrections)")
for (const [index, phrase] of phrases.entries()) {
  const file = join(dir, `${index}.aiff`)
  spawnSync("say", ["-o", file, phrase])
  const result = transcribe(file)
  const fixed = correct(result.raw, rules)
  const raw = wordErrorRate(phrase, result.raw)
  const corrected = wordErrorRate(phrase, fixed)
  rawTotal += raw
  fixedTotal += corrected
  console.log(
    `${(raw * 100).toFixed(0).padStart(3)}%  ${(corrected * 100).toFixed(0).padStart(4)}%  ${String(result.partials).padStart(8)}  ${result.ms.toFixed(0).padStart(4)}  ${fixed}`,
  )
}
const silence = join(dir, "silence.aiff")
spawnSync("say", ["-o", silence, "[[slnc 2000]]"])
const quiet = transcribe(silence).raw
rmSync(dir, { recursive: true, force: true })

const rawAverage = rawTotal / phrases.length
const fixedAverage = fixedTotal / phrases.length
console.log(`\naverage word error rate: raw ${(rawAverage * 100).toFixed(1)}%, after corrections ${(fixedAverage * 100).toFixed(1)}%`)
console.log(`silence: ${JSON.stringify(quiet)}`)
process.exit(fixedAverage <= 0.1 && quiet === "" ? 0 : 1)
