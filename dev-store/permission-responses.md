# Chrome Web Store permission questions and responses

Prepared September 27, 2026 for BSD Grade Sync, manifest version `1.214`.

These answers cover the Chrome Web Store fields applicable to the current `1.214` package. Permission responses and the single-purpose response are each below the dashboard's 1,000-character limit.

Answers are based on the current repository. Use the same answers only if the uploaded extension package matches this code. Public support and privacy-policy URLs still need to be supplied and verified.

## Current manifest permission inventory

Version `1.214` requests these API permissions:

| Permission | Required for |
| --- | --- |
| `scripting` | Running packaged gradebook integration functions on supported Synergy pages. |
| `storage` | Session-only private course and student data, persistent non-student mappings/preferences, and synchronized score settings. |
| `tabs` | Finding the active Canvas and Synergy tabs, checking their URLs, and keeping side-panel actions associated with the correct tab. |
| `sidePanel` | Showing the mapper beside a verified Synergy gradebook. |

Version `1.214` requests these host permissions:

| Host permission | Required for |
| --- | --- |
| `https://*.instructure.com/*` | Fetching educational data from the educator's selected HTTPS Canvas tenant. Runtime validation requires a non-empty subdomain of `instructure.com`. |
| `https://synergy.beaverton.k12.or.us/*` | Integrating with the district's production Synergy gradebook. |
| `https://syntrn.beaverton.k12.or.us/*` | Integrating with the district's Synergy training gradebook. |

## Single purpose

**Question:** What is the extension's single purpose?

**Response:** BSD Grade Sync helps Beaverton School District educators transfer Canvas assignment and rubric scores into the corresponding Synergy gradebook cells. Educators can match assignments and learning targets, review scores, apply their selected score-conversion rules, and initiate grade transfers.

## Current permission justifications

### scripting

**Question:** Why does the extension need `scripting`?

**Response:** The extension runs packaged scripts in the supported Synergy gradebook pages to detect editable gradebook cells, read existing scores for previews and comparisons, and enter scores when the educator requests a transfer. It also restores its gradebook integration when a supported page does not yet have the extension's content script available.

### storage

**Question:** Why does the extension need `storage`?

**Response:** The extension keeps fetched Canvas course, assignment, student identifier/name, submission, rubric-score, and fetch metadata only in memory-backed `chrome.storage.session` so educators can review and transfer grades without repeatedly downloading unchanged data while a panel is open. Private session data is removed when the final Grade Sync side panel closes, when Chrome restarts, or when the educator uses the side-panel clear action. Persistent local storage contains non-student mappings and interface preferences; score-conversion and missing-score preferences use Chrome's synchronized settings storage.

### tabs

**Question:** Why does the extension need `tabs`?

**Response:** The extension reads tab URLs to locate the educator's open Canvas site and determine whether the current Synergy tab is a supported gradebook. It uses that information to choose the correct Canvas address, enable its gradebook side panel, and keep grade-transfer actions associated with the appropriate tab as the educator navigates or switches tabs.

### sidePanel

**Question:** Why does the extension need `sidePanel`?

**Response:** The side panel lets educators work alongside the Synergy gradebook while loading Canvas courses and assignments, matching assignments and learning targets, reviewing scores, choosing conversion settings, and initiating transfers. Keeping these controls beside the gradebook lets educators review their selections while retaining access to the destination cells.

### Host permissions

**Question:** Why does the extension need host permissions?

**Response:** Access to https://*.instructure.com/* lets the extension retrieve course, assignment, student, submission, and rubric-score data from the educator's Canvas site using their existing signed-in session. Access to https://synergy.beaverton.k12.or.us/* and https://syntrn.beaverton.k12.or.us/* lets it run packaged scripts to identify gradebook cells, preview existing scores, restore content-script integration, and enter scores when the educator requests a transfer in the district's Synergy production and training sites. These sites are the source and destination of the grade-transfer workflow.

**Review note:** Both Synergy sites are now declared under `host_permissions` and `content_scripts.matches`; include both in the host-permission justification.

## Remote code

**Question:** Are you using remote code?

**Response:** Select **No, I am not using remote code**.

**Explanation:** The inspected extension code uses packaged scripts and libraries. Canvas requests retrieve data, rather than JavaScript or WebAssembly for execution. Running a packaged function in Synergy's page context does not make that function remotely hosted code. The screenshot currently selects **Yes**; change that selection for a package matching the inspected code.

**Question:** What justification should be entered for remote code use?

**Response:** Not applicable after selecting **No**. The remote-code justification field should no longer be required.

If explanatory text is requested separately, use: "The extension does not download or execute remotely hosted code. Its scripts and libraries are included in the extension package. Requests to Canvas retrieve educational data for the grade-transfer workflow."

## Data usage

**Question:** What user data do you plan to collect from users now or in the future?

Use the following selections for the current implementation. Local processing and local storage still count as handling user data. These selections describe the extension's handling, rather than implying the developer receives the records.

### Personally identifiable information

**Response:** **Check.** The extension reads student names and Canvas/Synergy identifiers to match scores to the correct students and display review information. These records are kept only in memory-backed extension session storage and are cleared when the final side panel closes, on Chrome restart, or by explicit clearing.

### Health information

**Response:** **Leave unchecked.** The implemented grade-transfer workflow does not collect health records or medical information.

### Financial and payment information

**Response:** **Leave unchecked.** The extension does not collect financial accounts, transactions, credit-card information, or payment records.

### Authentication information

**Response:** **Check as a conservative disclosure of session use.** Canvas data requests use the educator's existing authenticated browser session, including browser-managed authentication cookies sent to Canvas. The inspected request code does not read or cache cookie values, collect passwords, or request a separate access token.

