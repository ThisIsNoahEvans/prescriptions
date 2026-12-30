#!/bin/bash
# Start disposable Auth, Firestore and Storage instances with this repo's rules.
set -eu
cd "$(dirname "$0")/.."
if [[ -z "${JAVA_HOME:-}" && -x /opt/homebrew/opt/openjdk@25/bin/java ]]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@25
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
  if [[ ! -x "$JAVA_HOME/bin/java" ]]; then
    echo "CloudTests require JDK 25 or newer. Set JAVA_HOME to a valid JDK directory." >&2
    exit 1
  fi
  export PATH="$JAVA_HOME/bin:$PATH"
fi
if ! java_version=$(java -version 2>&1) ||
  ! [[ "$java_version" =~ ^(openjdk|java)[[:space:]]version[[:space:]]\"([0-9]+) ]] ||
  (( BASH_REMATCH[2] < 25 )); then
  echo "CloudTests require JDK 25 or newer for Firebase CLI 16. Install JDK 25+ or set JAVA_HOME to it." >&2
  exit 1
fi
scratch="$PWD/.work/emulators"
mkdir -p "$scratch"
cp ../firestore.rules ../storage.rules "$scratch/"
cat > "$scratch/firebase.json" <<'JSON'
{
  "firestore": [{"database": "prescriptions", "rules": "firestore.rules"}],
  "storage": {"rules": "storage.rules"},
  "emulators": {
    "ui": {"enabled": false},
    "auth": {"host": "127.0.0.1", "port": 19699},
    "firestore": {"host": "127.0.0.1", "port": 18680, "websocketPort": 19680},
    "storage": {"host": "127.0.0.1", "port": 19619},
    "hub": {"host": "127.0.0.1", "port": 19640},
    "logging": {"host": "127.0.0.1", "port": 19650}
  }
}
JSON
cd "$scratch"
firebase emulators:exec --config firebase.json --project demo-prescriptions --only auth,firestore,storage \
  'cd ../.. && xcodebuild -project Prescriptions.xcodeproj -scheme CloudTests -destination "platform=macOS,arch=arm64" -derivedDataPath "$PWD/.work/DerivedData" -clonedSourcePackagesDirPath "$PWD/.work/Packages" -jobs 4 CODE_SIGNING_ALLOWED=NO RUN_FIREBASE_TESTS=YES test'
