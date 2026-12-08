#!/usr/bin/env bash
# Usage: check-links.sh <file with "id<TAB>field<TAB>url" lines>
# Appends a Markdown table to $REPORT_FILE, $GITHUB_STEP_SUMMARY or stdout, and exits 1 if
# any link does not answer with a 2xx or 3xx status.
set -u
list=$1
[ -s "$list" ] || exit 0
out=${REPORT_FILE:-${GITHUB_STEP_SUMMARY:-/dev/stdout}}
failed=0
{
	echo
	echo '### Links of added or changed projects'
	echo
	echo '| Project | Field | Link | Result |'
	echo '|---|---|---|---|'
} >> "$out"
while IFS=$'\t' read -r id field url; do
	read -r code final < <(curl -sS -o /dev/null -w '%{http_code} %{url_effective}' -L --max-redirs 10 --max-time 30 \
		-A 'Mozilla/5.0 (compatible; LibreProjects link check)' "$url" 2>/dev/null)
	[ "${code:-000}" = 000 ] && code=''
	case "$code" in
		2??|3??) result=":white_check_mark: $code" ;;
		*) result=":warning: ${code:-no answer}"; failed=1
		   echo "::warning::$id $field $url answered ${code:-nothing}" ;;
	esac
	if [ -n "$final" ] && [ "$final" != "$url" ]; then
		result="$result, redirects to $final"
	fi
	echo "| $id | $field | $url | $result |" >> "$out"
done < "$list"
exit $failed
