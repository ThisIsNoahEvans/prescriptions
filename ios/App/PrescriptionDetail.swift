import SwiftUI

struct PrescriptionDetail: View {
    @Environment(Tracker.self) fileprivate var tracker
    @Environment(AppSession.self) fileprivate var session
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var confirmDelete: Prescription?
    @State fileprivate var error: String?
    @State private var editing = false
    @State private var delivering = false
    @State private var logged: LoggedDelivery?
    @State private var correcting: Delivery?

    var body: some View {
        Group {
            if let record = tracker.library.prescription(id) {
                List {
                    if tracker.cloud && tracker.needsSyncAttention {
                        NavigationLink { SyncScreen() } label: { SyncLabel() }
                    }
                    Section {
                        if record.isAsNeeded {
                            Text("As needed")
                        } else if record.isPaused, let date = record.pauseLog?.last {
                            Label("Paused since \(date.full)", systemImage: "pause.circle")
                                .font(.headline)
                            if let supply = record.supply(on: session.today) {
                                LabeledContent("Tablets remaining", value: supply.remaining.display)
                            }
                            if let order = record.openOrder(on: session.today) {
                                Text(order.label)
                            }
                        } else if let supply = record.supply(on: session.today) {
                            SupplyOverview(supply: supply, start: record.startDate,
                                           order: record.openOrder(on: session.today))
                            if supply.hasCoverage {
                                LabeledContent("Last covered day", value: supply.lastDay.full)
                                LabeledContent("Reorder by", value: supply.orderDay.full)
                            }
                        } else {
                            Label("Couldn’t estimate an end date. Check the pack and daily amount.",
                                  systemImage: "exclamationmark.triangle")
                        }
                        Button { delivering = true } label: {
                            ActionLabel("Log Delivery", systemImage: "shippingbox.fill")
                        }
                        .accessibilityIdentifier("delivery.add")
                        if !record.isPaused { orderRows(record) }
                        if !record.isAsNeeded {
                            Button {
                                do { try tracker.save([record.toggleTracking(on: session.today)]) }
                                catch { self.error = friendlyError(error) }
                            } label: {
                                ActionLabel(record.isPaused ? "Resume Tracking" : "Pause Tracking",
                                            systemImage: record.isPaused ? "play.circle" : "pause.circle")
                            }
                            .accessibilityIdentifier(record.isPaused ? "tracking.resume" : "tracking.pause")
                        }
                    } footer: {
                        Text(record.isPaused ? "Reminders are off. Daily deductions restart the day after you resume." :
                             record.isAsNeeded ? "Check the pack for remaining stock. No stock estimates or reorder reminders." :
                             "Estimated from your daily amount. Check the pack for the actual number left.")
                    }

                    Section("Prescription") {
                        HStack {
                            if let icon = record.tabletIcon { TabletIconView(icon: icon) }
                            Text(record.name).font(.headline).textSelection(.enabled)
                        }
                        if !record.isAsNeeded {
                            LabeledContent("Tablets per day", value: record.activeDose(on: session.today).display)
                            if let next = record.dosePhases.dropFirst().first(where: { $0.effectiveDate > session.today }) {
                                LabeledContent("Next change", value: "\(next.dailyDose.display) per day from \(next.effectiveDate.full)")
                            }
                        }
                        LabeledContent("Pack size", value: "\(record.packSize)")
                        if let expiry = record.expiryDate {
                            LabeledContent(expiry < session.today ? "Expired" : "Expiry date", value: expiry.full)
                        }
                        if let date = record.renewalDate {
                            LabeledContent("Renew with doctor by", value: date.full)
                        }
                        LabeledContent("Start date", value: record.startDate.full)
                        LabeledContent("Starting supply", value: "\(record.startSupply)")
                        LabeledContent("Category") {
                            if let category = tracker.library.category(record.categoryID) {
                                CategoryLabel(category: category)
                            } else { Text("Uncategorised") }
                        }
                        if !record.notes.isEmpty { Text(record.notes).textSelection(.enabled) }
                    }

                    if !record.isAsNeeded {
                        Section {
                            LabeledContent("Reorder lead time", value: dayCount(record.bufferDays))
                            LabeledContent("Reminder days", value: Thresholds.effective(record.thresholds, defaults: tracker.library.defaults).map(String.init).joined(separator: ", "))
                            if record.thresholds == nil { Text("Using default reminder days").font(.footnote).foregroundStyle(Color.supportingText) }
                        } header: {
                            Text("Orders and reminders")
                        } footer: {
                            if tracker.cloud {
                                Text("Email reminders use the website’s estimate, which can differ after a gap, a future date or a fractional amount.")
                            }
                        }
                    }
                    PackPhotos(record: record)
                    DeliveryHistory(record: record, today: session.today) { correcting = $0 }

                    Section {
                        Button("Delete Prescription", role: .destructive) { confirmDelete = record }
                    }
                }
                .navigationTitle(record.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Edit") { editing = true }.accessibilityIdentifier("prescription.edit")
                    }
                }
                .sheet(isPresented: $editing) {
                    PrescriptionEditor(record: record, today: session.today, defaults: tracker.library.defaults)
                }
                .undoDelivery($logged)
                .sheet(isPresented: $delivering) {
                    DeliveryEditor(record: record, today: session.today) {
                        logged = LoggedDelivery(recordID: record.id, name: record.name, delivery: $0)
                    }
                }
                .sheet(item: $correcting) { DeliveryEditor(record: record, today: session.today, correcting: $0) }
            } else {
                ContentUnavailableView("Prescription unavailable", systemImage: "pills",
                                       description: Text("It may have been removed on another device."))
            }
        }
        .alert("Delete prescription?", isPresented: Binding(get: { confirmDelete != nil }, set: {
            if !$0 { confirmDelete = nil }
        }), presenting: confirmDelete) { record in
            Button("Delete", role: .destructive) {
                do {
                    try tracker.save([.remove(record)])
                    dismiss()
                } catch { self.error = friendlyError(error) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { record in
            Text("This removes \(record.name), its delivery history and linked photos\(tracker.cloud ? " from your account on every device" : " from this iPhone").")
        }
        .notice($error)
    }
}

extension PrescriptionDetail {
    @ViewBuilder fileprivate func orderRows(_ record: Prescription) -> some View {
        if let order = record.openOrder(on: session.today) {
            DatePicker("Ordered", selection: Binding(
                get: { order.ordered.localDate() },
                set: { place(PurchaseOrder(date: Day(local: $0), logCount: record.order?.logCount ?? 0), for: record) }
            ), in: ...session.today.localDate(), displayedComponents: .date)
            .accessibilityIdentifier("order.date")
            if let expected = order.expected {
                LabeledContent(order.late ? "Was expected by" : "Expected by", value: expected.full)
            }
            if order.late {
                Text("No delivery logged yet. Reorder reminders are on again.")
                    .font(.footnote).foregroundStyle(Color.supportingText)
                Button("Ordered Again Today") { place(record.newOrder(on: session.today), for: record) }
            }
            Button("Cancel Order", role: .destructive) { place(nil, for: record) }
                .accessibilityIdentifier("order.cancel")
        } else {
            Button { place(record.newOrder(on: session.today), for: record) } label: {
                ActionLabel("Mark as Ordered", systemImage: "cart.badge.plus")
            }
            .accessibilityIdentifier("order.add")
        }
    }

    private func place(_ order: PurchaseOrder?, for record: Prescription) {
        do { try tracker.save([.edit(record.id, .order(from: record.order, to: order))]) }
        catch { self.error = friendlyError(error) }
    }
}

struct SupplyOverview: View {
    let supply: Supply
    let start: Day
    var order: OpenOrder?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label {
                Text(supply.label(with: order))
            } icon: {
                Image(systemName: supply.symbol(with: order)).foregroundStyle(supply.color(with: order))
            }
            .font(.headline)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    amount
                    caption
                }
                VStack(alignment: .leading, spacing: 4) { amount; caption }
            }
            if supply.startsLater {
                Text("Starts \(start.full)").font(.subheadline)
            }
            Text(supply.coverageLabel).font(.subheadline.weight(.medium))
            CoverageStrip(supply: supply, start: start)
            if supply.gap {
                Text("There was a gap between packs. The estimate starts again with the next delivery.")
                    .font(.footnote).foregroundStyle(Color.supportingText)
            }
        }
        .padding(.vertical, 8)
    }

    private var amount: some View {
        Text(supply.remaining.display).font(.system(.largeTitle, design: .rounded).weight(.bold)).monospacedDigit()
            .accessibilityIdentifier("stock.amount")
    }

    private var caption: some View {
        let unit = supply.remaining == 1 ? "tablet" : "tablets"
        return Text(supply.startsLater ? "\(unit) before start" : "\(unit) after today")
            .font(.subheadline).foregroundStyle(Color.supportingText)
    }
}

