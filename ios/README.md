# Prescriptions for iPhone

To run the app on an iPhone simulator, open `Prescriptions.xcodeproj` in Xcode and choose the **Prescriptions** scheme. The app runs on iOS 18 and later. Xcode resolves the packages on first build, which can take a while. For a physical phone, select your development team in Signing & Capabilities. The build here used Xcode 27.3.

You can try the app without a Firebase account. Choose **Use This iPhone Only** and add a fictional pack of 28 tablets with a daily amount of one. Set today as the start date and enter 28 as the starting supply. You should see 27 left after today. Log one more pack and check that the preview shows 55 before you save. When you close the app and open it again, both the delivery and the new total should still be there.

The local library stays on the phone, outside backups. Removing the app deletes that library. Signing in switches to separate account records. To return to the local library, sign out and choose **Use This iPhone Only** again.

## Connect an account

Run the following from `ios/` with Node and the Firebase CLI installed. Sign in to the CLI with an account that can read the iOS registration in the repository’s default Firebase project.

```sh
Scripts/configure.sh --firebase
```

If you use several CLI accounts, set `FIREBASE_ACCOUNT` to the authorised email address for this command. You can also supply your own iOS configuration file for the same bundle identifier.

```sh
Scripts/configure.sh /absolute/path/to/GoogleService-Info.plist
```

The script checks for `uk.co.itsnoahevans.prescriptions` and prepares two ignored files in `Config/`. Keep the plist and `Account.xcconfig` out of Git. Rebuild to pick up the Google callback scheme. A configured build talks to the selected Firebase project, so signing in and saving changes there edits real records. Use a separate test project for account and deletion tests. The app expects email and Google sign-in, authenticator MFA, the named Firestore database `prescriptions` and the existing Storage layout and rules. Verify your email before opening an account library.

## When the phone goes offline

The app saves each delivery on the phone even when you have no signal. Once you’re back online, open **Settings → Sync** to see what’s reached your account. A prescription can appear on the website while its photos are still uploading.

If you logged a delivery wrongly, tap it under **Delivery history** to correct or remove it. The history keeps the first entry. This works offline too, and syncs after the delivery itself.

Editing the same note offline and on the website can leave two different copies. You can discard just the failed edit and keep a delivery you logged afterwards. You’ll see any changes that depended on the edit in the queue for review. If your session expires, sign back in to the same account to resume syncing.

## Stock estimates and reminders

Open a daily prescription and tap **Pause Tracking** to hold the count after today’s use and stop reminders. Deliveries still count. **Resume Tracking** restores reminders and daily deductions restart tomorrow. Account changes reach other devices after sync. Open the app to refresh alerts after pausing on the web.

**Mark as Ordered** records when you ordered a prescription. Until the delivery arrives, reorder prompts and reorder notifications for it stop; the last covered day still notifies you. Change the date or cancel the order on the prescription's screen. If nothing is logged within the delivery time, the prompts come back. It works offline and syncs like other edits.

The count includes today’s use. A future delivery appears in the calendar and only changes the balance when its date arrives. When a pack runs out on Monday and the next one arrives on Friday, the app starts counting the new pack from Friday. See [worked examples](PLAN.md#calendar-examples) for fractional amounts and dates around a clock change.

**Settings → Reminders** schedules up to 60 upcoming dates on this phone. It combines reminders that fall on the same day and keeps medication names off the Lock Screen. Opening the app refreshes the schedule. Local notifications and account emails run independently.

## Checks

Run `swift test` in `ios/` to check the app’s core logic, including the stock estimates and what happens when a sync fails halfway through.

To test against Firebase locally on Apple silicon, install JDK 25 or newer and Firebase CLI 16, then run `Scripts/test-cloud.sh` from `ios/`. The script uses `JAVA_HOME` when set, then Homebrew’s `openjdk@25` if installed, then `java` on your PATH. It starts the Auth, Firestore and Storage emulators with this repository’s rules and uses a disposable account in `demo-prescriptions`. You don’t need the account plist to run these tests.

For changes under `ios/`, CI runs the full UI suite after the simulator build. Run `Scripts/test-ui.sh` from `ios/` with Xcode, jq and an installed iPhone simulator to reproduce it locally. To choose a specific iPhone simulator, use **Product → Test** in the **Prescriptions** scheme. The UI tests use a temporary library and skip cloud sign-in and notifications. [The device checklist](https://github.com/ThisIsNoahEvans/prescriptions/issues/59) covers the checks that need a signed build or a real phone. [Login options for App Store distribution](https://github.com/ThisIsNoahEvans/prescriptions/issues/60) still need a release decision.

The Xcode project is checked in. After changing target membership, run `xcodegen generate` from this directory using XcodeGen 2.49.1 and commit the updated project with `project.yml`.

### SwiftUI keyboard toolbar warning (#184)

When the software keyboard first appears in New Prescription, SwiftUI can log
“Invalid frame dimension (negative or non-finite).” This occurred on the iOS
26.5 and 27.3 simulators at both standard and accessibility text sizes. On
26.5 the first fault in the incomplete-entry test starts in SwiftUICore
(+7261016, +7251140), then SwiftUI (+11399020), before returning to
SwiftUICore. These offsets are specific to build 23F77.

To reproduce on 27.3, present this view in a sheet and tap Name with the
software keyboard enabled.

```swift
import SwiftUI

struct KeyboardExample: View {
    @State private var name = ""

    var body: some View {
        NavigationStack {
            Form { TextField("Name", text: $name) }
                .toolbar {
                    ToolbarItem(placement: .keyboard) { Button("Done") {} }
                }
        }
    }
}
```

Relaunch without the toolbar and repeat. The warning disappeared in that
control run. Both the single button above and the editor’s group with a
spacer triggered it without any explicit frame sizes. Keep the keyboard
dismissal action for number pads. When checking a new runtime, compare the
two cases and run the incomplete-entry and both number-row label tests.
Inspect the runtime warnings separately from the assertion results.
