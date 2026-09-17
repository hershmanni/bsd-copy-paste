# BSD Grade Sync: Modern Web Guidance Implementation Plan

Status: draft for contrary review; planning only.
Branch: `migration`.
Date: 2026-09-04.

## Objective

Apply the useful parts of the modern-web-guidance and Chrome Extensions guidance to BSD Grade Sync without changing score-conversion behavior or introducing fashionable APIs that do not solve a demonstrated problem. The work should improve:

1. keyboard and assistive-technology behavior in the score table and Settings;
2. semantic HTML across extension pages;
3. handling, retention transparency, and deletion of locally cached student data;
4. explicit Chrome compatibility decisions; and
5. regression coverage for those guarantees.

## Scope boundaries

- Preserve every score-conversion rule, boundary, matching rule, preview result, and paste result.
- Preserve rule and threshold drag ordering, including their existing keyboard alternatives.
- Preserve the side-panel, Canvas popup, context-menu, and embedded Synergy workflows.
- Add no runtime dependency, polyfill package, remote script, analytics, or new permission.
- Do not convert the application away from jQuery as part of this work.
- Do not broadly rewrite Promise chains, storage architecture, CSS, or legacy popup code unless a touched path requires it.
- Do not add container queries, `content-visibility`, `scheduler.yield()`, Invoker Commands, or popover-based toasts without satisfying the measurement gates below.
- Choose the eventual release version during implementation; do not assume a version number in this plan.

## Compatibility policy

Document and implement against Chrome 114 or newer because the extension's primary interface already depends on `chrome.sidePanel`, introduced in Chrome 114.

- Native `<dialog>` and `showModal()` are safe within that floor.
- Use `closedby="any"` as progressive enhancement. Feature-detect `closedBy` on `HTMLDialogElement.prototype` and retain a small local backdrop-click fallback for Chrome 114-133.
- Use `:user-invalid` where supported. Feature-detect it and provide a local interacted-field class fallback for Chrome 114-118.
- Do not adopt declarative `command`/`commandfor`: it requires Chrome 135 and a bundled fallback, while the existing click handlers are small and clear. Loading a CDN polyfill would also conflict with extension CSP and the no-remote-code requirement.
- Keep the existing viewport media queries as the safe layout baseline. The current components are not reused in multiple container contexts, so container queries do not yet buy enough to justify a rewrite.

## Current-state findings that drive the work

- `sidepanel.html` implements the score table as a fixed `<div role="dialog">` with hand-written backdrop and Escape handlers. It does not get the browser's modal focus trap, background inertness, or reliable focus return.
- The score-table search input has a placeholder but no persistent programmatic label.
- `sidepanel.html`, `popup.html`, and `popup_info.html` lack `lang="en"` and viewport metadata. The two popup pages also begin their heading hierarchy at `h2`/`h3`.
- Settings validation writes one schema error into a rule-level live region. The affected input is not programmatically linked to that message and does not receive `aria-invalid`.
- Dynamic Settings labels are visually adjacent to controls but usually rely on separate `aria-label` attributes instead of explicit label/control association.
- `scripts/popup.js` stores each raw Canvas submission again as `full_object`, even though only a small set of fields is used downstream.
- Executable logs in `scripts/popup.js` and `scripts/background.js` print student arrays, submission arrays, individual student records, names/IDs, and request URLs. `scripts/synergy.js` also includes student IDs in an injection failure message.
- The existing popup's Clear Data action calls `chrome.storage.local.clear()` and removes context menus, but its wording does not explain scope, Settings does not expose the control, and the side panel does not treat every course-cache key as a refresh trigger.
- Score-table rendering already builds one HTML string and performs one table-body insertion. No current evidence justifies asynchronous batching or rendering containment.

## Implementation sequence

### 1. Add semantic document foundations

Files:

- `sidepanel.html`
- `popup.html`
- `popup_info.html`
- `tests/privacy-and-accessibility.test.js` (new)

Changes:

