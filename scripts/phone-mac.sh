#!/usr/bin/env bash
# Runs on GitHub's Mac: serves the page of the checkout in page/, opens it on an iPhone and takes the steps in $STEPS.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$PWD/out
mkdir -p "$out"
# GitHub waits for every program that is left.
trap 'pkill -P $$ || true; pkill -f preview-page.mjs || true' EXIT
since() { echo "$1 after ${SECONDS} s"; }

read -ra settings <<<"${PREVIEW:-}"
for setting in ${settings[@]+"${settings[@]}"}; do
  [[ $setting =~ ^PREVIEW_[A-Z_]+= ]] || { echo "Not a setting of the preview: $setting" >&2; exit 2; }
done
(cd page && npm ci --ignore-scripts --no-audit --no-fund)
since "Page installed"
(cd page && exec env ${settings[@]+"${settings[@]}"} node scripts/preview-page.mjs 4173) >"$out/page.log" 2>&1 &

xcodegen --version >/dev/null 2>&1 || HOMEBREW_NO_AUTO_UPDATE=1 brew install -q xcodegen
since "XcodeGen installed"
(cd test/iphone && xcodegen generate -q)
xcodebuild build-for-testing -quiet -project test/iphone/Steps.xcodeproj -scheme Steps \
  -destination "generic/platform=iOS Simulator" -derivedDataPath .build
since "Test built"
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false

# A full iPhone starts some thirty widgets and wallpapers of 150 to 370 MB each, which swamp this Mac of 7 GB for ten
# minutes. An empty folder over each leaves them out. iOS 27.0 lies there as a plain disk image; 27.2 wasn't tried.
ios=$(xcrun simctl list runtimes -j | jq -c '[.runtimes[] | select(.identifier | endswith("iOS-27-0"))][0]')
root=$(jq -r .runtimeRoot <<<"$ios")
find "$root/Applications" "$root/System/Library" -maxdepth 7 -name '*.appex' 2>/dev/null |
  grep -iE 'widget|poster|NewsToday|NewsTag' | grep -vE '/(Mercury|Null|Loading|Legacy|Collections)Poster' |
  while read -r extra; do sudo mount_tmpfs -s 64k "$extra"; done
sudo mdutil -a -i off >/dev/null
since "Widgets left out"

phone=$(xcrun simctl create phone "iPhone 18 Pro" "$(jq -r .identifier <<<"$ios")")
xcrun simctl boot "$phone"
xcrun simctl bootstatus "$phone" -b >/dev/null
since "Phone started"
# Else iOS explains its keyboard over it the first time.
xcrun simctl spawn "$phone" defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true
xcrun simctl ui "$phone" appearance "${APPEARANCE:-dark}"
until curl -sf -o /dev/null localhost:4173; do
  if [[ -z $(jobs -rp) ]]; then cat "$out/page.log"; exit 1; fi
  sleep 1
done
since "Page served: $(head -1 "$out/page.log")"
xcrun simctl openurl "$phone" http://localhost:4173/

{
  until [[ -e $out/ready ]]; do sleep 0.1; done
  xcrun simctl io "$phone" recordVideo --codec h264 "$out/steps.mp4" 2>"$out/recording.log" &
  recorder=$!
  until grep -q "Recording started" "$out/recording.log"; do sleep 0.1; done
  touch "$out/recording"
  until [[ -e $out/done ]]; do sleep 0.1; done
  kill -INT "$recorder"
  wait "$recorder"
} &
watcher=$!

status=0
TEST_RUNNER_OUT=$out TEST_RUNNER_STEPS=$STEPS \
  xcodebuild test-without-building -project test/iphone/Steps.xcodeproj -scheme Steps \
  -destination "id=$phone" -derivedDataPath .build -collect-test-diagnostics never >"$out/xcodebuild.log" 2>&1 || status=$?
grep -E "STEP |error:" "$out/xcodebuild.log" || true
if [[ -e $out/done ]]; then wait "$watcher" || true; else kill "$watcher"; fi
rm -f "$out"/{ready,recording,done}
since "Done"
exit "$status"
