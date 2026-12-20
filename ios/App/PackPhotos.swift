import SwiftUI
import PhotosUI
import AVFoundation

struct DraftPhoto: Identifiable {
    let id = UUID()
    let bytes: Data
}

struct NewPhotos: View {
    @Binding var photos: [DraftPhoto]
    @Binding var loading: Bool

    var body: some View {
        Section {
            if !photos.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 12) {
                        ForEach(photos) { photo in
                            if let image = UIImage(data: photo.bytes) {
                                Image(uiImage: image)
                                    .resizable().scaledToFill().frame(width: 110, height: 110)
                                    .clipShape(.rect(cornerRadius: 14))
                                    .overlay(alignment: .topTrailing) {
                                        Button {
                                            photos.removeAll { $0.id == photo.id }
                                        } label: {
                                            Image(systemName: "xmark.circle.fill")
                                                .symbolRenderingMode(.palette)
                                                .foregroundStyle(.white, .black.opacity(0.72))
                                                .font(.title2)
                                                .frame(width: 44, height: 44)
                                                .contentShape(.rect)
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel("Remove selected photo")
                                    }
                            }
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            PhotoInput(count: photos.count, loading: $loading) { data in
                photos.append(contentsOf: data.map { DraftPhoto(bytes: $0) })
            }
        } header: {
            Text("Pack photos · \(photos.count) of \(PackPhoto.limit)")
        } footer: {
            Text("Add up to five photos. Check for personal information on labels before adding a picture.")
        }
    }
}

struct PackPhotos: View {
    @Environment(Tracker.self) private var tracker
    let record: Prescription
    @State private var loading = false
    @State private var selected: PackPhoto?
    @State private var remove: PackPhoto?
    @State private var message: String?
    @State private var loaded = [String: UIImage]()

    var body: some View {
        Section {
            if !record.photos.isEmpty {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 76, maximum: 120), spacing: 10)], spacing: 10) {
                    ForEach(Array(record.photos.enumerated()), id: \.element.id) { index, photo in
                        PhotoTile(photo: photo, recordID: record.id, images: $loaded) {
                            if photo.unavailable { remove = photo } else { selected = photo }
                        }
                        .accessibilityLabel(photo.unavailable ? "Unavailable photo \(index + 1)" : "Pack photo \(index + 1)")
                        .contextMenu {
                            Button("Remove Photo", systemImage: "trash", role: .destructive) { remove = photo }
                        }
                    }
                }
                .padding(.vertical, 4)
            }
            PhotoInput(count: record.photos.count, loading: $loading) { data in
                try tracker.addPhotos(data, to: record.id)
            }
        } header: {
            Text("Pack photos · \(record.photos.count) of \(PackPhoto.limit)")
        } footer: {
            if record.photos.contains(where: \.unavailable) {
                Text("An unrecognised photo link can’t be opened. Removing its reference leaves the original file untouched.")
            } else if tracker.cloud {
                Text("Photos are shared with your account. You need a connection to view synced photos.")
            }
        }
        .onChange(of: record.photos) {
            let keep = Set(record.photos.map(\.id))
            loaded = loaded.filter { keep.contains($0.key) }
        }
        .fullScreenCover(item: $selected) { photo in
            PhotoViewer(recordID: record.id, initial: photo.id, images: $loaded)
        }
        .alert("Remove photo?", isPresented: Binding(get: { remove != nil }, set: {
            if !$0 { remove = nil }
        }), presenting: remove) { photo in
            Button("Remove", role: .destructive) {
                do { try tracker.save([.detach(record.id, photo)]) }
                catch { message = friendlyError(error) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { photo in
            Text(photo.unavailable ? "This removes the link only." : "This removes the photo from this prescription.")
        }
        .notice($message)
    }
}

private struct PhotoInput: View {
    let count: Int
    @Binding var loading: Bool
    let receive: ([Data]) throws -> Void
    @State private var picks = [PhotosPickerItem]()
    @State private var showCamera = false
    @State private var cameraDenied = false
    @State private var message: String?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if loading {
                ProgressView("Preparing photos")
            } else if count < PackPhoto.limit {
                let choosePhotos = ActionLabel("Choose Photos", systemImage: "photo.on.rectangle")
                PhotosPicker(selection: $picks, maxSelectionCount: PackPhoto.limit - count,
                             selectionBehavior: .ordered, matching: .images, preferredItemEncoding: .current) {
                    choosePhotos
                }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button {
                        Task {
                            if await AVCaptureDevice.requestAccess(for: .video) { showCamera = true }
                            else { cameraDenied = true }
                        }
                    } label: {
                        ActionLabel("Take Photo", systemImage: "camera")
                    }
                }
            }
        }
        .onChange(of: picks) { _, items in
            guard !items.isEmpty else { return }
            loading = true
            Task {
                defer { picks = []; loading = false }
                var images = [Data]()
                for item in items {
                    if let source = try? await item.loadTransferable(type: Data.self),
                       let image = try? await PackImage.prepare(source) {
                        images.append(image)
                    }
                }
                do {
                    if !images.isEmpty { try receive(images) }
                    if images.count != items.count { message = "Some photos couldn’t be opened. Try choosing them again." }
                } catch { message = friendlyError(error) }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            Camera { data in
                showCamera = false
                guard let data else { return }
                loading = true
                Task {
                    defer { loading = false }
                    do { try receive([try await PackImage.prepare(data)]) }
                    catch { message = friendlyError(error) }
                }
            }.ignoresSafeArea()
        }
        .alert("Camera access is off", isPresented: $cameraDenied) {
            Button("Open Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Allow camera access to photograph a pack, or choose an existing photo.")
        }
        .notice($message, title: "Pack photos")
    }
}

