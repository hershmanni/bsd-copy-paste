# BSD Grade Sync: Configurable Score Conversion Plan

Status: implemented on `migration`; automated verification complete, manual Canvas/Synergy verification still required.
Planning branch: `migration`, created from `dev` at `e482b57` (`origin/dev`).  
Date: 2026-09-04.

## Goals and settled behavior

1. Remove every executable dependency on the legacy `BLT` naming convention and its `R` / `G` / `CI` conversion.
2. Add user-configurable score-conversion rules selected by Canvas outcome name.
3. Ship one default BSD rule:

   | Canvas outcome match | Canvas score | Synergy value |
   | --- | ---: | --- |
   | Starts with `SEC.SFS` | `< 2` | `E` |
   | Starts with `SEC.SFS` | `>= 2` and `< 3` | `G` |
   | Starts with `SEC.SFS` | `>= 3` and `< 4` | `P` |
   | Starts with `SEC.SFS` | `>= 4` | `I` |

4. Treat the Canvas rubric criterion `description` as the outcome name. This is the value currently exposed throughout the application as `alt_code` and displayed as the Canvas Target. Confirm this assumption against one real `SEC.SFS` Canvas payload before release; the checked-in fixture confirms that outcome codes currently arrive in `rubric[].description`.
5. Match names case-insensitively after trimming surrounding whitespace. Supported operators are `starts_with`, `contains`, `ends_with`, and `exact`.
6. Rules are ordered; the first enabled matching rule wins. The options page will warn when an earlier rule appears to shadow a later one.
7. If no rule matches, retain the existing general decimal-rounding behavior governed by `roundUpFrom`. This is an explicit compatibility decision, not part of the new BSD scale.
8. A configured conversion result is final. In particular, a continuous rescale remains continuous and discrete numeric or text output is not fed through legacy rounding.

### Missing and zero precedence

The requested `< 2 -> E` boundary mathematically includes zero, while the existing general UI describes zero as missing. Use these unambiguous rules:

1. Canvas `excused` wins and produces the existing `! ex` command.
2. A Canvas submission explicitly marked `missing`, a blank rubric value, an absent submission, or an absent selected rubric criterion uses `missingPref`.
3. A valid numeric score—including exactly zero—is evaluated by a matching configured rule. Therefore, `SEC.SFS` score `0` becomes `E` unless Canvas also marks it missing.
4. When no configured rule matches, preserve the legacy fallback: round using `roundUpFrom`, then treat a rounded result of zero according to `missingPref`. Thus an unmatched `0.4` can still follow the missing preference at the default rounding threshold.
5. Apply the existing late/normal Synergy comment suffix only after producing the final grade value.
6. The `missingPref: score` value becomes `N` for every target; there is no longer a BLT-specific `R` fallback.

The options and side-panel copy must explain the zero distinction so users are not surprised.

## Existing 1–4 scale audit

There are two active behaviors that affect 1–4 rubric scores, but only one is specifically described as a scale conversion:

- Legacy BLT conversion exists in `scripts/background.js`, `scripts/synergy.js`, and the side-panel preview in `scripts/sidepanel.js`. Its comment mentions scores `1`, `2`, `3`, approximately `1.33` / `2.67`, and `4`, but the implementation does not restrict input to those values. It classifies any JavaScript-comparable value using `< 1 + roundUpFrom -> R`, `< 2 + roundUpFrom -> G`, and `>= 2 + roundUpFrom -> CI`. At the default `roundUpFrom = 0.5`, the boundaries are `< 1.5`, `< 2.5`, and `>= 2.5`; both `3` and `4` become `CI`, with no minimum, maximum, or clamp.
- General rounding applies to every ordinary numeric rubric score regardless of scale. It compares the fractional part to `roundUpFrom` and produces an integer. It has no 1–4 range enforcement, so it can turn `4.5` into `5`; it can also make a sub-one value become zero and invoke the existing missing/zero preference.

Additional findings:

- Context-menu BLT paste converts once in the background and then asks Synergy to run the conversion again. Text values happen to survive the second pass.
- BLT matching is inconsistent: background and Synergy checks are case-sensitive, while the side-panel preview uppercases before checking.
- Checked-in Canvas fixtures contain four-point rubric metadata and 1/2/3/4 rating definitions. The extension does not inspect those rating definitions or infer a scale; it only reads the submitted criterion `points` value.
- `points_possible` is fetched, stored, and displayed, but it does not participate in score transformation.
- Legacy overall-outcome helper functions remain in `scripts/popup.js`, but adding the overall-outcome pseudo-assignment is commented out. They introduce no additional active 1–4 conversion.
- No other active 1–4-specific scaling rule was found.

## Configuration model

