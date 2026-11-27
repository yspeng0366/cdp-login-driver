# cdp-login-driver

A deterministic login driver for a remote headless Chromium, driven
over the Chrome DevTools Protocol (CDP). No LLM in the loop, no
dependencies, Node 22+ only (built-in WebSocket, fetch, fs).

This repository is only the shell: the driver, its config shape and
the pure helpers. No accounts, no credentials, no real login URLs.

## Where the idea comes from

Sometimes the browser you need is not the one on your machine: it
runs on a cloud box, a VM or a container, started with
`--remote-debugging-port=9222`, and you cannot see its screen. The
login still needs a human-shaped flow — open the page, type an
identifier, wait for a one-time code, type it, maybe do it twice
(email code, then authenticator code) — and the codes arrive in a
mailbox the driver should never touch.

The shape that actually worked, distilled from driving such a login
for real:

- **Poll code files, never read the mailbox.** Whoever owns the
  mailbox drops each code into a file (`/tmp/...`); the driver only
  polls the file and ignores a stale value. Mailbox credentials never
  enter this program, and the driver stays a login driver instead of
  becoming a mail client.
- **Real input events, not JavaScript clicks.** Login pages
  increasingly listen to real events, so the driver dispatches real
  mouse and key events through CDP `Input.*`, clicks before typing,
  selects all (Ctrl+A) and types with `Input.insertText`. That also
  works in React-controlled inputs, where setting `.value` directly
  is silently ignored.
- **Stage gates in the log.** Each stage logs `GATE<n> OK`,
  `WAITING_CODE`, `RETRY_CODE` or `FAIL <stage>` with a timestamp,
  so a run can be diagnosed from the log alone. Codes and identifiers
  are scrubbed from every log line before it is written.
- **Three tries per code, then stop.** A wrong code is retried at
  most twice; a missing code times out instead of hanging forever.

## Architecture

```
config.example.yaml   login URL, CDP endpoint, stages (examples only)
src/driver.mjs        the driver: CDP client + staged login flow
src/pure.mjs          pure helpers: button/input picking, code
                      normalising, log redaction, config parsing
test/pure.test.mjs    node:test tests for every pure helper
```

Flow: `load config -> find page target on CDP -> navigate ->
type identifier -> verify it landed -> for each stage: wait for the
marker -> poll the code file -> type it -> submit -> verify the
marker is gone -> log FINAL url -> keep the session alive`.

## Config

Copy `config.example.yaml` to `config.yaml` and fill in your own
values. Never commit a real identifier or a real code file. See the
example file for the shape: one `stages:` entry per one-time code,
each with the page marker that says "this stage wants a code"
(`wait_for`), the file to poll (`code_file`), and the button texts
that submit it.

Run it with:

```
node src/driver.mjs [--config config.yaml]
```

## Lessons baked into the interfaces

- `pickButton()` / `pickInput()` decide from plain element
  descriptors (`{ text, disabled, visible }`), never from the DOM.
  That is what makes them unit-testable without a browser.
- `redactForLog()` scrubs digit runs of 4+ and email-shaped text
  before anything is written, so a code can never leak into a log
  you later paste somewhere.
- `waitCode()` takes the previous code and only accepts a *new*
  value, so a stale file from yesterday's login can never replay.
- `parseConfig()` is a strict subset parser: a line it does not
  understand raises instead of silently mis-configuring a login.

## What makes this different

Tools that drive Chrome over CDP usually do one of two things:
control a *local* browser from another OS layer (for example
controlling Windows Chrome from WSL2), or hand the whole browser to
an LLM agent that decides what to click next. This is neither: it is
a deterministic, login-only driver for a *remote* browser, with the
code channel deliberately kept outside the program. No model decides
anything at login time, and there is nothing to prompt-inject.

## License

MIT (see LICENSE)
