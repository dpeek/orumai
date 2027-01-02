#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ]; then
    printf '%s\n' 'Building Orumai for macOS requires a Mac.' >&2
    exit 1
fi

app_dir=$(cd "$(dirname "$0")" && pwd -P)
unset SDKROOT
if [ "$#" -eq 0 ]; then set -- build; fi
case "$1" in
    install|update|rollback)
        directory=${ORUMAI_APPLE_APPLICATIONS_DIR:-"$HOME/Applications"}
        mkdir -p "$directory"
        # A kernel lock cannot be left held by a crashed installer.
        exec /usr/bin/lockf -k -t 0 "$directory/.orumai-install.lock" \
            bun --no-env-file "$app_dir/scripts/mac.ts" "$@"
        ;;
    *)
        exec bun --no-env-file "$app_dir/scripts/mac.ts" "$@"
        ;;
esac
