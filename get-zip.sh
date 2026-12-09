#!/bin/zsh

set -e

cd -- "${0:A:h}"
version="$(node -p 'require("./manifest.json").version')"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "$version" ) ]]; then
    print -u2 "Usage: ./get-zip.sh [$version]. Set the release version in manifest.json first."
    exit 1
fi

output_dir="${PWD:h}"
zip_name="bsd-grade-sync-${version}.zip"
staging_dir="$(mktemp -d "$output_dir/.bsd-grade-sync-release.XXXXXX")"
trap 'rm -f -- "$staging_dir/$zip_name" "$staging_dir/latest.json"; rmdir -- "$staging_dir"' EXIT

# -x excludes (quoted to avoid zsh "no matches found" glob errors)
zip -qr "$staging_dir/$zip_name" . \
  -x "get-zip.sh" "latest.json" ".gitignore" "README.md" "CHANGELOG.md" "AGENTS.md" "CHROMEWEBSTORE.md" "20260917-plan.md" "MODERN-WEB-GUIDANCE-PLAN.md" "SCORE-CONVERSION-UPDATE-PLAN.md" ".git/*" ".git/" "dev-store/*" "dev-store/" "helpers/*" "helpers/" ".hidden/*" ".hidden/" "*.DS_Store" "*.zip" ".codex/*" ".codex/" "tests/*" "tests/"

node -e '
    const { statSync, writeFileSync } = require("node:fs")
    const [archive, metadata, version] = process.argv.slice(1)
    const modifiedTime = statSync(archive).mtime.toISOString()
    writeFileSync(metadata, JSON.stringify({ version, modifiedTime }, null, 2) + "\n")
' "$staging_dir/$zip_name" "$staging_dir/latest.json" "$version"

mv -f -- "$staging_dir/$zip_name" "$output_dir/$zip_name"
mv -f -- "$staging_dir/latest.json" "$output_dir/latest.json"
print -r -- "Created $output_dir/$zip_name"
print -r -- "Created $output_dir/latest.json"
