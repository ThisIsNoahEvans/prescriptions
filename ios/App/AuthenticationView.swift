import SwiftUI
import CoreImage.CIFilterBuiltins
@preconcurrency import FirebaseAuth
import GoogleSignInSwift

enum SignInMode: String, Identifiable {
    case signIn = "Sign In"
    case register = "Create Account"
    case reset = "Reset Password"
    case confirm = "Confirm Identity"
    case linkPassword = "Add Password"

    var id: Self { self }
    var newPassword: Bool { self == .register || self == .linkPassword }
}

/// Firebase can require a second factor for either sign-in or a sensitive
/// operation. Keep the same continuation through both steps.
struct AuthenticationView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    let accounts: AccountService
    @State var mode: SignInMode
    var completion: (@MainActor () async throws -> Void)?
    @State private var email = ""
    @State private var password = ""
    @State private var repeatPassword = ""
    @State private var code = ""
    @State private var factorID = ""
    @State private var challenge: SecondFactor?
    @State private var message: String?
    @State private var resetSent = false
    @State private var busy = false

    private var canUsePassword: Bool {
        mode != .confirm || accounts.details?.providers.contains("password") == true
    }

    private var canUseGoogle: Bool {
        accounts.googleAvailable && (mode == .signIn ||
            (mode == .confirm && accounts.details?.providers.contains("google.com") == true))
    }

    var body: some View {
        NavigationStack {
            Form {
                if let challenge {
                    Section {
                        if challenge.options.count > 1 {
                            Picker("Authenticator", selection: $factorID) {
                                ForEach(challenge.options) { Text($0.name).tag($0.id) }
                            }
                        }
                        CodeField(text: $code)
                        Button("Verify") { submit() }.disabled(code.count != 6)
                    } header: {
                        Text("Two-factor authentication")
                    } footer: {
                        Text("Enter the six-digit code from your authenticator app.")
                    }
                } else if resetSent {
                    Section {
                        Label("Check your email", systemImage: "envelope.open")
                        Text("If there’s an account for this address, you’ll receive a password reset link.")
                        Button("Return to Sign In") { mode = .signIn; resetSent = false }
                    }
                } else {
                    if mode == .confirm || mode == .linkPassword {
                        Section {
                            Text(accounts.details?.email ?? "Signed-in account").textSelection(.enabled)
                        } footer: {
                            Text(mode == .confirm ? "Sign in again to confirm this change." :
                                    "Use the same email address to sign in with a password.")
                        }
                    }
                    if canUsePassword {
                        Section {
                            if mode != .confirm && mode != .linkPassword {
                                TextField("Email address", text: $email, prompt: .fieldHint("Email address"))
                                    .textContentType(.username)
                                    .keyboardType(.emailAddress)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }
                            if mode != .reset {
                                SecureField(mode.newPassword ? "New password" : "Password", text: $password,
                                            prompt: .fieldHint(mode.newPassword ? "New password" : "Password"))
                                    .textContentType(mode.newPassword ? .newPassword : .password)
                                if mode.newPassword {
                                    SecureField("Confirm password", text: $repeatPassword, prompt: .fieldHint("Confirm password"))
                                        .textContentType(.newPassword)
                                }
                            }
                            Button(mode.rawValue) { submit() }
                                .disabled((mode != .reset && password.isEmpty) || Input.tidy(email).isEmpty)
                        } footer: {
                            if mode.newPassword { Text("Use at least six characters.") }
                            if mode == .reset { Text("We’ll send password reset instructions to your email address.") }
                        }
                    }
                    if canUseGoogle {
                        Section {
                            GoogleSignInButton(scheme: colorScheme == .dark ? .dark : .light, style: .wide) {
                                submit(google: true)
                            }
                            .frame(minHeight: 44)
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    }
                    if mode == .signIn {
                        Section {
                            Button("Forgot Password?") { password = ""; mode = .reset }
                            Button("Create Account") { password = ""; mode = .register }
                        }
                    } else if mode == .reset || mode == .register {
                        Button("Back to Sign In") { password = ""; repeatPassword = ""; mode = .signIn }
                    }
                }
                if busy { ProgressView("Please wait") }
            }
            .disabled(busy)
            .navigationTitle(challenge == nil ? mode.rawValue : "Verification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(busy)
                }
            }
            .formKeyboard()
            .notice($message, title: "Account")
            .onAppear {
                if mode == .confirm || mode == .linkPassword { email = accounts.details?.email ?? "" }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit(google: Bool = false) {
        guard !busy else { return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            do {
                let address = Input.tidy(email)
                if let challenge {
                    try await accounts.resolve(challenge, id: factorID, code: code)
                    self.challenge = nil
                    code = ""
                } else if mode == .reset {
                    try await accounts.reset(address)
                    resetSent = true
                    return
                } else {
                    if mode.newPassword {
                        guard password.count >= 6 else { throw TrackerError("Use at least six characters.") }
                        guard password == repeatPassword else { throw TrackerError("The passwords don’t match.") }
                    }
                    switch mode {
                    case .register:
                        let sent = try await accounts.register(email: address, password: password)
                        session.message = sent ? "We sent a verification link to your email address." :
                            "Your account was created. Tap Resend Verification Email to try again."
                    case .linkPassword:
                        try await accounts.link(EmailAuthProvider.credential(withEmail: address, password: password))
                    case .signIn, .confirm:
                        let credential = google ? try await accounts.googleCredential() :
                            EmailAuthProvider.credential(withEmail: address, password: password)
                        if let challenge = try await accounts.authenticate(credential, confirming: mode == .confirm) {
                            password = ""
                            self.challenge = challenge
                            factorID = challenge.options.first?.id ?? ""
                            return
                        }
                    case .reset: return
                    }
                }
                password = ""
                repeatPassword = ""
                if let completion { try await completion() }
                dismiss()
            } catch {
                if challenge != nil { code = "" }
                if (error as NSError).code != -5 { message = friendlyError(error) }
            }
        }
    }
}

struct EmailVerificationView: View {
    let accounts: AccountService
    @State private var busy = false
    @State private var message: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label("Check your inbox", systemImage: "envelope.open")
                        .font(.headline)
                    Text(accounts.details?.email ?? "").textSelection(.enabled)
                } footer: {
                    Text("Open the verification link in your email, then return here to access your prescriptions.")
                }
                Section {
                    Button("I’ve Verified My Email") {
                        run {
                            try await accounts.refresh()
                            if accounts.access == .verifyEmail {
                                message = "This address is still unverified. Open the latest link in your email and try again."
                            }
                        }
                    }
                    Button("Resend Verification Email") {
                        run {
                            try await accounts.verifyEmail()
                            message = "Check your inbox for the new link."
                        }
                    }
                    if busy { ProgressView("Please wait") }
                }
                Button("Sign Out", role: .destructive) {
                    do { try accounts.signOut() }
                    catch { message = friendlyError(error) }
                }
            }
            .disabled(busy)
            .navigationTitle("Verify Email")
            .notice($message, title: "Verify Email")
        }
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await operation() }
            catch { message = friendlyError(error) }
        }
    }
}

