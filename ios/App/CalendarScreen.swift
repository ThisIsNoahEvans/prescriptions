import SwiftUI
import UIKit

struct CalendarScreen: View {
    @Environment(AppSession.self) private var session
    @Environment(Tracker.self) private var tracker
    @State private var selection = Day()
    @State private var visibleMonth = Day()
    @State private var jump = 0

    var body: some View {
        let events = tracker.library.agenda(on: session.today)
        let grouped = Dictionary(grouping: events, by: \.date)
        let month = grouped.keys.filter { sameMonth($0, visibleMonth) }.sorted()
        NavigationStack {
            ScrollViewReader { proxy in
                List {
                    Section {
                        MonthView(events: grouped, selected: $selection, visible: $visibleMonth, jump: jump)
                            .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
                            .id("month")
                    } footer: {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 14) { legend }
                            VStack(alignment: .leading, spacing: 6) { legend }
                        }
                    }
                    if sameMonth(selection, visibleMonth) {
                        Section(selection.full) {
                            let daily = grouped[selection] ?? []
                            if daily.isEmpty {
                                Text("No activity on this day").foregroundStyle(Color.supportingText)
                            } else {
                                ForEach(daily) { event in row(event) }
                            }
                        }
                    }
                    Section(visibleMonth.localDate().formatted(.dateTime.month(.wide).year())) {
                        if month.isEmpty {
                            Text("No activity this month").foregroundStyle(Color.supportingText)
                        }
                        ForEach(month) { date in
                            Button {
                                selection = date
                                jump += 1
                                withAnimation { proxy.scrollTo("month", anchor: .top) }
                            } label: {
                                HStack(alignment: .firstTextBaseline) {
                                    Text(date.localDate().formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated)))
                                        .fontWeight(.medium)
                                    Spacer()
                                    Text(summary(grouped[date] ?? [])).foregroundStyle(Color.supportingText)
                                }
                                .frame(minHeight: 32)
                                .contentShape(.rect)
                            }
                        }
                    }
                }
                .navigationTitle("Calendar")
                .navigationDestination(for: String.self) { PrescriptionDetail(id: $0) }
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Today") {
                            selection = session.today
                            visibleMonth = session.today
                            jump += 1
                            withAnimation { proxy.scrollTo("month", anchor: .top) }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private var legend: some View {
        Label { Text("Delivery") } icon: { Image(systemName: "shippingbox.fill").foregroundStyle(.blue) }
        Label { Text("Reorder") } icon: { Image(systemName: "cart.fill").foregroundStyle(.orange) }
        Label { Text("Expiry") } icon: { Image(systemName: "hourglass").foregroundStyle(.purple) }
        Label { Text("Last day") } icon: { Image(systemName: "calendar.badge.clock").foregroundStyle(.red) }
    }

    private func sameMonth(_ lhs: Day, _ rhs: Day) -> Bool {
        lhs.components.year == rhs.components.year && lhs.components.month == rhs.components.month
    }

    private func summary(_ events: [AgendaEvent]) -> String {
        if let first = events.first, events.count == 1 { return first.kind.title }
        return "\(events.count) events"
    }

    @ViewBuilder private func row(_ event: AgendaEvent) -> some View {
        if let record = tracker.library.prescription(event.prescriptionID) {
            NavigationLink(value: record.id) {
                Label {
                    Text(record.name).font(.headline)
                    Text(event.kind.title).font(.subheadline).foregroundStyle(Color.supportingText)
                    if event.usesFutureDelivery {
                        Text("Assumes the scheduled delivery arrives").font(.caption).foregroundStyle(Color.supportingText)
                    }
                } icon: {
                    Image(systemName: event.kind.symbol).foregroundStyle(Color(uiColor: event.kind.colour))
                }
            }
        }
    }
}

private extension AgendaEvent.Kind {
    var colour: UIColor {
        switch self {
        case .delivery: .systemBlue
        case .reorder: .systemOrange
        case .expiry: .systemPurple
        case .renewal: .systemTeal
        case .runOut: .systemRed
        }
    }
}

/// Use UIKit's month navigation, locale and accessibility. The agenda beneath
/// lists every item even on crowded dates or for people who don't use colour.
private struct MonthView: UIViewRepresentable {
    let events: [Day: [AgendaEvent]]
    @Binding var selected: Day
    @Binding var visible: Day
    let jump: Int

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICalendarView {
        let view = UICalendarView()
        var calendar = Day.calendar()
        calendar.locale = .autoupdatingCurrent
        view.calendar = calendar
        view.delegate = context.coordinator
        view.selectionBehavior = UICalendarSelectionSingleDate(delegate: context.coordinator)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.required, for: .vertical)
        view.accessibilityIdentifier = "stock-calendar"
        return view
    }

    func updateUIView(_ view: UICalendarView, context: Context) {
        let previous = context.coordinator.parent
        context.coordinator.parent = self
        if previous.events != events {
            let changed = Set(previous.events.keys).union(events.keys).filter { previous.events[$0] != events[$0] }
            view.reloadDecorations(forDateComponents: changed.map(\.components), animated: false)
        }
        if let selection = view.selectionBehavior as? UICalendarSelectionSingleDate,
           selection.selectedDate == nil || previous.selected != selected || previous.jump != jump {
            selection.setSelected(selected.components, animated: false)
            view.setVisibleDateComponents(selected.components, animated: false)
        }
    }

    final class Coordinator: NSObject, UICalendarSelectionSingleDateDelegate, UICalendarViewDelegate {
        var parent: MonthView
        init(_ parent: MonthView) { self.parent = parent }

        private func day(_ components: DateComponents?) -> Day? {
            guard let year = components?.year, let month = components?.month,
                  let date = Day.calendar().date(from: DateComponents(year: year, month: month, day: components?.day ?? 1,
                                                                       hour: 12)) else { return nil }
            return Day(local: date)
        }

        func dateSelection(_ selection: UICalendarSelectionSingleDate, canSelectDate dateComponents: DateComponents?) -> Bool {
            dateComponents != nil
        }

        func dateSelection(_ selection: UICalendarSelectionSingleDate, didSelectDate dateComponents: DateComponents?) {
            guard let new = day(dateComponents) else { return }
            parent.selected = new
            parent.visible = new
        }

        func calendarView(_ calendarView: UICalendarView, didChangeVisibleDateComponentsFrom previous: DateComponents) {
            guard let visible = day(calendarView.visibleDateComponents) else { return }
            Task { @MainActor [weak self] in self?.parent.visible = visible }
        }

        func calendarView(_ calendarView: UICalendarView, decorationFor dateComponents: DateComponents) -> UICalendarView.Decoration? {
            guard let date = day(dateComponents), let events = parent.events[date], let first = events.first else { return nil }
            let colours = events.reduce(into: [UIColor]()) { result, event in
                if !result.contains(event.kind.colour) { result.append(event.kind.colour) }
            }
            if colours.count == 1 { return .default(color: first.kind.colour, size: .medium) }
            return .customView {
                let stack = UIStackView(frame: CGRect(x: 0, y: 0, width: colours.count * 7 - 2, height: 5))
                stack.spacing = 2
                for colour in colours {
                    let dot = UIView()
                    dot.backgroundColor = colour
                    dot.layer.cornerRadius = 2.5
                    dot.widthAnchor.constraint(equalToConstant: 5).isActive = true
                    dot.heightAnchor.constraint(equalToConstant: 5).isActive = true
                    stack.addArrangedSubview(dot)
                }
                return stack
            }
        }
    }
}
