export type Rules = Record<string, string>

export const DEFAULT_WORDS = [
  "EKS", "Spark", "Kafka", "Grafana", "PromQL", "OTEL", "OpenTelemetry", "kubectl", "Kubernetes", "Helm",
  "Flux", "Crossplane", "Terraform", "Datadog", "Prometheus", "YAML", "JSON", "OpenCode", "namespace",
]

// Common mishearings of developer terms. Keys are case-insensitive regular expressions.
export const DEFAULT_RULES: Rules = {
  "\\bnames? space(s?)\\b": "namespace$1",
  "\\b(?:graffana|gravana|grafanna)\\b": "Grafana",
  "\\b(?:yammo|yamel|yammel|yam l)\\b": "YAML",
  "\\bcube ?(?:ctl|cuddle|control)\\b": "kubectl",
  "\\b(?:jason) (file|schema|object)\\b": "JSON $1",
  "\\b(?:x|ex|eks)[ -](\\d+)\\b": "eks-$1",
  "\\bstate full set(s?)\\b": "StatefulSet$1",
}

export function compile(rules: Rules) {
  return Object.entries(rules).map((entry) => ({ pattern: new RegExp(entry[0], "gi"), to: entry[1] }))
}

/** Removes engine annotations like [BLANK_AUDIO] or (music) and normalizes whitespace. */
export function clean(text: string) {
  return text
    .replace(/\[[A-Z_ ]+\]|\((?:music|silence|inaudible|blank_audio)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim()
}

export function correct(text: string, rules: ReturnType<typeof compile>) {
  return rules.reduce((result, rule) => result.replace(rule.pattern, rule.to), clean(text))
}

/** Space to put before dictated text so it doesn't run into the word before the cursor. */
export function lead(before: string) {
  if (!before || /\s$/.test(before)) return ""
  return " "
}