/// The next seven calendar days. Filled wells indicate enough stock for the
/// full day. This is an estimate, never a record of tablets actually taken.
struct CoverageStrip: View {
    let supply: Supply
    let start: Day
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentShapes

    var body: some View {
        let days = (1...7).map { supply.asOf.adding($0) }
        let count = days.filter { covered($0) }.count
        HStack(spacing: 4) {
            ForEach(days) { day in
                VStack(spacing: 6) {
                    ZStack {
                        Circle()
                            .fill(covered(day) ? Color.actionBlue.gradient : Color(uiColor: .tertiarySystemFill).gradient)
                        Circle().inset(by: 0.5).stroke(.primary.opacity(0.12), lineWidth: 1)
                        if covered(day) {
                            if differentShapes {
                                Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
                            } else {
                                Capsule().fill(Color.white.opacity(0.8)).frame(width: 13, height: 2).rotationEffect(.degrees(-40))
                            }
                        }
                    }
                    .frame(width: 24, height: 24)
                    if !typeSize.isAccessibilitySize {
                        Text(day.localDate().formatted(.dateTime.weekday(.narrow)))
                            .font(.caption).foregroundStyle(Color.supportingText)
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 5)
        .background(.quaternary.opacity(0.6), in: .rect(cornerRadius: 14))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(count) of the next seven days covered")
    }

    private func covered(_ date: Day) -> Bool { supply.hasCoverage && date >= start && date <= supply.lastDay }
}

struct DeliveryHistory: View {
    let record: Prescription
    let today: Day
    let correct: (Delivery) -> Void

    var body: some View {
        let received = record.received
        let total = received.filter { $0.date <= today }.reduce(0) { $0 + $1.quantity }
        Section {
            ForEach(record.history.sorted { $0.date > $1.date }) { entry in
                if let delivery = entry.current {
                    Button { correct(delivery) } label: { row(entry) }
                        .tint(.primary)
                        .accessibilityHint("Correct or remove this delivery")
                        .accessibilityIdentifier("delivery.entry")
                } else {
                    row(entry).accessibilityElement(children: .combine)
                }
            }
            LabeledContent("Starting supply", value: "\(record.startSupply)")
            LabeledContent("Total delivered", value: "\(total)")
            LabeledContent("Total received", value: "\(record.startSupply + total)").bold()
        } header: {
            Text("Delivery history · \(received.count)")
        } footer: {
            Text(received.isEmpty ? "Total received includes your starting supply and deliveries through today." :
                    "Total received includes your starting supply and deliveries through today. Tap a delivery to correct or remove it.")
        }
    }

    private func row(_ entry: DeliveryRecord) -> some View {
        LabeledContent {
            if let delivery = entry.current {
                Text("+\(delivery.quantity)").monospacedDigit()
            } else {
                Text("Removed")
            }
        } label: {
            Text(entry.date.full)
            if !entry.removed && entry.date > today { Text("Future delivery · not counted yet") }
            if entry.correction != nil {
                Text("First logged as \(entry.original.quantity) tablets on \(entry.original.date.full)")
            }
        }
    }
}

func dayCount(_ days: Int) -> String { days == 1 ? "1 day" : "\(days) days" }
