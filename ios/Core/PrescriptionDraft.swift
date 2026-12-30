import Foundation

/// Form state is independent of incoming snapshots. Only explicitly edited
/// fields are saved, with the values originally shown in the form.
struct PrescriptionDraft: Equatable {
    let original: Prescription?
    var name: String
    var pack: String
    var asNeeded: Bool
    struct ScheduledDose: Identifiable, Equatable {
        let id = UUID()
        var date: Day
        var amount: String
    }

    var schedule: [ScheduledDose]
    var daily: String
    var start: Day
    var amount: String
    var category: String?
    var notes: String
    var expiryDate: Day?
    var renewalDate: Day?
    var tabletIcon: TabletIcon?
    var buffer: String
    var inherit: Bool
    var thresholds: [Int]

    init(original: Prescription? = nil, today: Day, defaults: [Int]) {
        self.original = original
        name = original?.name ?? ""
        pack = original.map { String($0.packSize) } ?? ""
        asNeeded = original?.isAsNeeded ?? false
        daily = original?.dailyDose.display ?? ""
        schedule = (original?.doseChanges ?? []).map {
            ScheduledDose(date: $0.effectiveDate, amount: $0.dailyDose.display)
        }
        start = original?.startDate ?? today
        amount = original.map { String($0.startSupply) } ?? ""
        category = original?.categoryID
        notes = original?.notes ?? ""
        expiryDate = original?.expiryDate
        renewalDate = original?.renewalDate
        tabletIcon = original?.tabletIcon
        buffer = String(original?.bufferDays ?? 10)
        inherit = original?.thresholds == nil
        thresholds = Thresholds.effective(original?.thresholds, defaults: defaults)
    }

    mutating func addDoseChange(today: Day) {
        let latest = max(start, schedule.map(\.date).max() ?? start)
        schedule.append(ScheduledDose(date: max(today, latest.adding(7)), amount: ""))
    }

    func validated() throws -> Prescription {
        guard let packSize = Input.whole(pack), packSize > 0 else {
            throw TrackerError("Enter the number of tablets in one pack.")
        }
        guard let dose = asNeeded ? Decimal.zero : Input.decimal(daily), asNeeded || dose > 0 else {
            throw TrackerError("Enter a positive daily amount, for example 1 or 0.5.")
        }
        guard let initial = Input.whole(amount) else {
            throw TrackerError("Enter the starting supply as a whole number. Use zero for an empty pack.")
        }
        guard let days = asNeeded ? 10 : Input.whole(buffer), Thresholds.range.contains(days) else {
            throw TrackerError("Enter a reorder lead time between 1 and 3,650 days.")
        }
        guard asNeeded || inherit || Thresholds.cleaned(thresholds) == thresholds else {
            throw TrackerError("Add a reminder day or use your defaults.")
        }
        var record = original ?? Prescription(name: Input.tidy(name), packSize: packSize, dailyDose: dose,
                                              asNeeded: asNeeded ? true : nil,
                                              startDate: start, startSupply: initial)
        record.categoryID = category
        record.expiryDate = expiryDate
        record.renewalDate = renewalDate
        record.tabletIcon = tabletIcon
        record.notes = notes
        if !record.isAsNeeded {
            let changes = try schedule.map { row -> DoseChange in
                guard let amount = Input.decimal(row.amount), amount > 0 else {
                    throw TrackerError("Enter a positive daily amount for each dose change.")
                }
                return DoseChange(effectiveDate: row.date, dailyDose: amount)
            }
            if changes != (original?.doseChanges ?? []) {
                guard changes.allSatisfy({ $0.effectiveDate > start }),
                      Set(changes.map(\.effectiveDate)).count == changes.count else {
                    throw TrackerError("Choose a different date after the start date for each dose change.")
                }
                record.doseChanges = changes.isEmpty ? nil : changes.sorted { $0.effectiveDate < $1.effectiveDate }
            }
            record.thresholds = inherit ? nil : thresholds
            record.bufferDays = days
        }
        try record.validate()
        guard record.isAsNeeded || record.supply(on: start) != nil else {
            throw TrackerError("This pack would run beyond the supported calendar. Check the quantities.")
        }
        return record
    }

    func changes() throws -> [Change] {
        let next = try validated()
        guard let old = original else { return [.create(next)] }
        var edits = [FieldEdit]()
        if old.expiryDate != next.expiryDate {
            edits.append(.expiryDate(from: old.expiryDate, to: next.expiryDate))
        }
        if old.renewalDate != next.renewalDate {
            edits.append(.renewalDate(from: old.renewalDate, to: next.renewalDate))
        }
        if old.doseChanges != next.doseChanges {
            edits.append(.doseChanges(from: old.doseChanges, to: next.doseChanges))
        }
        if old.tabletIcon != next.tabletIcon {
            edits.append(.tabletIcon(from: old.tabletIcon, to: next.tabletIcon))
        }
        if old.notes != next.notes { edits.append(.notes(from: old.notes, to: next.notes)) }
        if old.categoryID != next.categoryID { edits.append(.category(from: old.categoryID, to: next.categoryID)) }
        if old.bufferDays != next.bufferDays { edits.append(.buffer(from: old.bufferDays, to: next.bufferDays)) }
        if old.thresholds != next.thresholds { edits.append(.thresholds(from: old.thresholds, to: next.thresholds)) }
        return edits.map { .edit(old.id, $0) }
    }
}
