import SwiftUI
import GoogleSignIn

@main
struct PrescriptionsApp: App {
    @State private var session = AppSession()
    @State private var privacy = PrivacyScreen()
    @Environment(\.scenePhase) private var scene

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .tint(Color("AccentColor"))
                .task { session.start() }
                .onOpenURL { url in
                    if session.accounts?.googleAvailable == true { _ = GIDSignIn.sharedInstance.handle(url) }
                }
                .onChange(of: scene, initial: true) { _, phase in
                    if phase == .background { session.background() }
                    privacy.update(phase: phase, session: session)
                    if phase == .active {
                        session.endBackgroundTime()
                        session.foreground()
                    }
                }
                .onChange(of: session.finishingChanges) {
                    if !session.finishingChanges { session.endBackgroundTime() }
                }
                .onChange(of: session.locked) {
                    privacy.update(phase: scene, session: session)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
                    session.protectedData(false)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
                    session.protectedData(true)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
                    session.foreground()
                }
                .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
                    session.foreground()
                }
                .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in
                    session.foreground()
                }
        }
    }
}

struct RootView: View {
    @Environment(AppSession.self) private var session

    var body: some View {
        @Bindable var session = session
        Group {
            if let error = session.loadFailure {
                ContentUnavailableView {
                    Label("Can’t open prescriptions", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("Try Again") { session.restore() }
                }
            } else if session.restoring {
                ProgressView("Opening prescriptions")
            } else if let accounts = session.accounts, accounts.access == .verifyEmail {
                EmailVerificationView(accounts: accounts)
            } else if let tracker = session.tracker {
                LibraryTabs()
                    .environment(tracker)
                    .id(ObjectIdentifier(tracker))
                    .onChange(of: tracker.library) { session.refreshAlerts() }
                    .onChange(of: tracker.journal.reminders) { session.refreshAlerts() }
            } else {
                WelcomeView()
            }
        }
        .opacity(session.locked ? 0 : 1)
        .accessibilityHidden(session.locked)
        .allowsHitTesting(!session.locked)
        .overlay { if session.locked { PrivacyCover(showUnlock: true) } }
        .notice($session.message)
    }
}

struct LibraryTabs: View {
    var body: some View {
        TabView {
            Tab("Prescriptions", systemImage: "pills.fill") { PrescriptionList() }
            Tab("Calendar", systemImage: "calendar") { CalendarScreen() }
            Tab("Settings", systemImage: "gearshape") { SettingsScreen() }
        }
    }
}

struct ActionLabel: View {
    private let title: LocalizedStringKey
    private let systemImage: String

    init(_ title: LocalizedStringKey, systemImage: String) {
        self.title = title
        self.systemImage = systemImage
    }

    var body: some View {
        Label { Text(title) } icon: {
            Image(systemName: systemImage).foregroundStyle(Color.actionBlue)
        }
    }
}

extension Text {
    static func fieldHint(_ value: String) -> Text {
        Text(value).foregroundColor(.supportingText)
    }
}

extension View {
    func saveAppearance() -> some View {
        buttonStyle(.borderless).fontWeight(.semibold).tint(Color.actionBlue)
    }

    func notice(_ message: Binding<String?>, title: String = "Prescriptions") -> some View {
        alert(title, isPresented: Binding(get: { message.wrappedValue != nil }, set: {
            if !$0 { message.wrappedValue = nil }
        })) {
            Button("OK", role: .cancel) { message.wrappedValue = nil }
        } message: {
            Text(message.wrappedValue ?? "")
        }
    }

    func formKeyboard() -> some View {
        scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                                        to: nil, from: nil, for: nil)
                    }
                }
            }
    }
}

struct WelcomeView: View {
    @Environment(AppSession.self) private var session
    @State private var signIn: SignInMode?

    var body: some View {
        ScrollView {
            VStack(spacing: 26) {
                VStack(spacing: 12) {
                    Image("Mark")
                        .resizable().scaledToFit().frame(width: 128, height: 112)
                        .accessibilityHidden(true)
                    Text("Prescriptions").font(.largeTitle.bold())
                    Text("See when to reorder and keep track of each delivery.")
                        .font(.title3).foregroundStyle(Color.supportingText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 48)
                VStack(alignment: .leading, spacing: 18) {
                    Label("Check how long each pack will last", systemImage: "pills")
                    Label("Plan orders on a calendar", systemImage: "calendar")
                    Label("Get private reminders on this iPhone", systemImage: "bell")
                }
                .labelStyle(WelcomeLabel())
                .padding(.vertical, 10)
                VStack(spacing: 10) {
                    if session.accounts != nil {
                        Button { signIn = .signIn } label: {
                            Text("Sign In").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        Button("Create Account") { signIn = .register }
                            .frame(minHeight: 44)
                    }
                    Button { session.useDevice() } label: {
                        Label("Use This iPhone Only", systemImage: "iphone")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("use-device")
                    Text("On-device records stay separate from your account. Deleting the app removes them.")
                        .font(.footnote).foregroundStyle(Color.supportingText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .controlSize(.large)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: 420)
            .padding(26)
            .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .sheet(item: $signIn) { mode in
            if let accounts = session.accounts {
                AuthenticationView(accounts: accounts, mode: mode)
            }
        }
    }

    private struct WelcomeLabel: LabelStyle {
        func makeBody(configuration: Configuration) -> some View {
            HStack(spacing: 14) {
                configuration.icon.font(.title2).foregroundStyle(.tint).frame(width: 28)
                configuration.title.multilineTextAlignment(.leading)
            }
        }
    }
}
