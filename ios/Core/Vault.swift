import Foundation
import CryptoKit

/// Authentication alone does not grant access to an email address that
/// can receive prescription reminders. Use this for new and restored users.
enum AccountAccess: Equatable, Sendable {
    case signedOut
    case verifyEmail
    case verified(String)

    init(uid: String?, emailVerified: Bool) {
        guard let uid else { self = .signedOut; return }
        self = emailVerified ? .verified(uid) : .verifyEmail
    }
}

enum Workspace: Hashable, Sendable {
    case device
    case account(project: String, uid: String)

    var cloud: Bool {
        if case .account = self { return true }
        return false
    }

    var folder: String {
        switch self {
        case .device: return "on-device"
        case .account(let project, let uid):
            // Fixed length even for long UIDs. Keep account identifiers out of filenames.
            let key = Data("\(project.utf8.count):\(project)\(uid)".utf8)
            return "account-" + SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
        }
    }
}

struct Vault: Sendable {
    #if os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    private static let protectedWrite: Data.WritingOptions = [.atomic, .completeFileProtection]
    #else
    // Simulator and host tests run on the Mac's filesystem without iOS data protection.
    private static let protectedWrite: Data.WritingOptions = .atomic
    #endif
    let folder: URL
    private var journalURL: URL { folder.appendingPathComponent("library-v1.json") }
    private var images: URL { folder.appendingPathComponent("photos", isDirectory: true) }

    init(root: URL, workspace: Workspace) {
        folder = root.appendingPathComponent(workspace.folder, isDirectory: true)
    }

    private func prepare() throws {
        var directory = folder
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var properties = URLResourceValues()
        properties.isExcludedFromBackup = true
        try directory.setResourceValues(properties)
        #if os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: directory.path)
        #endif
    }

    func read() throws -> Journal {
        do {
            let data = try Data(contentsOf: journalURL)
            let journal = try JSONDecoder().decode(Journal.self, from: data)
            let library = journal.confirmed
            guard Set(library.prescriptions.map(\.id)).count == library.prescriptions.count,
                  Set(library.categories.map(\.id)).count == library.categories.count else { throw TrackerError.invalidData }
            return journal
        } catch CocoaError.fileReadNoSuchFile {
            return Journal()
        } catch CocoaError.fileReadNoPermission {
            throw TrackerError("Unlock your iPhone to read your protected prescriptions.")
        } catch {
            throw TrackerError.invalidData
        }
    }

    /// Bytes must reach disk before a record can refer to them. Remove obsolete
    /// images only after the atomic journal replacement succeeds.
    func save(_ journal: Journal, adding files: [String: Data] = [:]) throws {
        do {
            try prepare()
            if !files.isEmpty {
                try FileManager.default.createDirectory(at: images, withIntermediateDirectories: true)
                for (name, bytes) in files {
                    guard !bytes.isEmpty, bytes.count < PackPhoto.byteLimit else { throw TrackerError.invalidPhoto }
                    let url = try file(name)
                    if FileManager.default.fileExists(atPath: url.path) {
                        guard try Data(contentsOf: url) == bytes else { throw TrackerError.conflict }
                    } else {
                        try bytes.write(to: url, options: Self.protectedWrite)
                    }
                }
            }
            let data = try JSONEncoder().encode(journal)
            try data.write(to: journalURL, options: Self.protectedWrite)
            let keep = journal.neededFiles
            if let existing = try? FileManager.default.contentsOfDirectory(atPath: images.path) {
                for name in existing where !keep.contains(name) {
                    try? FileManager.default.removeItem(at: file(name))
                }
            }
        } catch let error as TrackerError { throw error }
        catch { throw TrackerError.storage }
    }

    func jpeg(_ name: String) throws -> Data {
        let data = try Data(contentsOf: file(name))
        guard data.count < PackPhoto.byteLimit else { throw TrackerError.invalidPhoto }
        return data
    }

    private func file(_ name: String) throws -> URL {
        guard name.hasSuffix(".jpg"), UUID(uuidString: String(name.dropLast(4))) != nil else {
            throw TrackerError.invalidPhoto
        }
        return images.appendingPathComponent(name)
    }

    func erase() throws {
        do { try FileManager.default.removeItem(at: folder) }
        catch CocoaError.fileNoSuchFile { return }
    }
}
