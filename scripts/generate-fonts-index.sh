#!/usr/bin/env bash
# Scans frontend/public/fonts/ and writes fonts/index.json, a manifest the
# frontend fetches at runtime to populate the text-overlay font picker.
#
# Re-run after adding/removing files in frontend/public/fonts/. Also wired
# up as a predev/prebuild step in frontend/package.json so `npm run dev` /
# `npm run build` always regenerate it first.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FONTS_DIR="$SCRIPT_DIR/../frontend/public/fonts"
INDEX_FILE="$FONTS_DIR/index.json"

mkdir -p "$FONTS_DIR"

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '%s' "$s"
}

names_file="$(mktemp)"
trap 'rm -f "$names_file"' EXIT

# One "<lowercase key>\t<display name>\t<filename>" per line, sorted so that
# when two files share a display name (e.g. Foo.otf and Foo.ttf) the first
# one wins the dedup pass below.
find "$FONTS_DIR" -maxdepth 1 -type f \
  \( -iname '*.ttf' -o -iname '*.otf' -o -iname '*.woff' -o -iname '*.woff2' \) \
  -printf '%f\n' \
| while IFS= read -r base; do
  name="${base%.*}"
  key="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
  printf '%s\t%s\t%s\n' "$key" "$name" "$base"
done | sort -t $'\t' -k1,1 -k3,3 > "$names_file"

count=0
body=""
last_key=""
while IFS=$'\t' read -r key name file; do
  if [[ "$key" == "$last_key" ]]; then
    continue
  fi
  last_key="$key"
  comma=','
  [[ -n "$body" ]] && body+=$'\n'
  body+="    { \"name\": \"$(json_escape "$name")\", \"path\": \"$(json_escape "$file")\" }$comma"
  count=$((count + 1))
done < "$names_file"

# Strip the trailing comma off the last entry.
body="${body%,}"

{
  echo '{'
  echo '  "generatedAt": "'"$(date -u +"%Y-%m-%dT%H:%M:%SZ")"'",'
  echo '  "source": "stikka-fonts",'
  echo '  "fonts": ['
  echo "$body"
  echo '  ]'
  echo '}'
} > "$INDEX_FILE"

echo "Wrote $count font entries to $INDEX_FILE"

# ── 40c3 Citizen parts ───────────────────────────────────────────────────────
# Same idea for the face editor: every sub-folder of
# frontend/public/assets/Citizen_Creator_Assets/ is a part category; its SVGs
# are listed into index.json there, so adding or deleting a part (or a whole
# category folder) needs no code change.
CITIZENS_DIR="$SCRIPT_DIR/../frontend/public/assets/Citizen_Creator_Assets"
if [[ -d "$CITIZENS_DIR" ]]; then
  out='{"parts":{'
  first=1
  while IFS= read -r cat; do
    files=""
    while IFS= read -r f; do
      [[ -n "$files" ]] && files+=','
      files+="\"$(json_escape "$f")\""
    done < <(find "$CITIZENS_DIR/$cat" -maxdepth 1 -type f -iname '*.svg' -printf '%f\n' | sort -V)
    [[ $first -eq 0 ]] && out+=','
    first=0
    out+="\"$(json_escape "$cat")\":[$files]"
  done < <(find "$CITIZENS_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort)
  out+='}}'
  printf '%s\n' "$out" > "$CITIZENS_DIR/index.json"
  echo "Wrote part index to $CITIZENS_DIR/index.json"
fi