private struct CodeField: View {
    @Binding var text: String

    var body: some View {
        TextField("6-digit code", text: $text, prompt: .fieldHint("6-digit code"))
            .textContentType(.oneTimeCode)
            .keyboardType(.numberPad)
            .monospacedDigit()
            .onChange(of: text) { _, value in text = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6)) }
    }
}

struct EnrolAuthenticator: View {
    @Environment(\.dismiss) private var dismiss
    let accounts: AccountService
    @State private var secret: TOTPSecret?
    @State private var code = ""
    @State private var message: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                if let secret {
                    Section {
                        if let qr = qrImage(secret) {
                            Image(uiImage: qr)
                                .interpolation(.none).resizable().scaledToFit()
                                .frame(maxWidth: 226)
                                .padding(14)
                                .background(.white)
                                .frame(maxWidth: .infinity)
                                .accessibilityLabel("Authenticator QR code")
                        }
                        Text(secret.sharedSecretKey())
                            .font(.body.monospaced()).textSelection(.enabled)
                            .accessibilityLabel("Setup key, " + secret.sharedSecretKey().map(String.init).joined(separator: " "))
                    } header: {
                        Text("1. Add this account")
                    } footer: {
                        Text("Scan the code with an authenticator or enter the setup key manually. Keep the key private.")
                    }
                    Section("2. Check the code") {
                        CodeField(text: $code)
                        Button("Turn On Two-Factor Authentication") {
                            Task {
                                busy = true
                                defer { busy = false }
                                do {
                                    try await accounts.enroll(secret, code: code)
                                    self.secret = nil
                                    dismiss()
                                } catch { message = friendlyError(error) }
                            }
                        }
                        .disabled(busy || code.count != 6)
                    }
                } else if busy {
                    ProgressView("Preparing authenticator")
                } else {
                    Button("Try Again") { Task { await prepare() } }
                }
            }
            .navigationTitle("Authenticator")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
            }
            .formKeyboard()
            .task { if secret == nil { await prepare() } }
            .notice($message, title: "Authenticator")
        }
        .interactiveDismissDisabled(busy)
    }

    private func prepare() async {
        busy = true
        defer { busy = false }
        do { secret = try await accounts.startEnrollment() }
        catch { message = friendlyError(error) }
    }

    private func qrImage(_ secret: TOTPSecret) -> UIImage? {
        let label = (accounts.details?.email ?? "Account").addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        let url = secret.generateQRCodeURL(withAccountName: label ?? "Account", issuer: "Prescriptions")
        guard !url.isEmpty else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(url.utf8)
        guard let image = filter.outputImage?.transformed(by: .init(scaleX: 6, y: 6)),
              let cg = CIContext().createCGImage(image, from: image.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
