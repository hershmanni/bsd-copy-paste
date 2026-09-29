# BSD Grade Sync Privacy: Additional Details

## Example: Typical Grade-Transfer Session

An educator has one Synergy tab and one Canvas tab open. They browse to a Synergy gradebook, open the Grade Sync side panel, fetch Canvas scores, update assignments in the Synergy gradebook, refresh the mappings, paste all mapped scores, save the Synergy gradebook, and then close the side panel.

Because this is the only open Grade Sync side panel, closing it ends the extension's private-data session. The extension removes the open-panel tracking record and deletes its private session cache, including:

- Student names and Canvas or Synergy student identifiers
- Submission and rubric scores
- Missing, late, and excused statuses
- Cached Canvas courses and assignments
- Fetch and synchronization metadata
- The selected Canvas site and course

The side panel's in-memory objects are discarded when the panel closes. Temporary Paste All payloads are released after each transfer. Only a non-sensitive numeric privacy-generation marker remains in extension session storage so stale operations can be rejected.

The extension retains non-student information needed for future sessions:

- Canvas-to-Synergy course associations
- Assignment, column, and rubric mappings
- Manual alignments and Paste All exclusions
- Sorting and interface preferences
- Score-conversion and missing-score settings

These retained values do not contain student names, student identifiers, submissions, or grades.

Closing the side panel does not delete grades saved in Synergy, delete records maintained by Canvas or Synergy, sign the educator out of either service, or remove information displayed by the Canvas and Synergy webpages themselves.

When the educator reopens the side panel, no student records remain in the extension's cache. Canvas data must be loaded or fetched again, while the educator's mappings and settings remain available.
