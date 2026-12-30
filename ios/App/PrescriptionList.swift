import SwiftUI

extension Color {
    static let actionBlue = Color("AccentColor")
    static let supportingText = Color.primary.opacity(0.76)

    init(hex: String) {
        let rgb = Int(hex.dropFirst(), radix: 16) ?? 0x2563EB
        self.init(.sRGB, red: Double((rgb >> 16) & 255) / 255,
                  green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

struct CategoryLabel: View {
    let category: Category
    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(Color(hex: category.color))
                .overlay(Circle().stroke(.primary.opacity(0.22), lineWidth: 0.5))
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)
            Text(category.name)
        }
    }
}

extension OpenOrder {
    var label: String { late ? "Ordered \(ordered.full), not logged" : "Ordered \(ordered.full)" }
}

extension Supply {
    /// An order on its way replaces the prompt to order. A late one does not.
    func label(with order: OpenOrder?) -> String {
        guard let order else { return orderLabel }
        return order.late ? "\(orderLabel) · \(order.label)" : order.label
    }

    func symbol(with order: OpenOrder?) -> String {
        order.map { !$0.late } == true ? "shippingbox" : orderSymbol
    }

    func color(with order: OpenOrder?) -> Color {
        order.map { !$0.late } == true && !exhausted ? .actionBlue : prominentColor
    }

    var coverageLabel: String {
        if exhausted { return "No full days covered" }
        if startsLater { return "\(daysLeft) \(daysLeft == 1 ? "day" : "days") from start" }
        if daysLeft == 0 { return "Covered through today" }
        return "\(daysLeft) full \(daysLeft == 1 ? "day" : "days") left"
    }

    var prominentColor: Color {
        if exhausted { return .red }
        return needsOrder ? Color(uiColor: .systemOrange) : .actionBlue
    }

    var orderSymbol: String {
        if exhausted { return "exclamationmark.circle.fill" }
        return needsOrder ? "cart.fill" : "cart"
    }
}

private struct StockRow: Identifiable {
    var id: String { record.id }
    let record: Prescription
    let supply: Supply?
    let category: Category?
    let order: OpenOrder?

    var awaiting: Bool { order.map { !$0.late } ?? false }
    var due: Bool { !record.isPaused && supply?.needsOrder == true && !awaiting }
}

struct PrescriptionList: View {
    private enum Sort: String, CaseIterable { case order = "Order date", name = "Name", latest = "Recently added" }
    private enum Filter: Equatable { case all, uncategorised, category(String) }

    @Environment(Tracker.self) private var tracker
    @Environment(AppSession.self) private var session
    @State private var query = ""
    @State private var sort: Sort = .order
    @State private var filter = Filter.all
    @State private var dueOnly = false
    @State private var showingSync = false
    @State private var adding = false
    @State private var delivery: Prescription?
    @State private var logged: LoggedDelivery?
    @State private var sharing = false
    @State private var error: String?

    private var items: [StockRow] {
        let library = tracker.library
        return library.prescriptions.map { record in
            StockRow(record: record, supply: record.supply(on: session.today), category: library.category(record.categoryID),
                     order: record.openOrder(on: session.today))
        }
    }

    private func visible(_ all: [StockRow]) -> [StockRow] {
        let text = Input.tidy(query)
        return all.filter { item in
            if dueOnly && !item.due { return false }
            if case .category(let id) = filter, item.category?.id != id { return false }
            if filter == .uncategorised && item.category != nil { return false }
            return text.isEmpty || [item.record.name, item.record.notes, item.category?.name ?? ""].contains {
                $0.localizedStandardContains(text)
            }
        }.sorted { lhs, rhs in
            switch sort {
            case .order:
                if lhs.record.isPaused != rhs.record.isPaused { return !lhs.record.isPaused }
                if lhs.record.isAsNeeded != rhs.record.isAsNeeded { return !lhs.record.isAsNeeded }
                // With an order on its way, the last covered day is the next date to watch.
                func next(_ row: StockRow) -> Int {
                    guard let supply = row.supply else { return Int.min }
                    return row.awaiting ? supply.asOf.distance(to: supply.lastDay) : supply.orderIn
                }
                let a = next(lhs)
                let b = next(rhs)
                if a != b { return a < b }
            case .latest:
                if lhs.record.createdAt != rhs.record.createdAt { return lhs.record.createdAt > rhs.record.createdAt }
            case .name: break
            }
            let comparison = lhs.record.name.localizedStandardCompare(rhs.record.name)
            return comparison == .orderedSame ? lhs.id < rhs.id : comparison == .orderedAscending
        }
    }

