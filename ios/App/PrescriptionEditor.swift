import SwiftUI

struct PrescriptionEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var initial: PrescriptionDraft
    @State private var draft: PrescriptionDraft
    @State private var reminderInput = ""
    @State private var error: String?
    @State private var confirmDiscard = false
    @State private var saved = false
    @State private var photos: [DraftPhoto] = []
    @State private var loadingPhotos = false

    init(record: Prescription? = nil, today: Day, defaults: [Int]) {
        let initial = PrescriptionDraft(original: record, today: today, defaults: defaults)
        _initial = State(initialValue: initial)
        _draft = State(initialValue: initial)
    }

    private var changed: Bool { draft != initial || !reminderInput.isEmpty || !photos.isEmpty || loadingPhotos }

    var body: some View {
        NavigationStack {
            Form {
                if let original = draft.original {
                    Section {
                        Text(original.name).font(.headline)
                        if original.isAsNeeded { Text("As needed") }
                        else { LabeledContent("Starting tablets per day", value: original.dailyDose.display) }
                        LabeledContent("Pack size", value: "\(original.packSize)")
                    } footer: {
                        Text("The name, pack, starting daily amount and starting supply are fixed to preserve the delivery history.")
                    }
                } else {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Medication name")
                                .font(.subheadline.weight(.medium))
                                .accessibilityHidden(true)
                            TextField("Medication name", text: $draft.name, prompt: .fieldHint("As shown on the pack"))
                                .textInputAutocapitalization(.words).autocorrectionDisabled()
                                .accessibilityIdentifier("prescription.name")
                        }
                        NumberRow(title: "Tablets per pack", hint: "e.g. 28", value: $draft.pack, identifier: "prescription.pack")
                        Toggle("Taken as needed", isOn: $draft.asNeeded)
                        if draft.asNeeded {
                            Text("You can log deliveries. Check the pack for remaining stock. There are no stock estimates or reorder reminders.")
                                .font(.footnote).foregroundStyle(Color.supportingText)
                        } else {
                            NumberRow(title: "Tablets per day", hint: "e.g. 0.5", value: $draft.daily,
                                      identifier: "prescription.daily", decimal: true)
                        }
                    } header: {
                        Text("Medication")
                    }
                    Section {
                        DayPicker(title: "Start date", selection: $draft.start)
                        NumberRow(title: "Starting tablets", hint: "e.g. 0", value: $draft.amount, identifier: "prescription.amount")
                        if let pack = Input.whole(draft.pack), pack > 0, draft.amount != draft.pack {
                            Button("Use One Pack (\(pack))") { draft.amount = String(pack) }
                        }
                    } footer: {
                        Text("Count the tablets you had before the first day’s use. You can start with zero.")
                    }
                    if let record = try? draft.validated(), let supply = record.supply(on: session.today) {
                        Section("Estimated stock") {
                            if supply.hasCoverage {
                                LabeledContent("Last covered day", value: supply.lastDay.full)
                                LabeledContent("Reorder by", value: supply.orderDay.full)
                            } else { Text("Starting supply covers less than one day.") }
                        }
                    }
                }
                if !draft.asNeeded { scheduleSection }
                Section {
                    CategoryChooser(category: $draft.category)
                    TextField("Notes (optional)", text: $draft.notes, prompt: .fieldHint("Notes (optional)"), axis: .vertical)
                        .lineLimit(3...10)
                        .accessibilityIdentifier("prescription.notes")
                }
                Section {
                    Toggle("Track expiry date", isOn: Binding(
                        get: { draft.expiryDate != nil },
                        set: { draft.expiryDate = $0 ? session.today : nil }
                    ))
                    if let expiry = Binding($draft.expiryDate) {
                        DayPicker(title: "Expiry date", selection: expiry)
                    }
                } footer: {
                    Text("Adds the date to your calendar. Local alerts, when enabled, remind you a week before and on the day.")
                }
                Section {
                    Toggle("Renew with doctor", isOn: Binding(
                        get: { draft.renewalDate != nil },
                        set: { draft.renewalDate = $0 ? (initial.renewalDate ?? session.today) : nil }
                    ))
                    if let date = Binding($draft.renewalDate) {
                        DayPicker(title: "Renew by", selection: date)
                    }
                }
                TabletIconSection(selection: $draft.tabletIcon)
                if draft.original == nil { NewPhotos(photos: $photos, loading: $loadingPhotos) }
                if !draft.asNeeded {
                    Section {
                        NumberRow(title: "Days to reorder", hint: "10", value: $draft.buffer, identifier: "prescription.buffer")
                    } footer: {
                        Text("Allow this many days for your order to arrive before your supply runs out.")
                    }
                    Section {
                        Toggle("Use default reminder days", isOn: $draft.inherit)
                        if draft.inherit {
                            Text(tracker.library.defaults.map { dayCount($0) }.joined(separator: ", ") + " before the last covered day")
                                .font(.footnote).foregroundStyle(Color.supportingText)
                        }
                    } footer: {
                        Text(tracker.cloud ? "These days apply to email and local reminders." :
                             "Turn on notifications in Settings to receive reminders.")
                    }
                    if !draft.inherit { OffsetFields(days: $draft.thresholds, text: $reminderInput) }
                }
            }
            .formKeyboard()
            .navigationTitle(draft.original == nil ? "New Prescription" : "Edit Prescription")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        if changed { confirmDiscard = true } else { dismiss() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Save", action: save)
                        .saveAppearance()
                        .disabled(saved || loadingPhotos || Input.tidy(draft.name).isEmpty || (draft.original != nil && !changed))
                        .accessibilityIdentifier("prescription.save")
                }
            }
            .confirmationDialog("Discard your changes?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Discard Changes", role: .destructive) { dismiss() }
                Button("Keep Editing", role: .cancel) {}
            }
            .notice($error, title: "Check the prescription")
        }
        .interactiveDismissDisabled(changed)
    }

    private var scheduleSection: some View {
        Section {
            if let preview = try? draft.validated(), draft.original != nil || !draft.schedule.isEmpty {
                LabeledContent("Current tablets per day", value: preview.activeDose(on: session.today).display)
            }
            ForEach($draft.schedule) { $row in
                VStack(alignment: .leading) {
                    DayPicker(title: "From", selection: $row.date)
                    NumberRow(title: "Tablets per day", hint: "e.g. 0.5", value: $row.amount,
                              identifier: "prescription.change.amount", decimal: true)
                    Button("Remove change", role: .destructive) {
                        let id = row.id
                        draft.schedule.removeAll { $0.id == id }
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove change from \(row.date.full)")
                }
            }
            if draft.schedule.count < DoseChange.limit {
                Button("Add dose change") { draft.addDoseChange(today: session.today) }
            }
        } header: {
            Text("Dose changes")
        } footer: {
            Text("Each amount applies from its date until the next change. Editing past dates recalculates stock and reminders.")
        }
    }

    private func save() {
        guard !saved else { return }
        do {
            var form = draft
            if !form.asNeeded && !form.inherit { form.thresholds = try OffsetFields.includingInput(form.thresholds, reminderInput) }
            if let id = form.category, id != initial.category, tracker.library.category(id) == nil {
                throw TrackerError("The selected category is no longer available. Choose another category.")
            }
            if form.original == nil {
                try tracker.add(form.validated(), images: photos.map(\.bytes))
            } else {
                try tracker.save(form.changes())
            }
            saved = true
            dismiss()
        } catch { self.error = friendlyError(error) }
    }
}

