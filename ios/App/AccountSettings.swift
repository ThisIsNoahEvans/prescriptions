import SwiftUI

struct AccountSettings: View {
    private enum Action: Identifiable {
        case activate, removeFactor(String), unlink(String), erase
        var id: String {
            switch self {
            case .activate: "activate"
            case .removeFactor(let factor): "factor-\(factor)"
            case .unlink(let provider): "unlink-\(provider)"
            case .erase: "erase"
            }
        }
    }

    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    let accounts: AccountService
    @State private var authMode: SignInMode?
    @State private var pending: Action?
    @State private var confirmedEnrollment = false
    @State private var enrol = false
    @State private var message: String?
    @State private var busy = false
    @State private var deleteText = ""
    @State private var confirmDelete = false
    @State private var removing: Action?

    var body: some View {
        Form {
            if let details = accounts.details {
                Section("Email address") {
                    Text(details.email).textSelection(.enabled)
                    if details.verified {
                        Label("Verified", systemImage: "checkmark.seal")
                    } else {
                        Button("Send Verification Email") {
                            run {
                                try await accounts.verifyEmail()
                                message = "Check your inbox for the verification link."
                            }
                        }
                        Button("I’ve Verified My Email") {
                            run { try await accounts.refresh() }
                        }
                    }
                }
                Section {
                    ForEach(["password", "google.com"], id: \.self) { provider in
                        let password = provider == "password"
                        if details.providers.contains(provider) {
                            HStack {
                                Label(password ? "Email and password" : "Google",
                                      systemImage: password ? "key" : "person.crop.circle")
                                Spacer()
                                if details.providers.isSuperset(of: ["password", "google.com"]) {
                                    Button("Unlink", role: .destructive) { removing = .unlink(provider) }
                                        .buttonStyle(.borderless)
                                        .accessibilityLabel(password ? "Unlink password" : "Unlink Google")
                                }
                            }
                        } else if password {
                            Button("Add Email and Password") { authMode = .linkPassword }
                        } else if accounts.googleAvailable {
                            Button("Link Google Account") {
                                run { try await accounts.link(try await accounts.googleCredential()) }
                            }
                        }
                    }
                    if details.providers.contains("password") {
                        Button("Send Password Reset Email") {
                            run {
                                try await accounts.reset(details.email)
                                message = "Check your inbox for a password reset link."
                            }
                        }
                    }
                } header: {
                    Text("Sign-in methods")
                } footer: {
                    Text("Keep at least one sign-in method connected.")
                }

                Section {
                    if details.factors.isEmpty {
                        Button("Set Up Authenticator") { reauthenticate(.activate) }.disabled(!details.verified)
                    } else {
                        ForEach(details.factors) { factor in
                            Button("Remove \(factor.name)", role: .destructive) { removing = .removeFactor(factor.id) }
                        }
                    }
                } header: {
                    Text("Two-factor authentication")
                } footer: {
                    Text(details.verified ? "Use your authenticator app to confirm sign-in with a six-digit code." :
                         "Verify your email before setting up an authenticator.")
                }

                Section {
                    if tracker.pendingCount > 0 {
                        NavigationLink("Resolve pending changes before deleting", destination: SyncScreen())
                    }
                    TextField("Type DELETE", text: $deleteText, prompt: .fieldHint("Type DELETE"))
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    Button("Delete Account", role: .destructive) { confirmDelete = true }
                        .disabled(deleteText != "DELETE" || tracker.pendingCount != 0 || tracker.transferring || !tracker.online)
                } header: {
                    Text("Permanently delete account")
                } footer: {
                    Text("Removes your sign-in, prescriptions, delivery history, categories, reminder settings and linked photos. Unrecognised or previously unlinked files may remain in storage. A separate on-device library is unaffected.")
                }
                if busy { ProgressView("Updating account") }
            }
        }
        .disabled(busy || tracker.deletingAccount)
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { try? await accounts.refresh() }
        .task { try? await accounts.refresh() }
        .alert("Remove this sign-in method?", isPresented: Binding(get: { removing != nil }, set: {
            if !$0 { removing = nil }
        }), presenting: removing) { action in
            Button("Continue", role: .destructive) { reauthenticate(action) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("You’ll need to confirm your identity before this method is removed.")
        }
        .alert("Permanently delete your account?", isPresented: $confirmDelete) {
            Button("Confirm and Delete", role: .destructive) { reauthenticate(.erase) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Once you confirm your identity, deletion starts on every device. This cannot be undone.")
        }
        .sheet(item: $authMode, onDismiss: {
            pending = nil
            if confirmedEnrollment {
                confirmedEnrollment = false
                enrol = true
            }
        }) { mode in
            AuthenticationView(accounts: accounts, mode: mode) {
                guard mode == .confirm, let pending else { return }
                switch pending {
                case .activate: confirmedEnrollment = true
                case .removeFactor(let id): try await accounts.removeFactor(id)
                case .unlink(let provider): try await accounts.unlink(provider)
                case .erase: try await session.deleteAccount(accounts, tracker: tracker)
                }
            }
        }
        .sheet(isPresented: $enrol) { EnrolAuthenticator(accounts: accounts) }
        .notice($message, title: "Account")
    }

    private func reauthenticate(_ action: Action) {
        pending = action
        authMode = .confirm
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await operation() } catch { message = friendlyError(error) }
        }
    }
}