    var body: some View {
        let all = items
        let filtered = visible(all)
        NavigationStack {
            List {
                if tracker.cloud && tracker.needsSyncAttention {
                    Section {
                        Button { showingSync = true } label: { SyncLabel() }
                            .tint(.primary)
                    }
                }
                if tracker.initialLoad {
                    ProgressView("Loading prescriptions")
                } else if all.isEmpty {
                    Section {
                        ContentUnavailableView {
                            Label("No prescriptions yet", systemImage: "pills")
                        } description: {
                            Text("Add a pack to estimate your next order date.")
                        } actions: {
                            Button("Add Prescription") { adding = true }.buttonStyle(.borderedProminent)
                        }
                    }
                    .listRowBackground(Color.clear)
                } else {
                    if query.isEmpty, filter == .all {
                        orderSummary(all)
                    }
                    if filtered.isEmpty {
                        ContentUnavailableView {
                            Label("No matches", systemImage: "magnifyingglass")
                        } description: {
                            Text("Try another name, note or category.")
                        } actions: {
                            Button("Clear Filters") { reset() }
                        }
                        .listRowBackground(Color.clear)
                    } else {
                        Section {
                            ForEach(filtered) { row in
                                NavigationLink(value: row.id) { PrescriptionRow(item: row, today: session.today) }
                                    .accessibilityIdentifier("prescription.row")
                                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                        Button("Log Delivery", systemImage: "shippingbox") { delivery = row.record }
                                            .tint(.actionBlue)
                                        if !row.record.isPaused && row.order == nil {
                                            Button("Mark as Ordered", systemImage: "cart.badge.plus") { markOrdered(row.record) }
                                                .tint(.indigo)
                                        }
                                    }
                                    .contextMenu {
                                        Button("Log Delivery", systemImage: "shippingbox") { delivery = row.record }
                                        if !row.record.isPaused && row.order == nil {
                                            Button("Mark as Ordered", systemImage: "cart.badge.plus") { markOrdered(row.record) }
                                        }
                                    }
                                    .accessibilityActions {
                                        Button("Log Delivery") { delivery = row.record }
                                        if !row.record.isPaused && row.order == nil {
                                            Button("Mark as Ordered") { markOrdered(row.record) }
                                        }
                                    }
                            }
                        } header: {
                            Text(listTitle(filtered.count))
                        } footer: {
                            Text("Estimates use the daily amount you entered. Check the pack for your actual supply.")
                        }
                    }
                }
            }
            .navigationTitle("Prescriptions")
            .navigationBarTitleDisplayMode(.large)
            .navigationDestination(for: String.self) { PrescriptionDetail(id: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { orderMenu }
                if !all.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Reorder List", systemImage: "list.clipboard") { sharing = true }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Add Prescription", systemImage: "plus") { adding = true }
                        .accessibilityIdentifier("prescription.add")
                }
            }
            .sheet(isPresented: $sharing) {
                OrderListEditor(library: tracker.library, today: session.today)
            }
            .sheet(isPresented: $adding) {
                PrescriptionEditor(today: session.today, defaults: tracker.library.defaults)
            }
            .undoDelivery($logged)
            .sheet(item: $delivery) { record in
                DeliveryEditor(record: record, today: session.today) {
                    logged = LoggedDelivery(recordID: record.id, name: record.name, delivery: $0)
                }
            }
            .notice($error)
            .sheet(isPresented: $showingSync) {
                NavigationStack { SyncScreen().toolbar { Button("Done") { showingSync = false } } }
            }
            .onChange(of: tracker.library.categories) {
                if case .category(let id) = filter, tracker.library.category(id) == nil { filter = .all }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "Name, category or note")
    }

    private func markOrdered(_ record: Prescription) {
        do { try tracker.save([.edit(record.id, .order(from: record.order, to: record.newOrder(on: session.today)))]) }
        catch { self.error = friendlyError(error) }
    }

    private func listTitle(_ count: Int) -> String {
        var title = "All prescriptions"
        switch filter {
        case .all: break
        case .category(let id): title = tracker.library.category(id)?.name ?? "Uncategorised"
        case .uncategorised: title = "Uncategorised"
        }
        if !query.isEmpty { title = "Results" }
        if dueOnly { title = "Due to order" }
        return "\(title) · \(count)"
    }

    private func reset() {
        filter = .all
        dueOnly = false
        query = ""
    }

    private var orderMenu: some View {
        Menu {
            Picker("Sort by", selection: $sort) {
                ForEach(Sort.allCases, id: \.self) { order in Text(order.rawValue).tag(order) }
            }
            .pickerStyle(.inline)
            Toggle("Due to order", isOn: $dueOnly)
            if !tracker.library.categories.isEmpty {
                Section("Category") {
                    Button { filter = .all } label: { selected("All categories", active: filter == .all) }
                    ForEach(tracker.library.categories.sorted { $0.name < $1.name }) { category in
                        Button { filter = .category(category.id) } label: {
                            selected(category.name, active: filter == .category(category.id))
                        }
                    }
                    Button { filter = .uncategorised } label: {
                        selected("Uncategorised", active: filter == .uncategorised)
                    }
                }
            }
            if dueOnly || filter != .all { Button("Clear Filters", action: reset) }
        } label: {
            Label("Filter and Sort", systemImage: "line.3.horizontal.decrease.circle" +
                    (dueOnly || filter != .all ? ".fill" : ""))
        }
    }

    @ViewBuilder private func selected(_ title: String, active: Bool) -> some View {
        if active { Label(title, systemImage: "checkmark") } else { Text(title) }
    }

    @ViewBuilder private func orderSummary(_ all: [StockRow]) -> some View {
        let due = all.filter(\.due).count
        let next = all.filter { !$0.record.isPaused && !$0.awaiting }.compactMap(\.supply).filter { !$0.needsOrder }.map(\.orderDay).min()
        Section {
            if due > 0 || dueOnly {
                Button {
                    withAnimation { dueOnly.toggle() }
                } label: {
                    HStack(spacing: 14) {
                        Image(systemName: "cart.fill").font(.title2).foregroundStyle(.tint)
                            .frame(width: 44, height: 44)
                            .background(.tint.opacity(0.12), in: .circle)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(due) to reorder").font(.headline).foregroundStyle(.primary)
                            Text(dueOnly ? "Show all prescriptions" : "Show only these")
                                .font(.subheadline).foregroundStyle(.tint)
                        }
                        Spacer()
                        Image(systemName: dueOnly ? "checkmark.circle.fill" : "circle")
                            .font(.title3)
                    }
                    .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
                .accessibilityValue(dueOnly ? "Filtering" : "Showing all")
            } else if let next {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Next order").font(.subheadline).foregroundStyle(Color.supportingText)
                        Text(next.localDate().formatted(.dateTime.weekday(.wide).day().month(.wide)))
                            .font(.title3.weight(.semibold))
                    }
                } icon: {
                    Image(systemName: "calendar.badge.clock").font(.title2).foregroundStyle(.tint)
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

private struct PrescriptionRow: View {
    let item: StockRow
    let today: Day

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                if let icon = item.record.tabletIcon { TabletIconView(icon: icon) }
                Text(item.record.name).font(.headline)
                if !item.record.photos.isEmpty {
                    Spacer(minLength: 0)
                    Label("\(item.record.photos.count)", systemImage: "photo")
                        .labelStyle(.titleAndIcon).font(.caption).foregroundStyle(Color.supportingText)
                        .fixedSize()
                        .accessibilityLabel("\(item.record.photos.count) pack photos")
                }
            }
            if let category = item.category {
                CategoryLabel(category: category).font(.caption).foregroundStyle(Color.supportingText)
            }
            if item.record.isPaused {
                Label("Paused", systemImage: "pause.circle").font(.subheadline.weight(.medium))
                if let supply = item.supply {
                    Text("\(supply.remaining.display) tablets left · No reminders")
                        .font(.subheadline).foregroundStyle(Color.supportingText).monospacedDigit()
                }
            } else if item.record.isAsNeeded {
                Text("As needed · No stock reminders").font(.subheadline)
                if let order = item.order {
                    Label(order.label, systemImage: "shippingbox").font(.subheadline.weight(.medium))
                }
            } else if let supply = item.supply {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: supply.symbol(with: item.order)).foregroundStyle(supply.color(with: item.order))
                    Text(supply.label(with: item.order))
                }
                .font(.subheadline.weight(.medium))
                Text("\(supply.remaining.display) \(supply.remaining == 1 ? "tablet" : "tablets") · \(supply.coverageLabel)")
                    .font(.subheadline).foregroundStyle(Color.supportingText).monospacedDigit()
            } else {
                Label("Check supply details", systemImage: "exclamationmark.triangle")
            }
            if let date = item.record.renewalDate {
                let status = date < today ? " (overdue)" : date == today ? " (due today)" : ""
                Text("Renew with doctor by \(date.full)\(status)").font(.subheadline.weight(.medium))
            }
            if !Input.tidy(item.record.notes).isEmpty {
                Text(item.record.notes).font(.footnote).foregroundStyle(Color.supportingText).lineLimit(1)
                    .accessibilityLabel("Has notes")
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

extension TabletIcon {
    static let palette: [(hex: String, name: String)] = [
        ("#FFFFFF", "White"), ("#F5EFE0", "Cream"), ("#FACC15", "Yellow"),
        ("#FB923C", "Orange"), ("#F472B6", "Pink"), ("#EF4444", "Red"),
        ("#60A5FA", "Light blue"), ("#2563EB", "Blue"), ("#34D399", "Green"),
        ("#A78BFA", "Purple"), ("#A16207", "Brown")
    ]

    var description: String {
        let name = Self.palette.first { $0.hex == color.uppercased() }?.name.lowercased() ?? color
        let score = scored && shape.supportsScore ? ", scored" : ""
        return "\(size.rawValue.capitalized) \(shape.rawValue) \(name) tablet\(score)"
    }
}

struct TabletIconView: View {
    let icon: TabletIcon

    // Share the web view's 40-point coordinate system and relative sizes.
    private var outline: Path {
        switch icon.shape {
        case .round: Path(ellipseIn: CGRect(x: 5, y: 5, width: 30, height: 30))
        case .oval: Path(ellipseIn: CGRect(x: 3, y: 9.5, width: 34, height: 21))
        case .capsule: Path(roundedRect: CGRect(x: 4.5, y: 12, width: 31, height: 16), cornerRadius: 8)
        case .oblong: Path(roundedRect: CGRect(x: 4, y: 11, width: 32, height: 18), cornerRadius: 6)
        case .square: Path(roundedRect: CGRect(x: 7.5, y: 7.5, width: 25, height: 25), cornerRadius: 6)
        case .diamond:
            Path(roundedRect: CGRect(x: -11, y: -11, width: 22, height: 22), cornerRadius: 4.5)
                .applying(CGAffineTransform(translationX: 20, y: 20).rotated(by: .pi / 4))
        case .triangle:
            Path { path in
                path.addLines([CGPoint(x: 20, y: 4), CGPoint(x: 37, y: 33), CGPoint(x: 3, y: 33)])
                path.closeSubpath()
            }
        }
    }

    var body: some View {
        Canvas { context, _ in
            let path = outline
            context.fill(path, with: .color(Color(hex: icon.color)))
            context.stroke(path, with: .color(.primary.opacity(0.65)), lineWidth: 1.8)
            context.clip(to: path)
            if icon.shape == .capsule {
                context.fill(Path(CGRect(x: 20, y: 12, width: 16, height: 16)), with: .color(.white.opacity(0.55)))
            }
            if icon.shape == .capsule || (icon.scored && icon.shape.supportsScore) {
                let vertical = [.oval, .oblong, .capsule].contains(icon.shape)
                var line = Path()
                line.move(to: vertical ? CGPoint(x: 20, y: 0) : CGPoint(x: 0, y: 20))
                line.addLine(to: vertical ? CGPoint(x: 20, y: 40) : CGPoint(x: 40, y: 20))
                context.stroke(line, with: .color(.white.opacity(0.7)), lineWidth: 3)
                context.stroke(line, with: .color(.black.opacity(0.65)), lineWidth: 1.6)
            }
        }
        .frame(width: 40, height: 40)
        .rotationEffect(.degrees(icon.shape == .capsule ? -24 : 0))
        .scaleEffect(icon.size == .small ? 0.68 : icon.size == .medium ? 0.86 : 1)
        .accessibilityElement()
        .accessibilityLabel(icon.description)
    }
}