1. Add `lang="en"` to each root `<html>` element.
2. Add `<meta name="viewport" content="width=device-width, initial-scale=1">` to each `<head>`.
3. Add a missing UTF-8 `<meta charset="utf-8">` to `popup.html` and remove the ineffective `charset` attribute from its stylesheet link.
4. Promote the principal popup headings to one `h1` per document without changing visible copy or layout.
5. Add static regression checks covering language, viewport, character encoding, and one principal `h1` on every extension HTML page. `options.html` should remain unchanged here because it already satisfies these document-level requirements.

### 2. Replace the hand-built score-table modal with native `<dialog>`

Files:

- `sidepanel.html`
- `styles/sidepanel.css`
- `scripts/sidepanel.js`
- `tests/privacy-and-accessibility.test.js`
- `tests/integration-wiring.test.js`

Markup changes:

1. Change `#bsd-score-table-modal` to a `<dialog closedby="any" aria-labelledby="bsd-score-table-title">`.
2. Remove the separate `.bsd-score-table-backdrop`, `role="dialog"`, `aria-modal`, manual `aria-hidden`, and initial `bsd-hidden` state. Closed `<dialog>` supplies the hidden state; `showModal()` supplies modal semantics.
3. Retain `.bsd-score-table-dialog` as the internal layout container so the visual design and table sizing can remain stable.
4. Change the visible dialog title to an `h2` while retaining its current ID for `aria-labelledby`.
5. Add a visually hidden `<label for="bsd-score-table-search">Filter score table</label>`. Keep the detailed placeholder as a usage hint, not as the accessible name.
6. Connect the table to its explanatory note with `aria-describedby`, and give the changing result count appropriate status semantics only if screen-reader testing shows it is useful without becoming noisy on every keystroke.

Style changes:

1. Restyle `.bsd-score-table-modal` for the native dialog box: remove full-screen flex-overlay positioning, reset the user-agent border/background/padding, and constrain its maximum inline/block size.
2. Move the dim/blur treatment to `.bsd-score-table-modal::backdrop`.
3. Delete `.bsd-score-table-backdrop` rules.
4. Retain the inner dialog's existing dark surface, scrolling table region, sticky headers, and narrow-width sizing.
5. Add one reusable visually-hidden utility local to the side-panel stylesheet.
6. Check that native dialog margins and the existing 400px/780px media queries cannot push the close button or table outside the panel viewport.

Behavior changes:

1. Split state cleanup from dismissal so all close paths use one `close` event handler.
2. Replace class/`aria-hidden` open-state checks with the native `dialog.open` property.
3. When opening, capture `document.activeElement` as the return-focus target, initialize state, render the table, call `showModal()`, and focus the search field without a timer.
4. Make the Close button call `dialog.close()`.
5. Let the native `cancel` behavior handle Escape; remove the document-wide Escape listener.
6. On `close`, increment the preview request ID, clear score-table state, and return focus to the captured opener when it is still connected and focusable. This preserves the existing protection against a late async preview response updating a closed dialog.
7. For browsers without `HTMLDialogElement.prototype.closedBy`, listen for clicks whose target is the dialog and verify that the pointer is outside the dialog content rectangle before closing. Do not add this fallback on browsers with native `closedby` support.
8. Guard against repeated open requests by checking `dialog.open` before `showModal()`.

Regression tests:

- Assert the native dialog, `closedby`, accessible name, explicit search label, and described table are present.
- Assert the obsolete backdrop element, `role="dialog"`, manual `aria-hidden`, and document Escape handler are absent.
- Assert side-panel code uses `showModal()`, `close()`, the `close` event, an opener reference, and feature detection for `closedBy`.
- Retain all score-table/Synergy Score wiring assertions already in `tests/integration-wiring.test.js`.

Manual checks:

- Open the score table from several mapper cards; focus starts in Search.
- Tab and Shift+Tab remain inside the modal.
- Escape, Close, and backdrop click all dismiss it exactly once.
- Focus returns to the specific Show Scores button that opened it.
- Close while the Synergy comparison request is still pending; its response must not reopen or repopulate the dialog.
- Verify scrolling, sticky headers, sorting, filtering, narrow side-panel layout, and links to SpeedGrader.

