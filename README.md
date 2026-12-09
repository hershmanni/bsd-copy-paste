# BSD Grade Sync
Chrome extension to provide copy>paste for BSD teachers from Canvas to Synergy. See [This youtube demo](https://youtu.be/ZI-WODo4dOI).

This extension uses the Canvas API to fetch outcome_rollups, assignments, submissions and students from canvas. The extension uses the student data to match student's canvas user_id with their synergy student_id and update all submissions results to include their synergy_id. Submissions results consist of the set of available outcome scores for each student on a given assignment.

Fetched Canvas data is kept only in Chrome's memory-backed extension session storage and used by the Synergy side panel to match assignments and Academic Learning Targets (ALTs), preview scores, and transfer them into selected gradebook columns. It is removed automatically when the final Grade Sync side panel closes or Chrome restarts, and it can be erased sooner with **Clear Private Session Data**. Persistent mappings and non-student preferences are retained. Paste is scoped to students visible in the current Synergy section and matches records by `synergy_id`; each transfer message contains only the current destination-column identity and the final score for each matched Synergy ID. Students without a matching Canvas record follow the configured missing-score preference.

## Score conversion rules

The Settings page provides fallback rounding, missing-score behavior, and ordered rules for converting Canvas rubric scores before they are pasted. Rules can match a Canvas outcome name by starts-with, contains, ends-with, or exact match. Supported conversions are continuous rescaling, continuous-to-discrete numeric, and continuous-to-discrete text. Each discrete threshold can independently use an exclusive (`<`) or inclusive (`≤`) upper bound.

The default rule, “BSD Skills for Success Grading Conversions,” matches outcome names that start with `SEC.SFS` and converts scores as follows: up to and including 1 is `E`, above 1 through 2 is `G`, above 2 through 3 is `P`, and above 3 is `I`. A numeric zero covered by this rule becomes `E` unless Canvas explicitly marks the record missing.

When no rule matches, the existing decimal-rounding preference is used. Missing or blank Canvas scores—and unmatched scores that round to zero—can either be skipped or entered as the comment `Mi`.

## Tester releases

The side panel checks for updates when it opens and shows the installed version, latest tester version, and when the release ZIP was last modified. If an update is available, **Get newest version!** opens the shared Drive folder.

1. Set the release version in `manifest.json` and run `./get-zip.sh` with Node.js installed. The script writes `bsd-grade-sync-<version>.zip` and `latest.json` to the directory above the repository. The metadata takes its version from the manifest and its UTC modification time from the generated ZIP.
2. Upload the ZIP to the [tester downloads folder](https://drive.google.com/drive/folders/1BzFM2imQOSoB5kY9cu1thTgJRPY2mOph).
3. Copy the generated `latest.json` to the repository root and publish it to the public `main` branch of `hershmanni/bsd-copy-paste`. Publish the metadata after the ZIP is available in Drive. The checker reads [this public metadata URL](https://raw.githubusercontent.com/hershmanni/bsd-copy-paste/main/latest.json).

# Active Development

1. Changes to support docs
2. Testing app in real gradebook environments

# Changelog
v1.105 Brings back Options page and allows teachers to choose what to paste for **missing** Canvas assignments. On the **Options** screen you can select one of three choices for how to handle missing/zero scores from Canvas:
* Comment -- Erases existing mark and enters "Mi !ex"
* Score -- Enters either "N !ex" or "R !ex" (historical v1.105 behavior; removed in v1.211)
* Skip -- Does not paste anything into the cell (if you fill down scores first the paste will ignore students with **missing** or **0** in Canvas)

v1.104 updates popup providing a table showing all rubric scores, points, missing, late, and excused values available for paste. This is intended to help teachers understand what will be pasted and speed up any troubleshooting if a paste does not go as intended. If the extension doesn't seem to be working for you this table might help with determining if properly formatted **rubric scores** exist for students on a given assignment in Canvas.

v1.103 updates handling of assignment status missing, late, excused. Fixes issues handling excused, and clearing existing comments and codes when no longer missing, excused or late.

v1.101 provides link to Options from bottom of popup

v1.10 implements overall outcome copy-paste and also provides Options menu (right click extension icon in toolbar > Options) which allows a change of default rounding. Accepted on chrome store as of April 16th, 2023. Focus on making extension more responsive (testing for listeners before initializing to prevent multiple listener issue) and fixing issues that result from periods of inactivity (causes service_worker to go unresponsive)
Make design changes that improve consistency across app
