import SwiftUI

extension Tracker {
    var needsSyncAttention: Bool {
        !isCurrent || pendingCount > 0 || issue != nil || invalid.values.contains(where: { $0 > 0 }) ||
            journal.cleanups.first?.failure != nil
    }

    var syncTitle: String {
        if deletingAccount { return "Deleting account" }
        if issue != nil { return "A change needs attention" }
        if !failedFeeds.isEmpty { return "Can’t reach your account" }
        if !online || waiting { return "Using saved records" }
        if pendingCount > 0 { return "Syncing changes" }
        if invalid.values.contains(where: { $0 > 0 }) { return "Some records couldn’t be read" }
        if journal.cleanups.first?.failure != nil { return "Photo removal pending" }
        return isCurrent ? "Up to date" : "Checking for changes"
    }
}

struct SyncLabel: View {
    @Environment(Tracker.self) private var tracker

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 3) {
                Text(tracker.syncTitle).font(.subheadline.weight(.medium))
                if tracker.pendingCount > 0 {
                    Text(tracker.pendingCount == 1 ? "1 pending change" : "\(tracker.pendingCount) pending changes")
                        .font(.caption).foregroundStyle(Color.supportingText)
                } else if !tracker.isCurrent, let last = tracker.journal.lastSync {
                    Text("Last synced \(last.formatted(date: .abbreviated, time: .shortened))")
                        .font(.caption).foregroundStyle(Color.supportingText)
                }
            }
        } icon: {
            Image(systemName: tracker.issue != nil ? "exclamationmark.icloud" :
                    tracker.needsSyncAttention ? "arrow.triangle.2.circlepath.icloud" : "checkmark.icloud")
                .foregroundStyle(tracker.issue == nil ? Color.actionBlue : .orange)
        }
        .accessibilityElement(children: .combine)
    }
}

struct SyncScreen: View {
    @Environment(Tracker.self) private var tracker
    @State private var discard = false
    @State private var failed: Pending?
    @State private var error: String?

    var body: some View {
        List {
            Section {
                SyncLabel()
                if let last = tracker.journal.lastSync {
                    LabeledContent("Last sync", value: last.formatted(date: .abbreviated, time: .shortened))
                }
                if let problem = tracker.issue { Text(problem) }
                if !tracker.failedFeeds.isEmpty {
                    Text("Some account data couldn’t be refreshed. This iPhone will try again when connected.")
                }
                let invalid = tracker.invalid.values.reduce(0, +)
                if invalid > 0 {
                    Text("\(invalid) unreadable records were left unchanged on the server. Check them on the website.")
                }
                if let failure = tracker.journal.cleanups.first?.failure { Text(failure) }
                Button("Retry Sync") {
                    do { try tracker.retry() } catch { self.error = friendlyError(error) }
                }
                .disabled(tracker.transferring || tracker.deletingAccount)
            } footer: {
                Text("Changes are saved on this iPhone first. Sync finishes when the app is open and connected.")
            }
            if tracker.pendingCount > 0 {
                Section {
                    ForEach(tracker.journal.pending) { item in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(item.change.description(in: tracker.library))
                            if let reason = item.failure {
                                Text(reason).font(.footnote).foregroundStyle(Color.supportingText)
                            }
                        }
                    }
                    if let first = tracker.journal.pending.first, first.failure != nil {
                        Button("Discard Failed Change", role: .destructive) { failed = first }
                            .disabled(tracker.transferring)
                    }
                    if tracker.pendingCount > 1 || tracker.journal.pending.first?.failure == nil {
                        Button("Discard All Pending Changes", role: .destructive) { discard = true }
                            .disabled(tracker.transferring)
                    }
                } header: {
                    Text("Waiting to sync")
                } footer: {
                    Text(tracker.journal.pending.contains(where: { $0.failure != nil }) ?
                         "Stock and reminders exclude the first failed change and any changes waiting behind it." :
                         "Stock and reminders include changes waiting to sync.")
                }
            }
        }
        .navigationTitle("Sync")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Discard failed change?", isPresented: Binding(get: { failed != nil }, set: {
            if !$0 { failed = nil }
        }), presenting: failed) { item in
            Button("Discard Change", role: .destructive) {
                do { try tracker.discardFailure(item.id) } catch { self.error = friendlyError(error) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("Only “\(item.change.description(in: tracker.library))” will be discarded. Independent changes will keep syncing. Changes that depend on it stay here for review.")
        }
        .alert("Discard all pending changes?", isPresented: $discard) {
            Button("Discard", role: .destructive) {
                do { try tracker.discardPending() } catch { self.error = friendlyError(error) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes all unsent edits and uploads. Changes already saved to your account stay there.")
        }
        .notice($error)
    }
}
