import Foundation
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers
import Testing
@testable import PrescriptionsCore

@Test func downsizeAndStripPhotoMetadata() async throws {
    let width = 2048
    let context = try #require(CGContext(data: nil, width: width, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(),
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(red: 0.8, green: 0.6, blue: 0.2, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: 1024))
    let original = try #require(context.makeImage())
    let bytes = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil))
    let metadata: [CFString: Any] = [
        kCGImagePropertyOrientation: 6,
        kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 48, kCGImagePropertyGPSLatitudeRef: "N"],
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFArtist: "Demo Capture"]
    ]
    CGImageDestinationAddImage(destination, original, metadata as CFDictionary)
    #expect(CGImageDestinationFinalize(destination))
    let source = try #require(CGImageSourceCreateWithData(bytes, nil))
    let input = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any])
    #expect(input[kCGImagePropertyGPSDictionary as String] != nil)
    let data = try await PackImage.prepare(bytes as Data)
    #expect(data.count < PackPhoto.byteLimit)
    let output = try #require(CGImageSourceCreateWithData(data as CFData, nil))
    #expect(CGImageSourceGetType(output) as String? == UTType.jpeg.identifier)
    let props = try #require(CGImageSourceCopyPropertiesAtIndex(output, 0, nil) as? [String: Any])
    #expect(props[kCGImagePropertyPixelWidth as String] as? Int == 800)
    #expect(props[kCGImagePropertyPixelHeight as String] as? Int == 1600)
    #expect(props[kCGImagePropertyGPSDictionary as String] == nil)
    let tiff = props[kCGImagePropertyTIFFDictionary as String] as? [String: Any]
    #expect(tiff?[kCGImagePropertyTIFFArtist as String] == nil)
    #expect(throws: TrackerError.self) { try PackImage.jpeg(Data([1, 2, 3])) }
}
