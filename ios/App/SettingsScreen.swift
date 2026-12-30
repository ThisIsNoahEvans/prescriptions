import SwiftUI

struct SettingsScreen: View {
    @Environment(AppSession.self) private var session
    @Environment(Tracker.self) private var tracker
    @State private var signOut = false
    @State private var leaveDevice = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if tracker.cloud, let accounts = session.accounts, let account = accounts.details {
                    Section {
                        NavigationLink {
                            AccountSettings(accounts: accounts)
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(account.email).lineLimit(2)
                                    Text(account.verified ? "Account and security" : "Verify your email address")
                                        .font(.footnote).foregroundStyle(Color.supportingText)
                                }
                            } icon: {
                                Image(systemName: "person.crop.circle.fill").font(.title).foregroundStyle(Color.actionBlue)
                            }
                        }
                        NavigationLink { SyncScreen() } label: { SyncLabel() }
                    }
                } else {
                    Section {
                        ActionLabel("On this iPhone", systemImage: "iphone")
                        if session.accounts != nil {
                            Button("Sign In or Create Account") { leaveDevice = true }
                        }
                    } footer: {
                        Text("These prescriptions are separate from any account. They are not backed up and will be lost if you delete the app.")
                    }
                }

                Section {
                    NavigationLink { CategoriesScreen() } label: {
                        ActionLabel("Categories", systemImage: "tag")
                    }
                    NavigationLink { AlertSettings() } label: {
                        ActionLabel("Reminders", systemImage: "bell.badge")
                    }
                    NavigationLink { ExportScreen() } label: {
                        ActionLabel("Export Data", systemImage: "square.and.arrow.up")
                    }
                    Toggle(isOn: Binding(get: { session.lockEnabled }, set: { value in
                        Task { await session.authenticate(enabling: value) }
                    })) {
                        ActionLabel("Require Face ID or Passcode", systemImage: "lock")
                    }
                    .disabled(session.authenticating)
                } footer: {
                    Text("App lock hides your prescriptions when you leave the app and asks you to unlock them when you return.")
                }
                Section {
                    ActionLabel("About estimates", systemImage: "info.circle").font(.headline)
                    Text("Supply is an estimate based on the amount you enter and the deliveries you record. It includes today’s use. Check your remaining tablets and follow your prescription label.")
                    Text("Future deliveries only count when their date arrives. A gap in supply doesn’t use tablets from the next pack.")
                }
                if tracker.cloud {
                    Section {
                        Button("Sign Out", role: .destructive) { signOut = true }
                            .disabled(tracker.deletingAccount)
                    }
                }
            }
            .navigationTitle("Settings")
            .alert("Sign out?", isPresented: $signOut) {
                Button("Sign Out", role: .destructive) {
                    do { try session.signOut() } catch { self.error = friendlyError(error) }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Account records and reminders will be removed from this iPhone. Your account stays on the server.")
            }
            .alert("Leave this library?", isPresented: $leaveDevice) {
                Button("Continue") { session.showWelcome() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your library stays on this iPhone. Its reminders will pause while you’re away. Choose Use This iPhone Only to come back.")
            }
            .notice($error)
        }
    }
}

struct AlertSettings: View {
    @Environment(AppSession.self) private var session
    @Environment(Tracker.self) private var tracker
    @Environment(\.openURL) private var openURL
    @State private var error: String?
    @State private var requesting = false
    @State private var editDefaults = false

    var body: some View {
        let alerts = session.alerts
        let settings = tracker.journal.reminders
        Form {
            Section {
                Toggle("Local notifications", isOn: Binding(get: { settings.enabled }, set: { changeEnabled($0) }))
                    .disabled(requesting)
                if settings.enabled {
                    DatePicker("Remind me at", selection: time, displayedComponents: .hourAndMinute)
                    if alerts.denied {
                        Button("Open Notification Settings") {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                        }
                    }
                    if let failure = alerts.failure {
                        Text(failure)
                        Button("Try Again") { session.refreshAlerts() }
                    } else {
                        Text(alerts.scheduled == 1 ? "1 reminder scheduled" : "\(alerts.scheduled) reminders scheduled")
                            .foregroundStyle(Color.supportingText)
                    }
                    if alerts.omitted > 0 {
                        Text("The first 60 dates are scheduled. Open the app again to schedule the remaining \(alerts.omitted).")
                    }
                }
            } footer: {
                Text("Alerts cover your reminder days, reorder date, last covered day and expiry dates. Dates are combined into one notification. Medication names stay private.")
            }
            Section {
                LabeledContent("Days before last covered day",
                               value: tracker.library.defaults.map(String.init).joined(separator: ", "))
                Button("Edit Reminder Days") { editDefaults = true }
                    .sheet(isPresented: $editDefaults) { ReminderDaysEditor(current: tracker.library.defaults) }
            } header: {
                Text(tracker.cloud ? "Email and local reminders" : "Default reminders")
            } footer: {
                Text("10 means working days in England and Wales. Other values count calendar days.")
                Text(tracker.cloud ?
                     "Account defaults also control email reminders. Email uses the website estimate and may arrive on different dates. Switching off local notifications doesn’t disable email." :
                     "You can choose different days for each prescription.")
            }
        }
        .navigationTitle("Reminders")
        .navigationBarTitleDisplayMode(.inline)
        .notice($error, title: "Reminders")
    }

    private var time: Binding<Date> {
        Binding {
            let settings = tracker.journal.reminders
            return Calendar.current.date(bySettingHour: settings.hour, minute: settings.minute, second: 0, of: .now) ?? .now
        } set: { date in
            var settings = tracker.journal.reminders
            settings.hour = Calendar.current.component(.hour, from: date)
            settings.minute = Calendar.current.component(.minute, from: date)
            do { try tracker.saveReminders(settings) } catch { self.error = friendlyError(error) }
        }
    }

    private func changeEnabled(_ enabled: Bool) {
        guard !requesting else { return }
        requesting = true
        Task {
            defer { requesting = false }
            do {
                if enabled { _ = try await session.alerts.requestPermission() }
                var settings = tracker.journal.reminders
                settings.enabled = enabled
                try tracker.saveReminders(settings)
            } catch { self.error = friendlyError(error) }
        }
    }
}
