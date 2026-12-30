import SwiftUI

struct DeliveryEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let recordID: String
    /// The delivery being corrected, as shown when the editor opened.
    private let correcting: Delivery?
    private let onSave: (Delivery) -> Void
    @State private var date: Day
    @State private var quantity: String
    @State private var eventID: String
    @State private var message: String?
    @State private var saved = false
    @State private var confirmDuplicate = false
    @State private var confirmRemoval = false

    init(record: Prescription, today: Day, correcting: Delivery? = nil, onSave: @escaping (Delivery) -> Void = { _ in }) {
        recordID = record.id
        self.correcting = correcting
        self.onSave = onSave
        _date = State(initialValue: correcting?.date ?? today)
        _quantity = State(initialValue: String(correcting?.quantity ?? record.packSize))
        _eventID = State(initialValue: correcting?.id ?? UUID().uuidString)
    }

    private var delivery: Delivery? {
        guard let value = Input.whole(quantity), Delivery.quantityRange.contains(value) else { return nil }
        return Delivery(id: eventID, date: date, quantity: value)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let record = tracker.library.prescription(recordID) {
                    Form {
                        Section {
                            Text(record.name).font(.headline)
                            DayPicker(title: "Delivery date", selection: $date)
                            NumberRow(title: "Tablets received", hint: "Quantity", value: $quantity, identifier: "delivery.quantity")
                            Picker("Quick quantity", selection: $quantity) {
                                ForEach(1...3, id: \.self) { number in
                                    Text(number == 1 ? "1 pack" : "\(number) packs")
                                        .tag(String(record.packSize * number))
                                }
                                if !(1...3).map({ String(record.packSize * $0) }).contains(quantity) {
                                    Text("Other").tag(quantity)
                                }
                            }
                            .pickerStyle(.segmented)
                        } header: {
                            Text("Delivery")
                        } footer: {
                            if record.isPaused {
                                Text("Deliveries still count while tracking is paused.")
                            } else if date > session.today && !record.isAsNeeded {
                                Text("The calendar and reminders will plan ahead for this delivery. Your current stock changes on its delivery date.")
                            } else {
                                Text("One pack contains \(record.packSize) tablets. Enter a different number for a partial delivery.")
                            }
                        }
                        if let delivery {
                            if !record.isAsNeeded { preview(record, delivery: delivery) }
                        } else {
                            Text("Enter a whole number of tablets between 1 and 1,000,000.").foregroundStyle(Color.supportingText)
                        }
                        if correcting != nil {
                            Section {
                                Button("Remove Delivery", role: .destructive) { confirmRemoval = true }
                                    .disabled(saved)
                                    .accessibilityIdentifier("delivery.remove")
                            } footer: {
                                Text("The delivery history keeps the amount and date first logged.")
                            }
                        }
                    }
                    .formKeyboard()
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Save") {
                                guard let delivery else { return }
                                if record.received.contains(where: {
                                    $0.id != delivery.id && $0.date == delivery.date && $0.quantity == delivery.quantity
                                }) {
                                    confirmDuplicate = true
                                } else { save() }
                            }
                            .saveAppearance()
                            .disabled(saved || delivery == nil || delivery == correcting)
                            .accessibilityIdentifier("delivery.save")
                        }
                    }
                } else {
                    ContentUnavailableView("Prescription unavailable", systemImage: "pills")
                }
            }
            .navigationTitle(correcting == nil ? "Log Delivery" : "Correct Delivery")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .alert("Another matching delivery?", isPresented: $confirmDuplicate) {
                Button(correcting == nil ? "Log Another" : "Save Anyway") { save() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You already logged this number of tablets for \(date.full). Only continue if this is a separate delivery.")
            }
            .alert("Remove delivery?", isPresented: $confirmRemoval) {
                Button("Remove", role: .destructive) {
                    if let correcting { apply(.removing(correcting), to: correcting) }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("It will stop counting towards your stock, calendar and reminders.")
            }
            .notice($message)
        }
    }

    @ViewBuilder private func preview(_ record: Prescription, delivery: Delivery) -> some View {
        let asOf = max(session.today, date)
        let before = record.supply(on: asOf)
        let after = applying(delivery, to: record).supply(on: asOf)
        Section {
            if let after {
                LabeledContent("Tablets remaining", value: after.remaining.display)
                if record.isPaused {
                    Text("Tracking paused")
                } else if after.hasCoverage {
                    LabeledContent("Last covered day", value: after.lastDay.full)
                    LabeledContent("Reorder by", value: after.orderDay.full)
                } else { Text("This amount covers less than a full day.") }
            } else { Text("Check the delivery quantity and date.") }
        } header: {
            Text(date > session.today ? "Estimated on \(date.full)" : record.isPaused ? "Estimated stock" : "After today’s use")
        } footer: {
            if !record.isPaused, let before, before.hasCoverage, let after, after.orderDay != before.orderDay {
                Text("Your previous reorder date was \(before.orderDay.full).")
            }
        }
    }

    private func applying(_ entry: Delivery, to record: Prescription) -> Prescription {
        var changed = record
        if correcting == nil {
            changed.deliveries.append(entry)
        } else {
            changed.corrections.append(correction(entry))
        }
        return changed
    }

    private func correction(_ entry: Delivery) -> DeliveryCorrection {
        DeliveryCorrection(deliveryID: entry.id, date: entry.date, quantity: entry.quantity)
    }

    private func save() {
        guard !saved, let delivery else { return }
        if let correcting {
            apply(correction(delivery), to: correcting)
        } else {
            commit(.deliver(recordID, delivery)) { onSave(delivery) }
        }
    }

    private func apply(_ correction: DeliveryCorrection, to delivery: Delivery) {
        commit(.correct(recordID, from: delivery, correction))
    }

    private func commit(_ change: Change, then finish: () -> Void = {}) {
        guard !saved else { return }
        do {
            try tracker.save([change])
            saved = true
            finish()
            dismiss()
        } catch { message = friendlyError(error) }
    }
}

/// A delivery that was just logged and can still be undone in one tap.
struct LoggedDelivery: Equatable {
    let recordID: String
    let name: String
    let delivery: Delivery
}

private struct UndoDelivery: ViewModifier {
    @Environment(Tracker.self) private var tracker
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Binding var logged: LoggedDelivery?
    @State private var message: String?

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom) {
                if let logged {
                    HStack(spacing: 12) {
                        Text("\(logged.delivery.quantity) tablets logged for \(logged.name)")
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button("Undo") { undo(logged) }
                            .fontWeight(.semibold)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(.rect)
                            .accessibilityIdentifier("delivery.undo")
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 4)
                    .background(.regularMaterial, in: .rect(cornerRadius: 14))
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
                    .transition(.opacity)
                }
            }
            .animation(.default, value: logged)
            .task(id: logged) {
                // The delivery history offers the same change at any time.
                guard logged != nil, !voiceOver else { return }
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                logged = nil
            }
            .notice($message)
    }

    private func undo(_ entry: LoggedDelivery) {
        do {
            try tracker.save([.correct(entry.recordID, from: entry.delivery, .removing(entry.delivery))])
            logged = nil
            AccessibilityNotification.Announcement("Delivery undone").post()
        } catch { message = friendlyError(error) }
    }
}

extension View {
    func undoDelivery(_ logged: Binding<LoggedDelivery?>) -> some View { modifier(UndoDelivery(logged: logged)) }
}