struct NumberRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let hint: String
    @Binding var value: String
    let identifier: String
    var decimal = false
    @FocusState private var focused: Bool

    var body: some View {
        LabeledContent(title) {
            TextField("", text: $value, prompt: .fieldHint(hint))
                .focused($focused)
                .accessibilityIdentifier(identifier)
                .keyboardType(decimal ? .decimalPad : .numberPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                // Reserve room for the insertion point before the keyboard
                // opens so the stacked row doesn't grow when editing starts.
                .frame(minWidth: 78, minHeight: typeSize.isAccessibilitySize ? 44 : 34)
        }
        .contentShape(.rect)
        // At accessibility sizes the row centre falls between the label and
        // the editor. Keep row focus active alongside native text gestures.
        .simultaneousGesture(TapGesture().onEnded { focused = true })
    }
}

struct DayPicker: View {
    let title: String
    @Binding var selection: Day

    var body: some View {
        DatePicker(title, selection: Binding(
            get: { selection.localDate() },
            set: { selection = Day(local: $0) }
        ), displayedComponents: .date)
    }
}

private struct TabletIconSection: View {
    @Binding var selection: TabletIcon?

    var body: some View {
        Section("Tablet icon") {
            if let icon = Binding($selection) {
                HStack {
                    TabletIconView(icon: icon.wrappedValue)
                    Text(icon.wrappedValue.description).accessibilityHidden(true)
                }
                Picker("Shape", selection: icon.shape) {
                    ForEach(TabletIcon.Shape.allCases, id: \.self) { shape in
                        Text(shape.rawValue.capitalized).tag(shape)
                    }
                }
                .onChange(of: icon.wrappedValue.shape) { _, shape in
                    if !shape.supportsScore { icon.wrappedValue.scored = false }
                }
                Picker("Size", selection: icon.size) {
                    ForEach(TabletIcon.Size.allCases, id: \.self) { size in
                        Text(size.rawValue.capitalized).tag(size)
                    }
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))]) {
                    ForEach(TabletIcon.palette, id: \.hex) { color in
                        let selected = icon.wrappedValue.color.uppercased() == color.hex
                        Button { icon.wrappedValue.color = color.hex } label: {
                            Circle().fill(Color(hex: color.hex))
                                .strokeBorder(.primary.opacity(0.35))
                                .frame(width: 30, height: 30)
                                .frame(width: 44, height: 44)
                                .overlay {
                                    if selected { Circle().strokeBorder(Color.actionBlue, lineWidth: 3) }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(color.name)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                if icon.wrappedValue.shape.supportsScore {
                    Toggle("Score line", isOn: icon.scored)
                }
                Button("Remove tablet icon", role: .destructive) { selection = nil }
            } else {
                Button("Add tablet icon") { selection = TabletIcon() }
            }
        }
    }
}
