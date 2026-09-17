#!/bin/zsh

# -x excludes (quoted to avoid zsh "no matches found" glob errors)
zip -r "../bsd-grade-sync-${1}.zip" . \
  -x "get-zip.sh" ".gitignore" "README.md" "CHANGELOG.md" "AGENTS.md" "CHROMEWEBSTORE.md" "20260917-plan.md" "MODERN-WEB-GUIDANCE-PLAN.md" "SCORE-CONVERSION-UPDATE-PLAN.md" ".git/*" ".git/" "dev-store/*" "dev-store/" "helpers/*" "helpers/" ".hidden/*" ".hidden/" "*.DS_Store" "*.zip" ".codex/*" ".codex/" "tests/*" "tests/"
