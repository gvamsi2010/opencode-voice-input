import { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import type { Recording, Status } from "./engine"
import { pickEngine, resolveOptions } from "./engines"
import { compile, correct, DEFAULT_RULES, lead, type Rules } from "./text"

type Phase = "idle" | Status
type Finish = "send" | "edit" | "cancel"

/** The proposed public prompt API (anomalyco/opencode#51209). Used when the host provides it. */
type PromptApi = {
  text(): string | undefined
  insert(text: string): boolean
  focus(): boolean
}

/** The focused prompt textarea. Not a public API; only used when ui.prompt is missing or inline mode is on. */
type TextArea = {
  plainText: string
  cursorOffset: number
  isDestroyed?: boolean
  insertText(text: string): void
  setSelection?(start: number, end: number): void
  focus?(): void
}

export default Plugin.define({
  id: "voice-input",
  setup(context) {
    const raw = (context.options ?? {}) as Record<string, unknown>
    const options = resolveOptions(raw)
    const inline = raw.inline === true
    const debug = raw.debug === true
    const rules = compile({ ...DEFAULT_RULES, ...((raw.replacements as Rules | undefined) ?? {}) })

    const [phase, setPhase] = createSignal<Phase>("idle")
    const [preview, setPreview] = createSignal("")
    const [seconds, setSeconds] = createSignal(0)

    let recording: Recording | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    let ending = false
    // Inline mode bookkeeping: where dictation started and what we've written so far.
    let area: TextArea | undefined
    let start = 0
    let shown = ""
    let spacer = ""

    const toast = (message: string, variant: "info" | "success" | "warning" | "error" = "info", duration = 3000) =>
      context.ui.toast.show({ title: "Voice", message, variant, duration })

    const promptApi = () => (context.ui as unknown as { prompt?: PromptApi }).prompt

    const focusedArea = (): TextArea | undefined => {
      const renderable = (context.renderer as unknown as { currentFocusedRenderable?: TextArea }).currentFocusedRenderable
      if (!renderable || typeof renderable.insertText !== "function" || renderable.isDestroyed) return undefined
      return renderable
    }

    const width = (text: string) => {
      const bun = (globalThis as { Bun?: { stringWidth(text: string): number } }).Bun
      return bun ? bun.stringWidth(text) : text.length
    }

    const writeInline = (text: string) => {
      if (!area || area.isDestroyed) area = focusedArea()
      if (!area) return
      if (!shown && !spacer) {
        start = area.cursorOffset
        spacer = lead(area.plainText.slice(0, start))
      }
      const next = text ? spacer + text : ""
      if (next === shown) return
      if (shown && area.setSelection) area.setSelection(start, start + width(shown))
      if (!shown) area.cursorOffset = start
      area.insertText(next)
      shown = next
    }

    const insertFinal = (text: string) => {
      if (!text) return true
      if (inline && area && !area.isDestroyed) {
        writeInline(text)
        return true
      }
      const api = promptApi()
      if (api) {
        // The public API inserts at the cursor but doesn't expose it; read the text before the cursor when we can.
        const target = focusedArea()
        const before = target ? target.plainText.slice(0, target.cursorOffset) : (api.text() ?? "")
        const inserted = api.insert(lead(before) + text)
        api.focus()
        if (debug) toast(`inserted via ui.prompt: ${inserted}`)
        if (inserted) return true
      }
      const target = focusedArea()
      if (!target) return false
      target.insertText(lead(target.plainText.slice(0, target.cursorOffset)) + text)
      if (debug) toast("inserted via focused renderable")
      return true
    }

    const reset = () => {
      if (timer) clearInterval(timer)
      timer = undefined
      recording = undefined
      area = undefined
      shown = ""
      spacer = ""
      setPreview("")
      setSeconds(0)
      setPhase("idle")
    }

    const begin = () => {
      if (recording) return
      const picked = pickEngine(options)
      if ("error" in picked) return toast(picked.error, "error", 10000)
      area = inline ? focusedArea() : undefined
      setPhase("starting")
      recording = picked.engine.start({
        text(value) {
          const text = correct(value, rules)
          setPreview(text)
          if (inline) writeInline(text)
        },
        status(value) {
          setPhase(value)
          if (value !== "listening" || timer) return
          timer = setInterval(() => setSeconds(seconds() + 1), 1000)
        },
        error(message) {
          toast(message, "error", 8000)
          if (recording && !ending) void finish("cancel")
        },
      })
    }

    const finish = async (mode: Finish) => {
      const active = recording
      if (!active || ending) return
      ending = true
      try {
        if (mode === "cancel" || phase() === "starting") {
          active.cancel()
          if (inline) writeInline("")
          return
        }
        setPhase("transcribing")
        const text = correct(await active.stop(), rules)
        if (!insertFinal(text)) {
          toast(`Couldn't reach the prompt. You said: ${text}`, "warning", 10000)
          return
        }
        if (mode === "send" && text) context.keymap.dispatch("prompt.submit")
      } catch (error) {
        toast(`Voice input failed: ${error instanceof Error ? error.message : String(error)}`, "error", 8000)
      } finally {
        ending = false
        reset()
      }
    }

    const listening = () => phase() !== "idle"
    const clock = () => `${Math.floor(seconds() / 60)}:${String(seconds() % 60).padStart(2, "0")}`
    const tail = (text: string, max: number) => (text.length > max ? "…" + text.slice(text.length - max + 1) : text)

    context.ui.slot({
      prepend: "prompt.footer",
      render: () => {
        const dimensions = useTerminalDimensions()
        const room = () => Math.max(20, Math.floor(dimensions().width * 0.6) - 12)
        return (
          <Show when={listening()}>
            <box flexDirection="row" gap={1} flexGrow={4} flexShrink={0} minWidth={0}>
              <text fg={context.theme.text.feedback.error.base} flexShrink={0} wrapMode="none">
                {phase() === "listening" ? `● ${clock()}` : phase() === "transcribing" ? "◌ transcribing" : "◌ starting"}
              </text>
              <Show
                when={!inline && preview()}
                fallback={
                  <text fg={context.theme.text.muted} flexShrink={1} wrapMode="none">
                    enter send · esc edit · ctrl+c cancel
                  </text>
                }
              >
                <text fg={context.theme.text.base} flexShrink={1} wrapMode="none">
                  {tail(preview(), room())}
                </text>
              </Show>
            </box>
          </Show>
        )
      },
    })

    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      commands: [
        {
          id: "voice.toggle",
          title: "Voice input",
          group: "Prompt",
          bind: "<leader>v",
          palette: true,
          slash: { name: "voice" },
          run: () => {
            if (recording) return void finish("edit")
            begin()
          },
        },
        {
          id: "voice.send",
          title: "Voice: stop and send",
          group: "Prompt",
          bind: "return",
          run: () => {
            if (!recording) return false
            void finish("send")
          },
        },
        {
          id: "voice.edit",
          title: "Voice: stop and edit",
          group: "Prompt",
          bind: "escape",
          run: () => {
            if (!recording) return false
            void finish("edit")
          },
        },
        {
          id: "voice.cancel",
          title: "Voice: cancel",
          group: "Prompt",
          bind: "ctrl+c",
          run: () => {
            if (!recording) return false
            void finish("cancel")
          },
        },
      ],
      bindings: listening() ? ["voice.toggle", "voice.send", "voice.edit", "voice.cancel"] : ["voice.toggle"],
    }))

    return () => {
      recording?.cancel()
      if (timer) clearInterval(timer)
    }
  },
})
