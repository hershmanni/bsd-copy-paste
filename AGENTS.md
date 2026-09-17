# BSD Grade Sync agent instructions

## Project context

- This repository is a Manifest V3 Chrome extension written in plain HTML, CSS, and JavaScript. Keep it compatible with the `minimum_chrome_version` in `manifest.json`.
- Treat Canvas and Synergy content as sensitive educational data. Prefer demo, training, or synthetic data during development and browser testing. Never expose student or staff names, IDs, grades, cookies, tokens, or request headers in logs, screenshots, fixtures, or responses.
- The repository was formerly named `bsd-copy-paste`. The current code and tests are the source of truth; use `SCORE-CONVERSION-UPDATE-PLAN.md` and `MODERN-WEB-GUIDANCE-PLAN.md` only when their historical design context is relevant.

## Required guidance

- For every HTML, CSS, or client-side JavaScript task, use the `modern-web-guidance` skill before implementation. Search the locally installed corpus with an action-oriented query, retrieve the relevant guide, and cross-check the finished work against it. Use the local CLI specified by the skill; do not invoke `npx`, enable telemetry, or update the package unless the user asks.
- For every task involving the extension manifest, Chrome APIs, service worker, content scripts, popup, options page, side panel, browser permissions, or Chrome Web Store behavior, use the `chrome-extensions` skill and read the relevant referenced guidance before editing.
- When both skills apply, run the modern-web-guidance search first, then apply the Chrome Extensions guidance.

## Chrome DevTools MCP

- Use the `chrome-devtools` MCP for browser-facing implementation, debugging, and review when the affected behavior can be exercised in Chrome. Inspect the existing runtime state when useful, then validate the affected workflow after changes.
- For UI work, check the rendered DOM and accessibility tree, keyboard and focus behavior, relevant console errors, and a screenshot at an appropriate viewport. Inspect network activity or run performance traces when the task involves requests or responsiveness. For extension runtime work, also inspect the relevant extension page or service worker.
- Use only demo, training, or synthetic sessions by default. Do not connect to an authenticated production Canvas or Synergy session, paste grades, submit forms, or otherwise mutate production data without the user's explicit request.
- If the MCP is unavailable, state that browser verification was not performed and use the strongest applicable automated and static checks instead. Never claim browser validation that did not occur.

## Verification

- Run `node --test tests/*.test.js` after JavaScript, HTML, CSS, or manifest changes.
- Preserve unrelated user changes in the working tree.
