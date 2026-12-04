"""End-to-end tests: drive the real OpenCode TUI in a pseudo-terminal and read the rendered screen.

Speech comes from macOS `say` through the speakers into the microphone, so this runs on a Mac with
audio output and mic permission for the terminal. Run:

    uv run --with pyte test/e2e/tui_e2e.py [--runs 5] [--send] [--only esc,cancel]
"""

import argparse
import fcntl
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time

import pyte

COLS, ROWS = 140, 40
PHRASE = "list the failing pods in the spark namespace"
EXPECT = ["failing", "pods", "namespace"]


class Tui:
    def __init__(self, cwd, env_extra=None):
        self.screen = pyte.Screen(COLS, ROWS)
        self.stream = pyte.ByteStream(self.screen)
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(os.environ.get("OPENCODE_CMD_CWD", cwd))
            os.environ.update({"TERM": "xterm-256color", "COLUMNS": str(COLS), "LINES": str(ROWS)})
            os.environ.update(env_extra or {})
            command = [part.replace("{cwd}", cwd) for part in os.environ.get("OPENCODE_CMD", "opencode").split()]
            os.execvp(command[0], command)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        os.set_blocking(self.fd, False)

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            ready, _, _ = select.select([self.fd], [], [], 0.05)
            if not ready:
                continue
            try:
                self.stream.feed(os.read(self.fd, 65536))
            except BlockingIOError:
                continue
            except OSError:
                return

    def text(self):
        return "\n".join(line.rstrip() for line in self.screen.display)

    def wait_for(self, check, timeout):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.1)
            if check(self.text()):
                return True
        return False

    def type(self, text, delay=0.03):
        for ch in text:
            os.write(self.fd, ch.encode())
            self.pump(delay)

    def key(self, raw):
        os.write(self.fd, raw)

    def close(self):
        # The child is a session leader (pty.fork), so this also stops anything it spawned.
        try:
            os.killpg(self.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            os.waitpid(self.pid, 0)
        except OSError:
            pass
        os.close(self.fd)


def indicator(screen):
    return any(line.lstrip().startswith(("●", "◌")) for line in screen.splitlines())


def status_line(screen):
    return next((line for line in screen.splitlines() if line.lstrip().startswith("●")), "")


def start(cwd, env=None):
    tui = Tui(cwd, env)
    ok = tui.wait_for(lambda s: "Build" in s or "Ask" in s or "Plan" in s, 25)
    tui.pump(1.5)
    return tui, ok


def dictate(tui, use_slash=True):
    if use_slash:
        tui.type("/voice")
        tui.pump(0.4)
        tui.key(b"\r")
    else:
        tui.key(b"\x18")
        tui.pump(0.1)
        tui.key(b"v")
    if not tui.wait_for(lambda s: "● 0:" in s, 10):
        return "no listening indicator"
    say = subprocess.Popen(["say", PHRASE])
    saw_live = False
    while say.poll() is None:
        tui.pump(0.1)
        if "failing" in status_line(tui.text()) or "pods" in status_line(tui.text()):
            saw_live = True
    tui.wait_for(lambda s: "namespace" in s, 4)
    return "ok" if saw_live else "no live words while speaking"


def scenario_esc(cwd):
    tui, ok = start(cwd)
    try:
        if not ok:
            return "tui did not start"
        result = dictate(tui)
        if result != "ok":
            return result
        tui.key(b"\x1b")
        if not tui.wait_for(lambda s: not indicator(s), 6):
            return "indicator still visible after esc"
        screen = tui.text()
        missing = [word for word in EXPECT if word not in screen]
        if missing:
            return f"prompt missing {missing}"
        return "ok"
    finally:
        tui.close()


def scenario_cancel(cwd):
    tui, ok = start(cwd)
    try:
        if not ok:
            return "tui did not start"
        result = dictate(tui)
        if result != "ok":
            return result
        tui.key(b"\x03")
        if not tui.wait_for(lambda s: not indicator(s), 6):
            return "indicator still visible after ctrl+c"
        tui.pump(0.5)
        if "failing" in tui.text():
            return "cancelled text still on screen"
        return "ok"
    finally:
        tui.close()


def scenario_draft(cwd):
    tui, ok = start(cwd)
    try:
        if not ok:
            return "tui did not start"
        tui.type("please")
        result = dictate(tui, use_slash=False)
        if result != "ok":
            return result
        tui.key(b"\x1b")
        if not tui.wait_for(lambda s: not indicator(s), 6):
            return "indicator still visible after esc"
        if "please list the failing" not in tui.text().lower():
            return "dictation not appended after draft with a space"
        return "ok"
    finally:
        tui.close()


def scenario_toggle(cwd):
    tui, ok = start(cwd)
    try:
        if not ok:
            return "tui did not start"
        result = dictate(tui, use_slash=False)
        if result != "ok":
            return result
        tui.key(b"\x18")
        tui.pump(0.1)
        tui.key(b"v")
        if not tui.wait_for(lambda s: not indicator(s), 6):
            return "second ctrl+x v did not stop"
        if "namespace" not in tui.text():
            return "text missing after toggle stop"
        return "ok"
    finally:
        tui.close()


def scenario_send(cwd):
    tui, ok = start(cwd)
    try:
        if not ok:
            return "tui did not start"
        tui.type("/voice")
        tui.pump(0.4)
        tui.key(b"\r")
        if not tui.wait_for(lambda s: "● 0:" in s, 10):
            return "no listening indicator"
        subprocess.run(["say", "reply with only the word pineapple"])
        tui.pump(1.5)
        tui.key(b"\r")
        if not tui.wait_for(lambda s: s.lower().count("pineapple") >= 2, 60):
            return "no reply containing pineapple"
        return "ok"
    finally:
        tui.close()


def scenario_inline(cwd):
    plugin = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    config = '{"plugins":[{"package":"%s","options":{"inline":true}}]}' % plugin
    tui, ok = start(cwd, {"OPENCODE_CLI_CONFIG_CONTENT": config})
    try:
        if not ok:
            return "tui did not start"
        tui.type("/voice")
        tui.pump(0.4)
        tui.key(b"\r")
        if not tui.wait_for(lambda s: "● 0:" in s, 10):
            return "no listening indicator"
        say = subprocess.Popen(["say", PHRASE])
        in_prompt = False
        while say.poll() is None:
            tui.pump(0.1)
            prompt_lines = [line for line in tui.text().splitlines() if "┃" in line]
            if any("failing" in line or "pods" in line for line in prompt_lines):
                in_prompt = True
        if not in_prompt:
            return "words did not stream into the prompt"
        tui.key(b"\x1b")
        if not tui.wait_for(lambda s: not indicator(s), 6):
            return "indicator still visible after esc"
        if "namespace" not in tui.text():
            return "final text missing"
        return "ok"
    finally:
        tui.close()


def scenario_api(cwd):
    """With a host that has ui.prompt, the final text goes through the public API."""
    plugin = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    config = '{"plugins":[{"package":"%s","options":{"debug":true}}]}' % plugin
    tui, ok = start(cwd, {"OPENCODE_CLI_CONFIG_CONTENT": config})
    try:
        if not ok:
            return "tui did not start"
        result = dictate(tui)
        if result != "ok":
            return result
        tui.key(b"\x1b")
        if not tui.wait_for(lambda s: "inserted via" in s, 8):
            return "no debug toast"
        if "inserted via ui.prompt: true" not in tui.text():
            return "did not use ui.prompt"
        return "ok" if "namespace" in tui.text() else "final text missing"
    finally:
        tui.close()


SCENARIOS = {
    "esc": scenario_esc,
    "cancel": scenario_cancel,
    "draft": scenario_draft,
    "toggle": scenario_toggle,
    "inline": scenario_inline,
    "api": scenario_api,
    "send": scenario_send,
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=int, default=1)
    parser.add_argument("--send", action="store_true", help="also run the Enter-to-send scenario (calls the model)")
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    names = [name for name in SCENARIOS if name not in ("send", "api") or (name == "send" and args.send)]
    if args.only:
        names = [name for name in args.only.split(",") if name in SCENARIOS]
    failures = 0
    with tempfile.TemporaryDirectory() as cwd:
        for name in names:
            results = []
            for _ in range(args.runs):
                started = time.time()
                results.append((SCENARIOS[name](cwd), time.time() - started))
            passed = sum(1 for result in results if result[0] == "ok")
            failures += len(results) - passed
            detail = "; ".join(sorted({result[0] for result in results if result[0] != "ok"}))
            print(f"{name:8} {passed}/{len(results)} passed  avg {sum(r[1] for r in results) / len(results):.1f}s  {detail}", flush=True)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
