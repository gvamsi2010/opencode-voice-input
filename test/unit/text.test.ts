import { describe, expect, test } from "bun:test"
import { clean, compile, correct, DEFAULT_RULES, lead } from "../../src/text"

const rules = compile(DEFAULT_RULES)

describe("clean", () => {
  test("drops engine annotations and extra whitespace", () => {
    expect(clean("  [BLANK_AUDIO] hello   (music) world \n")).toBe("hello world")
  })
})

describe("correct", () => {
  const cases: Array<[string, string]> = [
    ["List all the pods in the spark name space.", "List all the pods in the spark namespace."],
    ["check both name spaces", "check both namespaces"],
    ["pods in the stark names space.", "pods in the stark namespace."],
    ["create a graffana dashboard", "create a Grafana dashboard"],
    ["Create a Gravana dashboard", "Create a Grafana dashboard"],
    ["reads a Yammo file", "reads a YAML file"],
    ["run cube control get pods", "run kubectl get pods"],
    ["logs on cluster X 23", "logs on cluster eks-23"],
    ["scale the state full set", "scale the StatefulSet"],
  ]
  for (const item of cases) test(item[0], () => expect(correct(item[0], rules)).toBe(item[1]))

  test("leaves ordinary words alone", () => {
    const text = "Explain the exit code and the next step."
    expect(correct(text, rules)).toBe(text)
  })

  test("user rules extend the defaults", () => {
    const custom = compile({ ...DEFAULT_RULES, "\\bopen code\\b": "OpenCode" })
    expect(correct("ask open code about the name space", custom)).toBe("ask OpenCode about the namespace")
  })
})

describe("lead", () => {
  test("adds a space only after a word", () => {
    expect(lead("")).toBe("")
    expect(lead("fix this ")).toBe("")
    expect(lead("fix this")).toBe(" ")
    expect(lead("line one\n")).toBe("")
  })
})
