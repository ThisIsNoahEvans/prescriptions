import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

enum PackImage {
    /// Decode directly to a bounded raster rather than expanding the full
    /// photograph. Apply orientation and encode a fresh JPEG with no source
    /// properties, location, capture time or embedded thumbnail.
    static func jpeg(_ data: Data) throws -> Data {
        let readOptions = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, readOptions),
              CGImageSourceGetCount(source) > 0 else {
            throw TrackerError("This photo couldn’t be opened. Choose another image.")
        }
        for maximum in [1600, 1200, 900] {
            let options: [CFString: Any] = [
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maximum
            ]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { break }
            let output = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
            else { break }
            let properties = [kCGImageDestinationLossyCompressionQuality: 0.84] as CFDictionary
            CGImageDestinationAddImage(destination, image, properties)
            if CGImageDestinationFinalize(destination), output.length > 0, output.length < PackPhoto.byteLimit {
                return output as Data
            }
        }
        throw TrackerError("Couldn’t prepare this photo. Choose a different image under 5 MB.")
    }

    static func prepare(_ data: Data) async throws -> Data {
        try await Task.detached(priority: .userInitiated) { try jpeg(data) }.value
    }
}
