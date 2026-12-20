#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
destination="Config/GoogleService-Info.plist"
source="${1:-$destination}"
if [ ! -f "$source" ]; then
    echo "Pass the absolute path to the iOS GoogleService-Info.plist for this app." >&2
    exit 1
fi
read_value() { /usr/libexec/PlistBuddy -c "Print :$1" "$source"; }
if [ "$(read_value BUNDLE_ID)" != 'uk.co.itsnoahevans.prescriptions' ]; then
    echo "The Firebase bundle ID must match uk.co.itsnoahevans.prescriptions." >&2
    exit 1
fi
for key in API_KEY GOOGLE_APP_ID PROJECT_ID STORAGE_BUCKET CLIENT_ID GCM_SENDER_ID; do
    test -n "$(read_value "$key")" || { echo "Missing $key" >&2; exit 1; }
done
scheme=$(read_value REVERSED_CLIENT_ID)
case "$scheme" in
    ''|*[!A-Za-z0-9.-]*) echo "Invalid reversed client ID." >&2; exit 1 ;;
esac
if [ ! "$source" -ef "$destination" ]; then
    cp "$source" "$destination"
fi
printf 'GOOGLE_CALLBACK_SCHEME = %s\nACCOUNT_CONFIG_INPUT = $(SRCROOT)/Config/GoogleService-Info.plist\n' "$scheme" > Config/Account.xcconfig
printf 'Configured native sign-in. Local account files are ignored by Git.\n'
