import SwiftUI
import FirebaseCore
@preconcurrency import FirebaseAuth
@preconcurrency import FirebaseFirestore
@preconcurrency import FirebaseStorage
@preconcurrency import GoogleSignIn

struct AccountDetails: Equatable {
    struct Factor: Identifiable, Equatable {
        let id: String
        let name: String
    }

    let uid: String
    let email: String
    let verified: Bool
    let providers: Set<String>
    let factors: [Factor]

    init(_ user: User) {
        uid = user.uid
        email = user.email ?? ""
        verified = user.isEmailVerified
        providers = Set(user.providerData.map(\.providerID))
        factors = user.multiFactor.enrolledFactors.map {
            Factor(id: $0.uid, name: $0.displayName ?? "Authenticator")
        }
    }
}

struct SecondFactor {
    let resolver: MultiFactorResolver
    let expectedUID: String?
    var options: [AccountDetails.Factor] {
        resolver.hints.compactMap { hint in
            guard hint.factorID == PhoneMultiFactorInfo.TOTPMultiFactorID else { return nil }
            return .init(id: hint.uid, name: hint.displayName ?? "Authenticator")
        }
    }
}

@MainActor @Observable
final class AccountService {
    private let auth: Auth
    private let database: Firestore
    private let storage: Storage
    private let project: String
    private let bucket: String
    private var registration: AuthStateDidChangeListenerHandle?
    private(set) var details: AccountDetails?
    let googleAvailable: Bool
    var didChange: (() -> Void)?

    var access: AccountAccess {
        AccountAccess(uid: details?.uid, emailVerified: details?.verified == true)
    }