Store one versioned object under `scoreConversionConfig` in `chrome.storage.sync`. A representative version 2 value is:

```json
{
  "schemaVersion": 2,
  "rules": [
    {
      "id": "bsd-sec-sfs-default",
      "label": "BSD SEC.SFS proficiency scale",
      "enabled": true,
      "match": {
        "operator": "starts_with",
        "value": "SEC.SFS"
      },
      "conversion": {
        "type": "continuous_to_discrete_text",
        "bands": [
          { "upperInclusive": 1.9, "output": "E" },
          { "upperInclusive": 2.9, "output": "G" },
          { "upperInclusive": 3.9, "output": "P" },
          { "upperInclusive": 4, "output": "I" }
        ],
        "otherwise": "I"
      }
    }
  ]
}
```

The storage semantics must distinguish these states:

- Missing key: use the BSD default in memory and show it in Options. Saving Options persists it.
- Valid version 1 configurations: retain their exclusive-bound behavior and normalize them to version 2 in memory.
- Valid saved empty `rules` array: honor it as “no configured conversions”; do not recreate the default.
- Invalid object or unsupported newer schema version: block preview and paste with a visible configuration error. Do not silently use the BSD default or ordinary rounding, and do not overwrite the stored value.
- Existing `roundUpFrom` and `missingPref` keys remain intact for unmatched scores and missing records. There is no migration of BLT into a rule because BLT must be removed.

Keep the object within `chrome.storage.sync` limits: cap rules and bands at documented reasonable values, calculate serialized byte size before save, and surface quota errors. `unlimitedStorage` does not remove sync-storage per-item limits.

## Conversion definitions

### Continuous to continuous

- Required finite values: `inputMin`, `inputMax`, `outputStart`, and `outputEnd`.
- Require `inputMin < inputMax`. Permit `outputStart > outputEnd` for an intentionally inverted scale, but require the output endpoints to differ.
- Formula: `ratio = (input - inputMin) / (inputMax - inputMin)` and `output = outputStart + ratio * (outputEnd - outputStart)`.
- `clamp: true` by default clamps the input to the source range. If the user explicitly turns clamp off, extrapolate linearly beyond the output endpoints.
- Store `decimalPlaces` as an integer from 0 through 6, defaulting to 2. Format to that precision, remove unnecessary trailing zeroes, and normalize negative zero to `0`.

### Continuous to discrete numeric

- Store ordered bands with exactly one finite `upperExclusive` or `upperInclusive` bound and a finite numeric output, followed by one required finite numeric `otherwise` output.
- Require strictly increasing bounds; do not silently reorder invalid user input.
- Select the first band whose exclusive comparison satisfies `input < upperExclusive` or whose inclusive comparison satisfies `input <= upperInclusive`. The Options UI makes that equality choice explicit for every threshold.

### Continuous to discrete text

- Use the same ordered, per-threshold exclusive-or-inclusive model with a required final `otherwise` output.
- Trim output tokens on save but preserve their case.
- Allow one visible, whitespace-free token of at most 12 characters. Reject control characters, `!`, and case-insensitive reserved Synergy command tokens such as `mi`, `la`, `ex`, and `!ex` so a configured grade cannot alter comment-code parsing.
- Render rule labels, matcher text, and output values with text-safe DOM APIs rather than unescaped HTML interpolation.

### Numeric input policy

Accept finite JavaScript numbers and trimmed conventional decimal strings with an optional sign and decimal point (for example `4`, `-0.5`, `.75`). Reject blank strings, booleans, arrays, objects, exponent notation, `NaN`, and infinities. A rejected student score produces an error result for that student and is never pasted as `NaN` or another coerced value.

## Shared score engine and row preparation

Add an idempotent plain script, proposed as `scripts/score-conversion.js`, exposed through one global namespace and an optional CommonJS export for Node tests. It should be free of DOM and Chrome API dependencies.

The shared API should own:

- default configuration and strict schema normalization/validation;
- outcome-name matching and first-match selection;
- the three conversion algorithms and unmatched legacy rounding;
- missing/excused/zero/late precedence and final Synergy value formatting;
- preparation of per-student paste rows from visible Synergy IDs, Canvas submissions, rubric ID, outcome name, and one settings snapshot.

Return structured results rather than overloaded strings:

- `paste`: formatted value plus rule ID/label and conversion type;
- `skip`: a reason such as the user’s missing preference;
- `error`: a reason such as invalid score/configuration or ambiguous student mapping.

Shared row preparation is required for real preview/paste parity. It must:

- synthesize the same missing record when a visible Synergy student has no Canvas submission;
- synthesize the same missing record when a submission has other rubric assessments but lacks the selected criterion;
- omit out-of-section Canvas records while reporting their count;
- reject blank student IDs and skip an ambiguous duplicated Synergy ID with a diagnostic instead of silently choosing one record;
- return enough metadata for both paste status totals and side-panel preview explanations.

