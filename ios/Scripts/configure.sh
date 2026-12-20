#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
destination="Config/GoogleService-Info.plist"
source="${1:-$destination}"
if [ "$source" = "--firebase" ]; then
    command -v firebase >/dev/null && command -v node >/dev/null || {
        echo "Install Node and the Firebase CLI, then sign in to Firebase." >&2
        exit 1
    }
    project=$(node -p "JSON.parse(require('fs').readFileSync('../.firebaserc','utf8')).projects.default")
    set -- --project "$project"
    if [ -n "${FIREBASE_ACCOUNT:-}" ]; then set -- "$@" --account "$FIREBASE_ACCOUNT"; fi
    temporary=$(mktemp -d "$PWD/Config/.firebase.XXXXXXXX")
    trap 'rm -f "$temporary/apps.json" "$temporary/GoogleService-Info.plist"; rmdir "$temporary"' EXIT
    firebase apps:list IOS "$@" --json > "$temporary/apps.json" || {
        echo "Sign in with an account that can read the Firebase iOS apps for this project." >&2
        exit 1
    }
    app=$(node - "$temporary/apps.json" <<'NODE'
const apps = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8')).result
const matching = apps.filter(app => app.bundleId === 'uk.co.itsnoahevans.prescriptions' && app.state === 'ACTIVE')
if (matching.length !== 1) {
  console.error('Expected one active Firebase iOS app with the Prescriptions bundle ID.')
  process.exit(1)
}
process.stdout.write(matching[0].appId)
NODE
    )
    source="$temporary/GoogleService-Info.plist"
    firebase apps:sdkconfig IOS "$app" "$@" --out "$source" > /dev/null
elif [ ! -f "$source" ]; then
    echo "Pass --firebase or the absolute path to the iOS GoogleService-Info.plist." >&2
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
chmod 600 "$destination" Config/Account.xcconfig
printf 'Configured native sign-in. Local account files are ignored by Git.\n'
