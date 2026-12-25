#!/usr/bin/env bash
# Shared skill install and uninstall helpers for omp-wezterm-worker.
#
# Keeps a `.installed.sha256` manifest in each installed skill folder so
# local edits are never overwritten on install or deleted on uninstall.

SKILL_NAMES=(wezterm-omp-pane-ops worker-eval)
SKILL_CHECKSUM_FILE=".installed.sha256"

# skill_file_hash <file> -> lowercase SHA-256 ignoring CR so LF and CRLF match
skill_file_hash() {
	local out
	out="$(tr -d '\r' <"$1" | sha256sum)"
	printf '%s\n' "${out%% *}"
}

# skill_recorded_hash <checksum-file> <filename> -> recorded hash or empty
skill_recorded_hash() {
	local sum_file="$1"
	local target_name="$2"
	[ -f "$sum_file" ] || return 0
	local line hash name
	while IFS= read -r line || [ -n "$line" ]; do
		line="${line%$'\r'}"
		[ -n "$line" ] || continue
		hash="${line%% *}"
		name="${line#"$hash"}"
		name="${name#"${name%%[![:space:]]*}"}"
		if [ "$name" = "$target_name" ]; then
			printf '%s\n' "$hash"
			return 0
		fi
	done <"$sum_file"
}

# install_skill_dir <src-dir> <dest-dir>
install_skill_dir() {
	local src_dir="$1"
	local dest_dir="${2%/}"
	if [ ! -f "$src_dir/SKILL.md" ]; then
		echo "==> Skill source not found, skipped: $src_dir/SKILL.md" >&2
		return 0
	fi

	mkdir -p "$dest_dir"
	local sum_file="$dest_dir/$SKILL_CHECKSUM_FILE"
	local tmp_sum="$dest_dir/$SKILL_CHECKSUM_FILE.tmp"
	: >"$tmp_sum"

	local src_file name dest_file new_file src_hash recorded_hash dest_hash
	for src_file in "$src_dir"/*.md; do
		[ -f "$src_file" ] || continue
		name="$(basename "$src_file")"
		dest_file="$dest_dir/$name"
		new_file="$dest_dir/$name.new"
		src_hash="$(skill_file_hash "$src_file")"
		recorded_hash="$(skill_recorded_hash "$sum_file" "$name")"

		if [ ! -f "$dest_file" ]; then
			cp "$src_file" "$dest_file"
			rm -f "$new_file"
			printf '%s  %s\n' "$src_hash" "$name" >>"$tmp_sum"
			echo "==> Installed skill file: $dest_file"
		else
			dest_hash="$(skill_file_hash "$dest_file")"
			if [ "$dest_hash" = "$src_hash" ]; then
				rm -f "$new_file"
				printf '%s  %s\n' "$src_hash" "$name" >>"$tmp_sum"
				echo "==> Skill file up to date: $dest_file"
			elif [ -n "$recorded_hash" ] && [ "$dest_hash" = "$recorded_hash" ]; then
				cp "$src_file" "$dest_file"
				rm -f "$new_file"
				printf '%s  %s\n' "$src_hash" "$name" >>"$tmp_sum"
				echo "==> Updated skill file: $dest_file"
			else
				cp "$src_file" "$new_file"
				if [ -n "$recorded_hash" ]; then
					printf '%s  %s\n' "$recorded_hash" "$name" >>"$tmp_sum"
				fi
				echo "==> Kept changed skill file: $dest_file (new version written to $new_file)"
			fi
		fi
	done

	mv -f "$tmp_sum" "$sum_file"
}

# uninstall_skill_dir <dest-dir>
uninstall_skill_dir() {
	local dir="${1%/}"
	if [ -L "$dir" ]; then
		echo "==> Removing skill link: $dir"
		rm "$dir"
		return 0
	fi
	if [ ! -d "$dir" ]; then
		echo "==> No skill at $dir"
		return 0
	fi

	local sum_file="$dir/$SKILL_CHECKSUM_FILE"
	local entry name recorded current
	for entry in "$dir"/* "$dir"/.*; do
		[ -e "$entry" ] || [ -L "$entry" ] || continue
		name="$(basename "$entry")"
		case "$name" in
			. | .. | "$SKILL_CHECKSUM_FILE") continue ;;
			*.new)
				rm -f "$entry"
				continue
				;;
		esac
		if [ -f "$entry" ] && [ ! -L "$entry" ]; then
			recorded="$(skill_recorded_hash "$sum_file" "$name")"
			if [ -n "$recorded" ]; then
				current="$(skill_file_hash "$entry")"
				if [ "$current" = "$recorded" ]; then
					rm -f "$entry"
					continue
				fi
			fi
		fi
		echo "==> Kept skill file: $entry"
	done

	rm -f "$sum_file"
	if rmdir "$dir" 2>/dev/null; then
		echo "==> Removed skill folder: $dir"
	else
		echo "==> Kept non-empty skill folder: $dir"
	fi
}