### Personal communications

**Response:** **Leave unchecked.** The implemented workflow does not collect emails, texts, or chats. The side-panel rubric cache retains score points rather than rubric comment text.

### Location

**Response:** **Leave unchecked.** The extension does not collect device location, GPS coordinates, or IP addresses for a location feature. Normal service-side processing of a network connection is not an extension location-collection feature.

### Web history

**Response:** **Check as a conservative disclosure of URL access.** The extension reads open-tab URLs to locate Canvas and detect supported Synergy gradebook pages, and keeps the selected Canvas base address in session storage. It does not maintain a general browsing-history list or collect visit timestamps. The privacy policy explains this limited URL handling.

### User activity

**Response:** **Leave unchecked.** The extension does not record browsing behavior, click streams, mouse positions, scrolling, keystrokes, or network activity for tracking. Responding to grade-transfer controls and tab changes supports the workflow and is not behavioral logging.

### Website content

**Response:** **Check.** The extension reads Canvas course, assignment, roster, submission, and rubric-score data and Synergy gradebook content. It uses this information for matching, score previews, conversion, and educator-requested transfers, and keeps educational records only in memory-backed session storage.

## Data-use certifications

The publisher certifies the following statements for the submitted extension.

### Sale or transfer outside approved use cases

**Question:** Do you certify that you do not sell or transfer user data to third parties outside approved use cases?

**Response:** BSD Grade Sync does not sell or transfer user data to third parties outside approved use cases. Educational data is used only for the educator's Canvas-to-Synergy workflow. The extension does not include a developer-operated collection endpoint or advertising/analytics integration. Educator-requested transfers to Synergy support the extension's stated purpose. Chrome may synchronize saved conversion preferences through the educator's browser account.

### Use unrelated to the single purpose

**Question:** Do you certify that you do not use or transfer user data for purposes unrelated to the item's single purpose?

**Response:** BSD Grade Sync does not use or transfer user data for purposes unrelated to its single purpose. The extension uses the data only to fetch, match, review, convert, and transfer educational scores and to preserve non-student settings and mappings needed for that workflow.

### Creditworthiness or lending

**Question:** Do you certify that you do not use or transfer user data to determine creditworthiness or for lending purposes?

**Response:** BSD Grade Sync does not use or transfer user data to determine creditworthiness or for lending purposes.

## Privacy policy URL

**Question:** What is the extension's privacy policy URL?

**Response:** **Pending: enter the publicly accessible HTTPS URL of the extension's published privacy policy.** No verified privacy-policy URL was supplied in the screenshots or located in the inspected project files. Do not paste this pending response into the URL field.

The policy should explain student names and identifiers, educational scores and website content, limited tab-URL handling, existing-session authentication, session-only private records, Chrome-synchronized conversion preferences, educator-requested transfers to Synergy, retention and deletion, and a privacy contact. It must match the selections above. Do not claim that all information stays on the device: Canvas requests and grade transfers involve the district services, and synchronized settings may leave the device through Chrome.

## Unreachable support URL

**Question:** How should "Support URL is not reachable" be resolved?

**Response:** Replace the current support URL with a publicly accessible HTTPS help page and verify that it opens without signing in. The screenshots do not show the failing URL, so its specific failure cannot be diagnosed from them.

The side panel already links to this tutorial, which is a candidate support page; public reachability was not verified while preparing this document:

[Existing BSD Grade Sync tutorial](https://docs.google.com/presentation/d/e/2PACX-1vQ-SGnVGLFZCwK9te97Iv1Z9TCGxFrKBn0afpTUKOxmEpBDSN9JYGpOBL0QKiZcUO5QIBe264_jwwIY/pub?start=false&loop=false)

Do not substitute a Canvas or Synergy page requiring authentication for a public support page.

## Current submission responses and actions

| Issue | Response/action |
| --- | --- |
| Missing host-permission justification | Paste the host-permission response above, including both Synergy sites. |
| Missing remote-code justification | Select **No, I am not using remote code** for the inspected implementation. |
| Missing `scripting` justification | Paste the `scripting` response above. |
| Missing `sidePanel` justification | Paste the `sidePanel` response above. |
| Missing `storage` justification | Paste the `storage` response above. |
| Missing `tabs` justification | Paste the `tabs` response above. |
| Support URL is unreachable | Supply and verify a public support URL as described above. |
| Missing single-purpose description | Paste the single-purpose response above. |
| Missing data-use compliance certification | Complete the data-category selections and certify the three declarative statements above. |

Also supply the privacy-policy URL shown in the third form section. After completing the dashboard fields, click **Save Draft** and recheck the publishing errors.

## Sources and verification

- Screenshot review: all three images in `helpers/chrome-permission-questions`.
- Repository review: `manifest.json`, `scripts/background.js`, `scripts/private-data.js`, `scripts/sidepanel.js`, `scripts/synergy.js`, `scripts/options.js`, and extension HTML script references.
- [Chrome Web Store privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy): single purpose, permission explanations, data categories, and certifications.
- [Chrome extension storage API](https://developer.chrome.com/docs/extensions/reference/api/storage): session and persistent extension storage behavior and quotas.
- [Chrome scripting permissions](https://developer.chrome.com/docs/extensions/reference/api/scripting): programmatic injection and explicit host access requirements.
- [Chrome guidance on remotely hosted code](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code): remote executable code differs from fetched data.
- [Chrome Web Store user-data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq): local processing still requires disclosure, and authentication cookies and URLs are covered user data.