The side-panel score table should display or explicitly count synthesized missing rows so its “would paste” result matches the actual run.

## Authoritative settings snapshot

Create and validate one immutable operation snapshot containing `schemaVersion`, normalized conversion rules, `roundUpFrom`, and `missingPref`.

- Each preview or paste action captures one snapshot. Message-passing clones make the receiving copy isolated; Synergy must not reload and partially replace it during that operation.
- A displayed preview records the snapshot fingerprint and normalized outcome name it used. A relevant storage or mapping change invalidates and recomputes that preview (or visibly marks it stale) before the user relies on it. If nothing changes, preview and paste therefore receive equivalent snapshots without freezing old settings indefinitely.
- Sidepanel sends `rubricId` and the exact `rubric.description` used for that action. Synergy verifies both against the current assignment and rejects a stale/mismatched mapping.
- The context-menu flow captures its snapshot when the user clicks Paste and sends raw score records, rubric ID, and outcome name to Synergy.
- The embedded mapper captures its own snapshot when Paste begins.
- A storage change refreshes UI state for the next operation but never mutates an in-flight snapshot.

## Integration plan by surface

### 1. Load the shared script everywhere it is needed

- Import it in the classic background service worker before `background.js` uses its API.
- Add it before `sidepanel.js` and `options.js` in their HTML pages.
- Add it before `synergy.js` in `manifest.json` content-script order.
- Add it before `synergy.js` in all three dynamic injection paths: the two lists in `scripts/popup.js` and `ensureSynergyContentScript` in `scripts/background.js`.
- Make repeated dynamic loading safe and add a load-order/idempotence test.

### 2. Remove BLT-specific implementation

- In `scripts/background.js`, remove `use_cgr`, the `BLT` substring check, pre-conversion, and `convert_scores_to_cgr` / `use_cgr` message fields. Send raw scores and the authoritative snapshot instead.
- In `scripts/synergy.js`, remove its `use_cgr`, all `use_cgr_flag` plumbing, BLT detection in both mapper paths, the `R` missing fallback, and the fixed text whitelist. Route actual paste through the shared typed results and prepared rows.
- In `scripts/sidepanel.js`, remove `getScoreTablePreviewCgrValue`, `use_cgr` target metadata, BLT detection, duplicated rounding/formatting, and the `R` missing fallback. Use the shared prepared rows for intended-value comparison.
- Keep background single/batch DOM injection focused on writing already-formatted strings; it contains no scale conversion.
- Do not delete legacy context-menu or embedded-mapper flows as an unrelated cleanup. Keep them behaviorally supported and test them.

### 3. Build the Options rule editor

- Keep the existing fallback rounding and missing controls, but relabel/help-text them to describe unmatched-score and missing behavior accurately.
- Add accessible rule cards with label, enabled state, matcher operator/value, conversion type, type-specific fields, and add/delete/reorder controls.
- For discrete conversions, provide add/remove band rows followed by a fixed “otherwise” row and show interval language generated from the entered bounds.
- Provide inline validation, a live sample-score preview, applied-rule display, Save status, and “Reset to BSD defaults.” Reset is staged until Save or confirmed explicitly.
- Support intentionally saving an empty rule list.
- Prevent save on invalid schema, unsafe output, excessive count/size, or shadowing that makes the default unreachable without explicit acknowledgement.
- Make Options discoverable from the active sidepanel and `popup_info.html`; legacy `popup.html` already links to it.

### 4. Update state, messaging, and UI feedback

- Extend all settings loads and `chrome.storage.onChanged` checks to include `scoreConversionConfig`.
- Carry the authoritative settings snapshot and outcome name through sidepanel mapping, background context-menu, and embedded mapper paths.
- Show the matched rule label and conversion type next to mapped Canvas targets and in score-table intended-value details.
- Aggregate paste results by pasted, unchanged, user-skipped, synthetic-missing, invalid-score, ambiguous-ID, and configuration-error counts.
- Treat invalid/unsupported configuration as an operation-level block. Treat an isolated invalid score/ID as a per-student skip with a visible aggregate warning.

### 5. Documentation and release housekeeping

- Update current README/options/sidepanel text from `Score (N/R)` or `N or R` to `Score (N)` and remove current BLT behavior claims.
- Add user guidance for rule order, matching, all three conversion modes, zero behavior, fallback rounding, reset, and error recovery.
- Add a new changelog entry and bump the manifest version during implementation; retain truthful historical changelog entries.
- `helpers/user-tutorial.md` contains stale BLT instructions but is ignored rather than tracked. Do not silently edit that user/local file; update its maintained source or intentionally bring it into scope in a separate documentation decision.

