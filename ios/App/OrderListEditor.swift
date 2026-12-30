import SwiftUI

struct OrderListEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var selected: Set<String>
    @State private var includeDates = false

    init(library: Library, today: Day) {
        _selected = State(initialValue: Set(library.prescriptions.filter {
            $0.activeSupply(on: today)?.needsOrder == true && !$0.awaitsDelivery(on: today)
        }.map(\.id)))
    }

    var body: some View {
        let order = OrderList(library: tracker.library, selected: selected, today: session.today, includeDates: includeDates)
        NavigationStack {
            Form {
                Section {
                    ForEach(tracker.library.prescriptions.sorted { $0.name < $1.name }) { item in
                        let chosen = selected.contains(item.id)
                        Button {
                            if chosen { selected.remove(item.id) } else { selected.insert(item.id) }
                        } label: {
                            HStack {
                                Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(chosen ? Color.actionBlue : .secondary)
                                    .font(.title2)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.name).font(.headline)
                                    if item.isPaused {
                                        Text("Paused").font(.subheadline).foregroundStyle(Color.supportingText)
                                    } else if let supply = item.supply(on: session.today) {
                                        Text(supply.label(with: item.openOrder(on: session.today)))
                                            .font(.subheadline).foregroundStyle(Color.supportingText)
                                    }
                                }
                                Spacer()
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                    }
                    Toggle("Include estimated order dates", isOn: $includeDates)
                } header: {
                    Text("Choose prescriptions")
                }
                if !order.text.isEmpty {
                    Section {
                        Text(order.text).font(.callout).textSelection(.enabled)
                        ShareLink(item: order.text, preview: SharePreview("Reorder list")) {
                            ActionLabel("Share Reorder List", systemImage: "square.and.arrow.up")
                        }
                    } header: {
                        Text("Preview")
                    } footer: {
                        Text("Sharing sends only the text above. It includes private health information. Check the recipient before you send it.")
                    }
                }
            }
            .navigationTitle("Reorder List")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