    init?(bundle: Bundle = .main) {
        guard let path = bundle.path(forResource: "GoogleService-Info", ofType: "plist"),
              let options = FirebaseOptions(contentsOfFile: path),
              options.bundleID == bundle.bundleIdentifier,
              let project = options.projectID, !project.isEmpty,
              let bucket = options.storageBucket, !bucket.isEmpty,
              let key = options.apiKey, !key.isEmpty else { return nil }
        FirebaseApp.configure(options: options)
        self.project = project
        self.bucket = bucket
        auth = Auth.auth()
        database = Firestore.firestore(database: "prescriptions")
        let settings = database.settings
        settings.cacheSettings = MemoryCacheSettings()
        database.settings = settings
        storage = Storage.storage()
        storage.maxUploadRetryTime = 30
        storage.maxDownloadRetryTime = 20
        storage.maxOperationRetryTime = 20

        let types = bundle.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        let schemes = types?.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] } ?? []
        if let client = options.clientID, !client.isEmpty,
           schemes.contains(client.split(separator: ".").reversed().joined(separator: ".")) {
            GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: client)
            googleAvailable = true
        } else {
            googleAvailable = false
        }
    }

    func observe() {
        guard registration == nil else { return }
        registration = auth.addStateDidChangeListener { [weak self] _, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.details = self.auth.currentUser.map(AccountDetails.init)
                self.didChange?()
            }
        }
    }

    func tracker(for uid: String, root: URL) throws -> Tracker {
        guard access == .verified(uid) else { throw TrackerError.noAccount }
        let remote = try FirebaseBackend(auth: auth, db: database, storage: storage, uid: uid, bucket: bucket)
        return try Tracker(root: root, workspace: .account(project: project, uid: uid), backend: remote)
    }

    func refresh() async throws {
        let user = try current()
        try await user.reload()
        // Refresh the claim before starting listeners or draining this UID’s
        // offline journal. A failed refresh leaves verification retryable.
        if access == .verifyEmail && user.isEmailVerified {
            _ = try await user.getIDToken(forcingRefresh: true)
        }
        guard auth.currentUser?.uid == user.uid else { throw TrackerError.noAccount }
        let previous = access
        details = AccountDetails(user)
        if access != previous { didChange?() }
    }

    private func current() throws -> User {
        guard let user = auth.currentUser, user.uid == details?.uid else { throw TrackerError.noAccount }
        return user
    }

    func register(email: String, password: String) async throws -> Bool {
        let result = try await auth.createUser(withEmail: email, password: password)
        do {
            try await result.user.sendEmailVerification()
            return true
        } catch { return false }
    }

    func verifyEmail() async throws { try await current().sendEmailVerification() }
    func reset(_ email: String) async throws { try await auth.sendPasswordReset(withEmail: email) }

    func googleCredential() async throws -> AuthCredential {
        guard googleAvailable,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }),
              var presenter = scene.keyWindow?.rootViewController else {
            throw TrackerError("Google sign-in isn’t configured for this build.")
        }
        while let presented = presenter.presentedViewController { presenter = presented }
        let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter)
        guard let token = result.user.idToken?.tokenString else {
            throw TrackerError("Google didn’t return a sign-in token. Please try again.")
        }
        return GoogleAuthProvider.credential(withIDToken: token, accessToken: result.user.accessToken.tokenString)
    }

    func authenticate(_ credential: AuthCredential, confirming: Bool) async throws -> SecondFactor? {
        let expected = confirming ? try current().uid : nil
        do {
            let result: AuthDataResult
            if confirming {
                result = try await current().reauthenticate(with: credential)
            } else {
                result = try await auth.signIn(with: credential)
            }
            if let expected, result.user.uid != expected { throw TrackerError.noAccount }
            return nil
        } catch {
            guard let resolver = (error as NSError).userInfo[AuthErrors.userInfoMultiFactorResolverKey]
                    as? MultiFactorResolver else { throw error }
            let challenge = SecondFactor(resolver: resolver, expectedUID: expected)
            guard !challenge.options.isEmpty else {
                throw TrackerError("This account needs a different second factor. Sign in on the website to manage it.")
            }
            return challenge
        }
    }

    func resolve(_ challenge: SecondFactor, id: String, code: String) async throws {
        let assertion = TOTPMultiFactorGenerator.assertionForSignIn(withEnrollmentID: id, oneTimePassword: code)
        let result = try await challenge.resolver.resolveSignIn(with: assertion)
        if let expected = challenge.expectedUID, result.user.uid != expected {
            try auth.signOut()
            throw TrackerError.noAccount
        }
    }

    func link(_ credential: AuthCredential) async throws {
        _ = try await current().link(with: credential)
        try await refresh()
    }

    func unlink(_ provider: String) async throws {
        try await refresh()
        guard let providers = details?.providers, providers.contains(provider),
              !providers.subtracting([provider]).isDisjoint(with: ["password", "google.com"]) else {
            throw TrackerError("Keep at least one sign-in method for this account.")
        }
        _ = try await current().unlink(fromProvider: provider)
        try await refresh()
    }

    func startEnrollment() async throws -> TOTPSecret {
        try await refresh()
        guard details?.verified == true else { throw TrackerError("Verify your email address first.") }
        let session = try await current().multiFactor.session()
        return try await TOTPMultiFactorGenerator.generateSecret(with: session)
    }

    func enroll(_ secret: TOTPSecret, code: String) async throws {
        let assertion = TOTPMultiFactorGenerator.assertionForEnrollment(with: secret, oneTimePassword: code)
        try await current().multiFactor.enroll(with: assertion, displayName: "Authenticator")
        try await refresh()
    }

    func removeFactor(_ id: String) async throws {
        try await current().multiFactor.unenroll(withFactorUID: id)
        try await refresh()
    }

    func signOut() throws {
        try auth.signOut()
        GIDSignIn.sharedInstance.signOut()
    }

    func delete(tracker: Tracker) async throws -> Int {
        let user = try current()
        guard tracker.workspace == .account(project: project, uid: user.uid) else { throw TrackerError.noAccount }
        do {
            let skipped = try await tracker.deleteAccountData()
            guard try current().uid == user.uid else { throw TrackerError.noAccount }
            try await user.delete()
            GIDSignIn.sharedInstance.signOut()
            return skipped
        } catch let error as TrackerError {
            tracker.resumeAfterDeletionFailure()
            throw error
        } catch {
            tracker.resumeAfterDeletionFailure()
            throw TrackerError("Account deletion stopped. Some data may already have been removed. Sign in again and retry to finish.")
        }
    }
}

func friendlyError(_ error: Error) -> String {
    if let problem = error as? TrackerError { return problem.message }
    let code = error as NSError
    guard code.domain == AuthErrors.domain else {
        return "Couldn’t finish that request. Check your connection and try again."
    }
    switch AuthErrorCode(rawValue: code.code) {
    case .invalidEmail: return "Check the email address."
    case .invalidCredential, .userNotFound, .wrongPassword: return "Check your email address and password."
    case .weakPassword: return "Choose a stronger password with at least six characters."
    case .invalidVerificationCode, .invalidMultiFactorSession: return "Check the authenticator code and try again."
    case .emailAlreadyInUse, .credentialAlreadyInUse, .accountExistsWithDifferentCredential:
        return "This sign-in method is already in use. Sign in with the original method."
    case .requiresRecentLogin: return "For your security, sign in again before making that change."
    case .tooManyRequests: return "Too many attempts. Wait a few minutes before trying again."
    case .userDisabled: return "This account has been disabled."
    case .userMismatch: return "Choose the account you’re signed in with."
    case .networkError: return "Check your internet connection and try again."
    default: return "Couldn’t update your account. Check your details and try again."
    }
}