## Automated test plan

Use Node’s built-in test runner against the pure shared module, avoiding a new framework unless later needed.

1. Matcher tests: all four operators, case/trim behavior, disabled rules, ordered first-match precedence, overlapping/shadowed rules, empty rules, and no match.
2. BSD default boundaries: negative, `0`, `1.9`, just above `1.9`, `2.9`, just above `2.9`, `3.9`, just above `3.9`, `4`, and values above 4; expected results are respectively `E`, `E`, `E`, `G`, `G`, `P`, `P`, `I`, `I`, and `I` when the record is not Canvas-missing. The stored default retains the user-authored `≤4 → I` band even though its output matches the final otherwise value.
3. Missing/status tests: blank, absent submission, absent selected criterion within a nonempty assessment, Canvas-missing with a numeric value, exact zero under a configured rule, `0.4` through unmatched fallback, excused precedence, and late suffixes for E/G/P/I.
4. Parsing tests: numeric values/strings, whitespace, signs, `.75`, and rejection of null, booleans, objects, arrays, exponents, `NaN`, and infinities.
5. Rescale tests: endpoints, midpoint, inverted destination range, clamped low/high values, unclamped extrapolation, precision, trailing zeroes, negative zero, and invalid/equal ranges.
6. Discrete tests: strict threshold ordering, exclusive and inclusive equality behavior, mixed comparison modes, finite numeric outputs, arbitrary safe text outputs bypassing numeric rounding, final otherwise output, and unsafe/reserved text rejection.
7. Configuration tests: missing config default, valid saved empty rules, invalid schema, unsupported newer version, count/byte limits, and refusal to overwrite invalid storage.
8. Row-parity tests: missing submission, missing criterion, duplicate/blank Synergy IDs, Canvas-only and Synergy-only students, deterministic counts, and identical structured results from the same immutable snapshot for preview and paste.
9. Integration-oriented tests: script load order/idempotence and serialization/deserialization of the operation snapshot.

## Manual extension verification

1. Fresh profile: BSD default appears and applies without a stored key.
2. Upgrade profile: existing rounding/missing choices remain; BLT is no longer recognized; BSD default is active because the new key is absent.
3. Options: add/edit/reorder/disable/delete rules, save empty rules, reset defaults, validation failures, storage quota failure, and service-worker restart persistence.
4. Match modes: real Canvas targets verify starts-with, contains, ends-with, exact, case behavior, and first-match order.
5. Conversion modes: verify rescaled decimals and numeric/text bands are accepted by Synergy and are not rounded again.
6. BSD default: verify E/G/P/I at every boundary in an actual Synergy standard column, including late, missing, and excused records. Confirm entered zero becomes E when Canvas does not mark it missing.
7. Current sidepanel: score-table preview and actual paste show identical intended values and counts, including students with no Canvas submission or no selected rubric criterion.
8. Context menu and embedded legacy mapper: verify the same rules and result counts through batch injection and sequential fallback.
9. Change Options while a preview is open: the existing preview is recomputed or visibly marked stale; the next preview/paste uses the new snapshot without any in-flight operation mixing settings.
10. Invalid or unsupported config: preview and paste are visibly blocked, and no grade fields change.

## Acceptance criteria

- No executable code branches on the text `BLT`, no CGR converter remains, and missing-score UI never promises `R`.
- The default `SEC.SFS` rule produces exactly E/G/P/I at the stated exclusive boundaries.
- Users can configure all four name match modes and all three requested conversion types.
- Rule ordering, validation, empty-list behavior, reset, and storage errors are understandable and deterministic.
- Unmatched outcomes behave exactly as ordinary non-BLT outcomes do today, including fallback rounding/zero handling.
- Preview and actual paste consume the same outcome name, settings snapshot, row preparation, and conversion formatter.
- Invalid configuration blocks the operation; invalid individual records are skipped and reported; neither path can paste `NaN`.
- All active paste paths—sidepanel, context menu, and embedded mapper—use the same engine and pass manual verification.
- Implementation remains isolated on the `migration` branch until manual Canvas/Synergy verification and merge approval.

## Skeptic review changes incorporated

The second-agent review materially changed the first draft by:

- resolving the zero/default-rule contradiction explicitly;
- expanding shared logic from final-value formatting to student-row preparation;
- making invalid/newer configuration an operation-level block rather than an ambiguous fallback;
- adding the overlooked background dynamic-injection path;
- making the operation snapshot and exact outcome name authoritative end to end;
- fully defining rescale math, numeric parsing, text-token safety, and sync-storage limits;
- correcting the 1–4 audit to distinguish comments from executable validation and to document dynamic thresholds, double conversion, and case inconsistencies.
