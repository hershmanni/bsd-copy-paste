# BSD Grade Sync Chrome Web Store metadata

Last updated December 9, 2026.

## Listing

- Name: BSD Grade Sync.
- Current manifest version: `1.219`.
- Short description: Copy grades from Canvas to Synergy!
- Single purpose: Help Beaverton School District educators review, convert, and transfer Canvas assignment and rubric scores into the corresponding Synergy gradebook cells.
- The side panel shows the installed version and automatically checks for a newer Drive release when it opens.

## Permission justifications and privacy disclosures

[Permission questions and responses](dev-store/permission-responses.md) contains the dashboard answers, data-category selections, publisher certifications, storage estimates, and unresolved URL requirements. Keep that document consistent with the submitted package.

Current permissions: `scripting`, `storage`, `tabs`, and `sidePanel`. Host access covers `https://*.instructure.com/*`, `https://synergy.beaverton.k12.or.us/*`, and `https://syntrn.beaverton.k12.or.us/*`. Synergy content scripts also match the district production and training sites. Explicit Synergy host access replaces `activeTab`. The obsolete `contextMenus` and `unlimitedStorage` permissions have been removed.

The extension keeps educational records only in memory-backed extension session storage, uses the existing Canvas browser session, and supports educator-requested transfers to Synergy. Session records disappear when the final Grade Sync side panel closes, when the extension is disabled, reloaded, or updated, and when Chrome restarts; they can also be cleared immediately from the side panel. Persistent local storage contains non-student mappings and preferences; conversion settings use Chrome synchronized storage. HTTPS/TLS protects Canvas and Synergy transmissions, but the extension does not add application-level encryption at rest. Transfer messages contain only the current Synergy destination context and prepared score updates keyed by Synergy ID. The implementation sends no student records to an extension-owned server or analytics service and executes packaged code rather than remotely hosted code.

The tester update check uses a credential-free request for a public JSON file on GitHub when the side panel opens. The file supplies release version and ZIP modification time. The request carries no Canvas, Synergy, or installed-version data. The extension compares versions locally and provides a Drive folder link when an update is available.

## Publishing readiness

The plain-text privacy-policy draft is [dev-store/privacy-policy.txt](dev-store/privacy-policy.txt). It identifies each stored data category, distinguishes session, local, and synchronized retention, explains transport and at-rest protection, and gives instructions for deleting private session data or all extension-managed data. Confirm the listed privacy contact and publish the completed policy at a publicly accessible HTTPS URL before entering that URL in the dashboard.

Public support and privacy-policy URLs still require verification. Explicit host access for both supported Synergy sites authorizes programmatic injections without `activeTab`. Private caches use Chrome's bounded session-storage quota and evict inactive courses or remain in page memory rather than falling back to persistent storage.

## Version history

- `1.219` — December 9, 2026 — Repackaged the tester build for another update-check test.
- `1.218` — December 9, 2026 — Recheck tester release metadata each time Chrome opens the side panel.
- `1.217` — December 9, 2026 — Repackaged the tester build with an updated version.
- `1.216` — December 9, 2026 — Added a side panel update check for newer Drive ZIP releases and generation of release metadata alongside the ZIP.
- `1.215` — September 28, 2026 — Stabilized mapping and fetched-record retention during transient Synergy refreshes, corrected transfers for Synergy's stored `Mi` missing-mark score across standards, ensured stale excused status is detected and cleared when Canvas no longer marks the assignment excused, and improved keyboard focus when closing score review.
- `1.214` — September 27, 2026 — Added final-panel private-cache deletion, minimized one-operation paste payloads, renamed internal privacy storage namespaces, and strengthened destination/student validation.
- `1.213` — September 17, 2026 — Moved private Canvas/student records to session-only storage, secured Canvas transport and extension messages, added explicit private-data clearing, removed `unlimitedStorage`, and removed unused legacy popup/DataTables assets.
- `1.212` — September 15, 2026 — Draft: Bumped the manifest version for the current extension changes, removed obsolete context menus, and replaced `activeTab` with explicit host access for the two supported Synergy sites.

Store assets remain in `dev-store`. This file is internal publishing documentation and should be excluded from the extension ZIP.