### 3. Make Settings validation field-specific and interaction-aware

Files:

- `options.html`
- `scripts/options.js`
- `styles/options.css`
- `scripts/score-conversion.js`
- `tests/score-conversion.test.js`
- `tests/privacy-and-accessibility.test.js`

Engine changes:

1. Extend validation failures from `scripts/score-conversion.js` with additive structured metadata such as `path` and a stable `code`, while retaining the existing human-readable `error` property for all current consumers.
2. Point threshold-order failures at the first offending boundary rather than only at the containing bands array.
3. Do not change normalization, schema versions, matching, conversion, or default values.
4. Add unit tests proving malformed labels, match text, rescale endpoints, threshold bounds, band outputs, and otherwise outputs return the expected path while preserving the existing error text contract.

Markup/rendering changes:

1. Wrap the editable Settings controls in a real form and change Save to a submit button; keep Add, Reset, Delete, reorder, and Back controls as `type="button"`.
2. Give every generated rule and threshold control a unique deterministic ID. Associate its visible `<label for>` with that ID instead of using `aria-label` as a substitute for visible-label association.
3. Add native constraints where they match the schema: `required`, `maxlength`, numeric `min`/`max`, integer `step`, and text-output length/pattern constraints. Continue using the score engine for cross-field, reserved-token, storage-size, and shadowing checks.
4. Render a dedicated error element for each editable field. Link it with `aria-errormessage`; use `aria-describedby` as a compatibility supplement only where testing demonstrates it is needed.
5. Keep `#rules-warning` for configuration-wide errors and non-blocking shadow warnings. Do not repeat the same field error simultaneously in the card, warning banner, preview, and save status.

Interaction changes:

1. Continue computing the unsaved preview as the user edits, but do not visually mark untouched controls invalid.
2. On blur, and on later input after an error is exposed, synchronize visual invalid state with `aria-invalid`.
3. Use `:user-invalid` on Chrome 119+; feature-detect it and use an interaction-tracking class fallback on Chrome 114-118. The fallback should be a small local utility, not a dependency.
4. On form submission, run native constraint validation and the shared schema validator. Focus and scroll the first invalid control into view, announce one concise summary in `#status`, and keep the detailed message linked to the control.
5. Clear a field's message and `aria-invalid` as soon as it becomes valid. Preserve unsaved edits and do not rebuild/reorder cards merely to display errors.
6. Remove `aria-live` from each rule-level error container to prevent double announcements; retain the existing polite live region for save status and the rule preview.
7. Preserve keyboard threshold reordering and Up/Down rule buttons. After a reorder, revalidate paths/IDs and keep focus on the moved handle.

Style changes:

- Add invalid borders/background plus text/icon treatment so invalidity is not communicated by color alone.
- Style field errors with reserved space only when that avoids distracting layout jumps; do not leave dozens of empty live regions in the accessibility tree.
- Preserve the existing 720px responsive fallback and drag placeholders.

Manual checks:

- Exercise every conversion type with blank, malformed, boundary-order, duplicate-ID, reserved-token, and over-limit configurations.
- Confirm no error appears merely from focusing an untouched required field.
- Confirm blur/save exposes the correct field, screen readers announce it once, correction clears it, and Save then succeeds.
- Reorder an invalid threshold using pointer and keyboard and verify the error follows the offending control.
- Confirm valid configurations serialize identically before and after this work.

### 4. Minimize student data and make local deletion understandable

Files:

- `scripts/popup.js`
- `scripts/background.js`
- `scripts/sidepanel.js`
- `scripts/synergy.js`
- `popup.html`
- `options.html`
- `scripts/options.js`
- `README.md`
- `tests/privacy-and-accessibility.test.js`

Data minimization:

1. Stop attaching the full Canvas API submission as `full_object` in `scripts/popup.js`. Copy only fields the application consumes: assignment/course/student identifiers, entered score, rubric points, missing/late/excused flags, grading period, attempt, and submitted/graded/posted timestamps.
2. Update the one `scripts/sidepanel.js` timestamp fallback that reads `submission.full_object.graded_at` to rely on the explicit compact field. Retain tolerant reading of old cached records for one release only if needed for upgrade compatibility; never write `full_object` again.
3. Keep the side panel's existing rubric-assessment compaction, which stores only criterion points.

Logging policy:

1. Remove executable object dumps of students, submissions, assignments, rubrics, and Canvas response bodies.
2. Remove names, student/Canvas/Synergy IDs, full request URLs, and serialized API records from routine and error logs. Remove commented PII dump examples so they are not casually re-enabled.
3. Retain operational counts, action names, generic state transitions, and sanitized error messages needed for support.
4. In Synergy injection failures, log the operation and row/column position without the student identifier.
5. Add conservative static tests for known unsafe patterns such as logging `students`, `submissions`, record objects, serialized Canvas records, or `full_object`. Do not ban all logging.

Deletion and transparency:

1. Add a “Local data and privacy” section to Settings explaining that score settings sync through Chrome while fetched course, student, grade, and mapping data is stored locally in the extension and is not sent to analytics or other third parties.
2. Add a “Clear local working data” button with confirmation copy that explicitly says it removes cached courses, student/grade data, saved mappings, and generated context menus from this browser, while retaining synchronized score-conversion settings.
3. Generalize the existing background clear-data message so both `popup.js` and `options.js` can request it. Keep the destructive work in the service worker: `chrome.storage.local.clear()` followed by `chrome.contextMenus.removeAll()`.
4. Rename the legacy popup button from “Clear Data” to “Clear local working data,” reuse the same confirmation and message path, and report success/failure visibly.
5. Expand the side-panel local-storage change listener to recognize removal of the per-course assignment, submission, sync, selected-course, and course-match keys. Close/invalidate an open score table, reload empty state, and show a clear status rather than leaving in-memory grades visible.
6. Document exactly what is local, what syncs, what clearing does, and that no analytics are used. Do not claim that Canvas or Synergy themselves retain no data.

Retention decision:

Keep persistent local course caches in this pass because cross-restart restoration is an intentional product feature and `chrome.storage.session` has a smaller quota. Do not invent an arbitrary expiration period. Revisit an automatic retention window separately if BSD policy requires one; the implementation above still gives users a clear deletion mechanism and removes unnecessary raw payload duplication/logging.

Manual checks:

- Inspect extension storage after a Canvas fetch: no `full_object` should be newly written.
- Confirm logs contain counts and actionable errors but no student names, IDs, score records, raw response bodies, or sensitive query URLs.
- Clear from Settings while the side panel is open; grade rows and course caches disappear, the score dialog closes, context menus are removed, and the empty-state UI appears.
- Confirm `roundUpFrom`, `missingPref`, and `scoreConversionConfig` remain in `chrome.storage.sync` and reload correctly.
- Confirm the legacy popup clear button produces the same result.

### 5. Measure before adding rendering optimizations

Files inspected if the gate is triggered:

- `scripts/sidepanel.js`
- `scripts/options.js`
- `styles/sidepanel.css`
- `styles/options.css`

Required measurement scenarios:

1. Render and filter a 200-student score table with all visible rubric columns.
2. Render the largest realistic assignment-card set.
3. Render/reorder the configured maximum of 25 rules with 20 thresholds each.
4. Record main-thread tasks while opening, filtering, sorting, and dragging. Treat repeated tasks over 50ms or visibly delayed input as the trigger for work.

If the gate is not met, make no performance code change.

If the gate is met:

- First reduce redundant layout reads, repeated event wiring, or unnecessary rerenders in the measured hot path.
- If CPU work still exceeds the budget, add a shared local yield helper that feature-detects `scheduler.yield()` and falls back to `setTimeout(0)`, then process only the proven hot loop in time-budgeted chunks.
- Batch content-script DOM writes with `requestAnimationFrame` if the measured problem occurs inside Synergy.
- Do not apply `content-visibility` to sortable/focusable rule lists or the score table without explicit keyboard, sticky-header, search, and drag testing; skipped content can create interaction and measurement surprises.
- Record before/after timings in the implementation PR or release notes, not in production logs.