private struct Camera: UIViewControllerRepresentable {
    let finish: (Data?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ view: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let finish: (Data?) -> Void
        init(finish: @escaping (Data?) -> Void) { self.finish = finish }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let photo = info[.originalImage] as? UIImage
            finish(photo?.jpegData(compressionQuality: 0.94) ?? Data())
        }
    }
}

private struct PhotoTile: View {
    @Environment(Tracker.self) private var tracker
    let photo: PackPhoto
    let recordID: String
    @Binding var images: [String: UIImage]
    var open: () -> Void
    @State private var failed = false

    var body: some View {
        Button(action: open) {
            Color(uiColor: .tertiarySystemFill)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image = images[photo.id] {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else if failed || photo.unavailable {
                        Image(systemName: "photo.badge.exclamationmark").font(.title3)
                    } else { ProgressView() }
                }
                .clipShape(.rect(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .task(id: photo) {
            guard !photo.unavailable, images[photo.id] == nil else { return }
            failed = false
            do {
                let bytes = try await tracker.loadPhoto(photo, prescriptionID: recordID)
                guard !Task.isCancelled, let image = UIImage(data: bytes) else { failed = true; return }
                images[photo.id] = image
            } catch { failed = true }
        }
    }
}

private struct PhotoViewer: View {
    @Environment(Tracker.self) private var tracker
    @Environment(\.dismiss) private var dismiss
    let recordID: String
    @Binding var images: [String: UIImage]
    @State private var current: String
    @State private var confirm: PackPhoto?
    @State private var message: String?

    init(recordID: String, initial: String, images: Binding<[String: UIImage]>) {
        self.recordID = recordID
        _current = State(initialValue: initial)
        _images = images
    }

    var body: some View {
        let photos = tracker.library.prescription(recordID)?.photos ?? []
        let index = photos.firstIndex { $0.id == current }
        NavigationStack {
            TabView(selection: $current) {
                ForEach(photos) { photo in
                    PhotoPage(photo: photo, recordID: recordID, images: $images).tag(photo.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .background(.black)
            .navigationTitle(index.map { "\($0 + 1) of \(photos.count)" } ?? "Pack photos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Remove Photo", systemImage: "trash", role: .destructive) {
                        confirm = photos.first { $0.id == current }
                    }
                }
            }
            .alert("Remove photo?", isPresented: Binding(get: { confirm != nil }, set: {
                if !$0 { confirm = nil }
            }), presenting: confirm) { photo in
                Button("Remove", role: .destructive) {
                    do {
                        try tracker.save([.detach(recordID, photo)])
                        dismiss()
                    } catch { message = friendlyError(error) }
                }
                Button("Cancel", role: .cancel) {}
            }
            .notice($message)
            .onChange(of: photos) { if !photos.contains(where: { $0.id == current }) { dismiss() } }
        }
        .preferredColorScheme(.dark)
    }
}

private struct PhotoPage: View {
    @Environment(Tracker.self) private var tracker
    let photo: PackPhoto
    let recordID: String
    @Binding var images: [String: UIImage]
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        Group {
            if let image = images[photo.id] {
                ZoomPhoto(image: image).accessibilityLabel("Pack photo. Pinch or double tap to zoom.")
            } else if failed || photo.unavailable {
                ContentUnavailableView {
                    Label("Photo unavailable", systemImage: "photo")
                } description: {
                    Text(photo.unavailable ? "Unrecognised photo link." : "Check your connection and try again.")
                } actions: {
                    if !photo.unavailable { Button("Try Again") { attempt += 1 } }
                }
            } else { ProgressView() }
        }
        .task(id: attempt) {
            guard !photo.unavailable, images[photo.id] == nil else { return }
            failed = false
            do {
                let bytes = try await tracker.loadPhoto(photo, prescriptionID: recordID)
                guard !Task.isCancelled, let image = UIImage(data: bytes) else { failed = true; return }
                images[photo.id] = image
            } catch { failed = true }
        }
    }
}

private struct ZoomPhoto: UIViewRepresentable {
    let image: UIImage
    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.minimumZoomScale = 1
        scroll.maximumZoomScale = 5
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        let content = context.coordinator.content
        content.contentMode = .scaleAspectFit
        content.image = image
        content.frame = scroll.bounds
        content.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        scroll.addSubview(content)
        scroll.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.zoom(_:)))
        tap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(tap)
        return scroll
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func updateUIView(_ view: UIScrollView, context: Context) {
        context.coordinator.content.image = image
    }
    final class Coordinator: NSObject, UIScrollViewDelegate {
        let content = UIImageView()
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { content }
        @objc func zoom(_ tap: UITapGestureRecognizer) {
            guard let scroll = tap.view as? UIScrollView else { return }
            if scroll.zoomScale > 1 { scroll.setZoomScale(1, animated: true); return }
            let point = tap.location(in: content)
            let rect = CGRect(x: point.x - scroll.bounds.width / 4, y: point.y - scroll.bounds.height / 4,
                              width: scroll.bounds.width / 2, height: scroll.bounds.height / 2)
            scroll.zoom(to: rect, animated: true)
        }
    }
}
