import SwiftUI

struct ReminderDaysEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(\.dismiss) private var dismiss
    @State private var draft: ReminderDaysDraft
    @State private var error: String?
    @State private var input = ""

    init(current: [Int]) {
        _draft = State(initialValue: ReminderDaysDraft(current))
    }

    var body: some View {
        NavigationStack {
            Form { OffsetFields(days: $draft.days, text: $input) }
                .navigationTitle("Default Reminder Days")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Save") {
                            do {
                                let next = try OffsetFields.includingInput(draft.days, input)
                                if let change = draft.change(to: next) { try tracker.save([change]) }
                                dismiss()
                            } catch { self.error = friendlyError(error) }
                        }
                        .saveAppearance()
                        .disabled(draft.days.isEmpty && input.isEmpty)
                    }
                }
                .formKeyboard()
                .notice($error)
        }
    }
}

struct OffsetFields: View {
    @Binding var days: [Int]
    @Binding var text: String
    @State private var error: String?

    var body: some View {
        Section {
            ForEach(days, id: \.self) { value in
                HStack {
                    Text("\(dayCount(value)) before")
                    Spacer()
                    Button(role: .destructive) {
                        days.removeAll { $0 == value }
                    } label: {
                        Image(systemName: "minus.circle")
                            .frame(width: 44, height: 44)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove \(dayCount(value))")
                }
            }
            if days.count < 10 {
                HStack {
                    TextField("Days before", text: $text, prompt: .fieldHint("Days before")).keyboardType(.numberPad)
                    Button("Add") {
                        do {
                            days = try Self.includingInput(days, text)
                            text = ""
                        } catch { self.error = friendlyError(error) }
                    }
                    .disabled(text.isEmpty)
                    .buttonStyle(.borderless)
                    .frame(minHeight: 44)
                }
            }
        } header: {
            Text("Reminder days")
        } footer: {
            Text("Choose up to ten reminders before the last covered day. A value of 10 skips weekends and bank holidays in England and Wales. Other values count calendar days. Use a whole number from 1 to 3,650.")
        }
        .notice($error)
    }

    static func includingInput(_ days: [Int], _ text: String) throws -> [Int] {
        var values = days
        if !Input.tidy(text).isEmpty {
            guard let number = Input.whole(text), Thresholds.range.contains(number), !days.contains(number) else {
                throw TrackerError("Enter a different day between 1 and 3,650.")
            }
            values.append(number)
        }
        guard let result = Thresholds.cleaned(values) else { throw TrackerError("Choose at least one reminder day.") }
        return result
    }
}
