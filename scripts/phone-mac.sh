#!/usr/bin/env bash
# Runs on GitHub's Mac. settle: makes an iPhone that has done what iOS does when it is new, and leaves it in .phone.
# steps: serves the page of the checkout in page/, opens it on that iPhone and takes the steps in $STEPS.
set -euo pipefail
cd "$(dirname "$0")/.."
since() { echo "$1 after ${SECONDS} s"; }
devices=~/Library/Developer/CoreSimulator/Devices

# Waits until the processors were half idle <$1> times in a row, or for <$2> seconds: while iOS starts, a tap can take
# ten seconds and the page minutes.
settled() {
  local calm=0 until=$((SECONDS + $2)) idle
  while ((SECONDS < until && calm < $1)); do
    idle=$(top -l 2 -n 0 -s 5 | awk '/CPU usage/ {idle = $7} END {print int(idle)}')
    if ((idle > 50)); then calm=$((calm + 1)); else calm=0; fi
    sleep 3
  done
  since "Calm $calm times, $idle% idle"
}

# The Mac's own search and Finder look into everything that is new on it.
sudo launchctl bootout system /System/Library/LaunchDaemons/com.apple.metadata.mds.plist || true
launchctl bootout "gui/$UID/com.apple.Finder" || true

# A full iPhone starts some thirty widgets and wallpapers of 150 to 370 MB each, which swamp this Mac of 7 GB for ten
# minutes. An empty folder over each leaves them out.
runtime=com.apple.CoreSimulator.SimRuntime.iOS-27-2
shopt -s nullglob
xcrun simctl list runtimes -j | jq -er --arg id "$runtime" '.runtimes[] | select(.identifier == $id) | .runtimeRoot' |
  while read -r root; do
    for extra in "$root"/Applications/*.app/{PlugIns,Extensions}/*.appex \
      "$root"/System/Library/{ExtensionKit/Extensions,LocationBundles,PrivateFrameworks/*.framework/PlugIns,CoreServices/*.app/Extensions}/*.appex; do
      name=$(basename "$extra")
      if [[ $name =~ Widget|Poster|NewsToday|NewsTag && ! $name =~ ^(Mercury|Null|Loading|Legacy|Collections)Poster ]]; then
        sudo mount_tmpfs -o nobrowse -s 64k "$extra"
      fi
    done
  done
mount | grep -c ^tmpfs
since "Widgets left out"

if [[ $1 == settle ]]; then
  phone=$(xcrun simctl create phone "iPhone 18 Pro" "$runtime")
  xcrun simctl boot "$phone"
  xcrun simctl bootstatus "$phone" -b >/dev/null
  # Else iOS explains its keyboard over it the first time.
  xcrun simctl spawn "$phone" defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true
  since "Phone started"
  settled 4 1200
  xcrun simctl shutdown "$phone"
  mkdir .phone
  mv "$devices/$phone" .phone/device
  since "Phone settled"
  exit
fi

out=$PWD/out
mkdir -p "$out"
# GitHub waits for every program that is left.
trap 'pkill -P $$ || true; pkill -f preview-page.mjs || true' EXIT

read -ra settings <<<"${PREVIEW:-}"
for setting in ${settings[@]+"${settings[@]}"}; do
  [[ $setting =~ ^PREVIEW_[A-Z_]+= ]] || { echo "Not a setting of the preview: $setting" >&2; exit 2; }
done
(cd page && npm ci --ignore-scripts --no-audit --no-fund)
since "Page installed"
(cd page && exec env ${settings[@]+"${settings[@]}"} node scripts/preview-page.mjs 4173) >"$out/page.log" 2>&1 &
until curl -sf -o /dev/null localhost:4173; do
  if [[ -z $(jobs -rp) ]]; then cat "$out/page.log"; exit 1; fi
  sleep 1
done
since "Page served: $(head -1 "$out/page.log")"

xcodegen --version >/dev/null 2>&1 || HOMEBREW_NO_AUTO_UPDATE=1 brew install -q xcodegen
(cd test/iphone && xcodegen generate -q)
xcodebuild build-for-testing -quiet -project test/iphone/Steps.xcodeproj -scheme Steps \
  -destination "generic/platform=iOS Simulator" -derivedDataPath .build
since "Test built"

defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
phone=$(plutil -extract UDID raw .phone/device/device.plist)
mkdir -p "$devices"
mv .phone/device "$devices/$phone"
# It only looks for iPhones as it starts.
killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
xcrun simctl boot "$phone"
xcrun simctl bootstatus "$phone" -b >/dev/null
xcrun simctl ui "$phone" appearance "${APPEARANCE:-dark}"
since "Phone started"
# agent-default (not a user rule): 2027-01-01
settled 3 480
xcrun simctl openurl "$phone" http://localhost:4173/
settled 2 60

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
