#!/usr/bin/env bash
set -euo pipefail
[[ "$FINGERPRINT" =~ ^[A-F0-9]{40}$ ]]
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
trap 'rm -rf "$GNUPGHOME"' EXIT
printf '%s\n' "$SIGNING_KEY" | gpg --batch --import
unset SIGNING_KEY
gpg --batch --local-user "$FINGERPRINT" --armor --detach-sign sha256sums.txt
gpg --batch --verify sha256sums.txt.asc sha256sums.txt