### 6. Documentation, release, and final verification

Files:

- `README.md`
- `CHANGELOG.md`
- `manifest.json`
- all tests above

Changes:

1. Add the Chrome 114+ compatibility policy and progressive-enhancement rule to `README.md`.
2. Add the concise local-data/privacy disclosure and clearing instructions described above.
3. Add a changelog entry covering native dialog accessibility, field-linked validation, semantic markup, and privacy/data controls.
4. Bump `manifest.json` only when implementation is release-ready, using the version selected for that release. Do not add permissions or host permissions.
5. Run:
   - `node --test tests/score-conversion.test.js tests/integration-wiring.test.js tests/privacy-and-accessibility.test.js`
   - a JSON parse check for `manifest.json`;
   - a repository search for `full_object`, unsafe object logging, the obsolete custom backdrop, and duplicate/manual dialog semantics.
6. Load the unpacked extension in a clean Chrome profile and repeat the manual scenarios from sections 2-5 on both Canvas and Synergy training pages before release.

## File impact summary

| File | Planned responsibility |
| --- | --- |
| `sidepanel.html` | Document metadata, native dialog markup, semantic title, labeled search/table description |
| `styles/sidepanel.css` | Native dialog/backdrop styling, visually-hidden label, viewport checks |
| `scripts/sidepanel.js` | Native dialog lifecycle/focus/race handling, old-cache tolerance, clear-data refresh |
| `options.html` | Real form structure and local-data/privacy controls |
| `styles/options.css` | Interaction-aware invalid and error states |
| `scripts/options.js` | Stable control IDs, field-linked errors, touched-state fallback, form submit, clear-data request |
| `scripts/score-conversion.js` | Additive structured validation paths/codes; no conversion behavior changes |
| `popup.html` | Metadata/headings and clearer local-data deletion label |
| `popup_info.html` | Metadata and principal heading |
| `scripts/popup.js` | Remove raw submission duplication/PII logs; reuse confirmed clear flow |
| `scripts/background.js` | Sanitize logs and accept the shared local-clear request |
| `scripts/synergy.js` | Remove student identifier from failure logging |
| `tests/score-conversion.test.js` | Structured validation metadata without output changes |
| `tests/integration-wiring.test.js` | Preserve score table/settings integration contracts |
| `tests/privacy-and-accessibility.test.js` | New static semantic, dialog, privacy, and clear-flow regression checks |
| `README.md` | Browser policy, storage disclosure, clearing instructions |
| `CHANGELOG.md` | User-facing release summary |
| `manifest.json` | Release version only; no permission change |

## Acceptance criteria

- Score preview and paste outputs remain byte-for-byte equivalent for the existing automated score-conversion cases.
- The score table is a native modal dialog with trapped focus, Escape/Close/backdrop dismissal, deterministic focus return, and safe handling of late async preview responses.
- Every score-table search and Settings field has a persistent accessible name.
- Invalid Settings identify and focus the affected control, expose linked error text, avoid premature errors, and do not double-announce routine input.
- Rule and threshold pointer/keyboard reordering still works and preserves focus.
- Every extension HTML document declares language, encoding, viewport, and one principal `h1`.
- Newly fetched submissions do not retain a full raw Canvas submission object.
- Production logs do not expose student names, identifiers, raw submissions, rubric payloads, or full Canvas request URLs.
- Users can clearly delete local working data from Settings and the legacy popup without erasing synchronized score settings.
- Clearing data while the side panel is open removes visible cached grade data and stale context menus.
- No permission, host-permission, remote-code, framework, or dependency expansion occurs.
- Optional performance APIs are added only with recorded evidence that the stated measurement gate was crossed and with the required feature-detected fallback.

## Contrary review

Pending review by a separate agent. This section will summarize challenged assumptions and the revisions made before the plan is delivered.
