import SwiftUI

struct CategoryChooser: View {
    @Environment(Tracker.self) private var tracker
    @Binding var category: String?
    @State private var adding = false

    var body: some View {
        Picker("Category", selection: $category) {
            Text("Uncategorised").tag(String?.none)
            if let category, tracker.library.category(category) == nil {
                Text("Uncategorised (removed)").tag(Optional(category))
            }
            ForEach(tracker.library.categories.sorted { $0.name < $1.name }) { item in
                CategoryLabel(category: item).tag(Optional(item.id))
            }
        }
        Button { adding = true } label: {
            ActionLabel("New Category", systemImage: "plus")
        }
        .sheet(isPresented: $adding) {
            CategoryEditor { id in category = id }
        }
    }
}

struct CategoriesScreen: View {
    @Environment(Tracker.self) private var tracker
    @State private var adding = false
    @State private var editing: Category?
    @State private var removing: Category?
    @State private var error: String?

    var body: some View {
        List {
            if tracker.library.categories.isEmpty {
                ContentUnavailableView {
                    Label("No categories", systemImage: "tag")
                } description: {
                    Text("Group your prescriptions so they’re easier to find.")
                } actions: {
                    Button("New Category") { adding = true }
                }
                .listRowBackground(Color.clear)
            }
            ForEach(tracker.library.categories.sorted { $0.name < $1.name }) { item in
                let count = tracker.library.prescriptions.filter { $0.categoryID == item.id }.count
                Button { editing = item } label: {
                    HStack {
                        CategoryLabel(category: item)
                        Spacer()
                        Text("\(count)").foregroundStyle(Color.supportingText)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                    .frame(minHeight: 32)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Edit category")
                .swipeActions(allowsFullSwipe: false) {
                    Button("Delete", systemImage: "trash", role: .destructive) { removing = item }
                }
                .contextMenu {
                    Button("Edit", systemImage: "pencil") { editing = item }
                    Button("Delete", systemImage: "trash", role: .destructive) { removing = item }
                }
            }
        }
        .navigationTitle("Categories")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New Category", systemImage: "plus") { adding = true }
            }
        }
        .sheet(isPresented: $adding) { CategoryEditor() }
        .sheet(item: $editing) { item in CategoryEditor(category: item) }
        .alert("Delete category?", isPresented: Binding(get: { removing != nil }, set: {
            if !$0 { removing = nil }
        }), presenting: removing) { item in
            Button("Delete", role: .destructive) {
                do { try tracker.save([.deleteCategory(item.id)]) }
                catch { self.error = friendlyError(error) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("Prescriptions in \(item.name) will become uncategorised. Their stock and history won’t change.")
        }
        .notice($error)
    }
}

struct CategoryEditor: View {
    @Environment(Tracker.self) private var tracker
    @Environment(\.dismiss) private var dismiss
    private let original: Category?
    private let completion: (String) -> Void
    @State private var name: String
    @State private var colour: Color
    @State private var error: String?

    init(category: Category? = nil, completion: @escaping (String) -> Void = { _ in }) {
        original = category
        self.completion = completion
        _name = State(initialValue: category?.name ?? "")
        _colour = State(initialValue: Color(hex: category?.color ?? Category.palette[0]))
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Category name", text: $name, prompt: .fieldHint("Category name"))
                    .accessibilityIdentifier("category.name")
                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 6) {
                        ForEach(Array(Category.palette.enumerated()), id: \.offset) { index, code in
                            Button {
                                colour = Color(hex: code)
                            } label: {
                                Circle().fill(Color(hex: code))
                                    .frame(width: 32, height: 32)
                                    .overlay {
                                        if hex == code { Image(systemName: "checkmark").bold().foregroundStyle(.white) }
                                    }
                                    .frame(width: 44, height: 44)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(["Blue", "Green", "Amber", "Red", "Purple",
                                                 "Pink", "Cyan", "Lime", "Orange", "Indigo"][index])
                            .accessibilityAddTraits(hex == code ? .isSelected : [])
                        }
                    }
                    ColorPicker("Custom colour", selection: $colour, supportsOpacity: false)
                } header: {
                    Text("Colour")
                }
            }
            .navigationTitle(original == nil ? "New Category" : "Edit Category")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Save") { save() }.saveAppearance().disabled(Input.tidy(name).isEmpty)
                }
            }
            .notice($error)
        }
    }

    private var hex: String {
        let rgb = colour.resolve(in: EnvironmentValues())
        let parts = [rgb.red, rgb.green, rgb.blue].map { Int((max(0, min(1, $0)) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", parts[0], parts[1], parts[2])
    }

    private func save() {
        var item = original ?? Category(name: "", color: hex)
        item.name = Input.tidy(name)
        item.color = hex
        do {
            try tracker.save([.category(before: original, after: item)])
            completion(item.id)
            dismiss()
        } catch { self.error = friendlyError(error) }
    }
}
