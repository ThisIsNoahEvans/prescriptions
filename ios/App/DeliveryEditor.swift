import SwiftUI

struct DeliveryEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    let recordID: String
    @State private var date: Day
    @State private var quantity: String
    @State private var eventID = UUID().uuidString
    @State private var message: String?
    @State private var saved = false
    @State private var confirmDuplicate = false

    init(record: Prescription, today: Day) {
        recordID = record.id
        _date = State(initialValue: today)
        _quantity = State(initialValue: String(record.packSize))
    }

    private var delivery: Delivery? {
        guard let value = Input.whole(quantity), (1...1_000_000).contains(value) else { return nil }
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
                            if date > session.today && !record.isAsNeeded {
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
                    }
                    .formKeyboard()
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Save") {
                                guard let delivery else { return }
                                if record.deliveries.contains(where: { $0.date == delivery.date && $0.quantity == delivery.quantity }) {
                                    confirmDuplicate = true
                                } else { save() }
                            }
                            .saveAppearance()
                            .disabled(saved || delivery == nil)
                            .accessibilityIdentifier("delivery.save")
                        }
                    }
                } else {
                    ContentUnavailableView("Prescription unavailable", systemImage: "pills")
                }
            }
            .navigationTitle("Log Delivery")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .alert("Another matching delivery?", isPresented: $confirmDuplicate) {
                Button("Log Another", action: save)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("You already logged this number of tablets for \(date.full). Only continue if this is a separate delivery.")
            }
            .notice($message)
        }
    }

    @ViewBuilder private func preview(_ record: Prescription, delivery: Delivery) -> some View {
        let asOf = max(session.today, date)
        let before = record.supply(on: asOf)
        let after = adding(delivery, to: record).supply(on: asOf)
        Section {
            if let after {
                LabeledContent("Tablets remaining", value: after.remaining.display)
                if after.hasCoverage {
                    LabeledContent("Last covered day", value: after.lastDay.full)
                    LabeledContent("Reorder by", value: after.orderDay.full)
                } else { Text("This amount covers less than a full day.") }
            } else { Text("Check the delivery quantity and date.") }
        } header: {
            Text(date > session.today ? "Estimated on \(date.full)" : "After today’s use")
        } footer: {
            if let before, before.hasCoverage, let after, after.orderDay != before.orderDay {
                Text("Your previous reorder date was \(before.orderDay.full).")
            }
        }
    }

    private func adding(_ entry: Delivery, to record: Prescription) -> Prescription {
        var changed = record
        changed.deliveries.append(entry)
        return changed
    }

    private func save() {
        guard !saved, let delivery else { return }
        do {
            try tracker.save([.deliver(recordID, delivery)])
            saved = true
            dismiss()
        } catch { message = friendlyError(error) }
    }
}
