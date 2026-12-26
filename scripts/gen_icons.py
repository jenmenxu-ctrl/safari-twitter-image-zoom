#!/usr/bin/env python3
import os
import subprocess
import sys

BASE = "/Users/ovo/Desktop/ANT/safari-twitter-image-zoom"
EXT_ICONS = os.path.join(BASE, "extension", "icons")
APP_ICON_DIR = os.path.join(BASE, "assets")
os.makedirs(EXT_ICONS, exist_ok=True)
os.makedirs(APP_ICON_DIR, exist_ok=True)

SWIFT_RENDERER = r'''
import AppKit
import CoreGraphics
import Foundation

func renderIcon(size: Int, outPath: String, withSquirclePadding: Bool) {
    let s = CGFloat(size)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        fatalError("Failed to create CGContext")
    }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    let inset: CGFloat = withSquirclePadding ? s * 0.095 : 0.0
    let box = CGRect(x: inset, y: inset, width: s - inset * 2.0, height: s - inset * 2.0)
    let corner = box.width * 0.225

    // Outer subtle drop shadow for macOS icon feel
    if withSquirclePadding {
        ctx.saveGState()
        let shadowPath = CGPath(roundedRect: box, cornerWidth: corner, cornerHeight: corner, transform: nil)
        ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.018), blur: s * 0.04, color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.42))
        ctx.setFillColor(CGColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 1.0))
        ctx.addPath(shadowPath)
        ctx.fillPath()
        ctx.restoreGState()
    }

    // Clip to rounded squircle
    let squircle = CGPath(roundedRect: box, cornerWidth: corner, cornerHeight: corner, transform: nil)
    ctx.saveGState()
    ctx.addPath(squircle)
    ctx.clip()

    // Obsidian matte vertical gradient (#1E2128 -> #111317)
    let gradColors = [
        CGColor(red: 0.135, green: 0.145, blue: 0.175, alpha: 1.0),
        CGColor(red: 0.068, green: 0.072, blue: 0.088, alpha: 1.0)
    ] as CFArray
    if let grad = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: box.midX, y: box.maxY),
            end: CGPoint(x: box.midX, y: box.minY),
            options: []
        )
    }

    // Subtle top specular sheen
    let sheenColors = [
        CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.09),
        CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.0)
    ] as CFArray
    if let sheen = CGGradient(colorsSpace: colorSpace, colors: sheenColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            sheen,
            start: CGPoint(x: box.midX, y: box.maxY),
            end: CGPoint(x: box.midX, y: box.midY),
            options: []
        )
    }

    // Subtle crisp inner border
    ctx.setStrokeColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.12))
    ctx.setLineWidth(max(1.0, box.width * 0.014))
    ctx.addPath(squircle)
    ctx.strokePath()

    // Optical framing brackets (subtle photographic corners inside squircle)
    let pad = box.width * 0.19
    let bracketLen = box.width * 0.11
    let bx0 = box.minX + pad
    let bx1 = box.maxX - pad
    let by0 = box.minY + pad
    let by1 = box.maxY - pad
    ctx.setStrokeColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.22))
    ctx.setLineWidth(max(1.2, box.width * 0.024))
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    let brackets: [(CGPoint, CGPoint, CGPoint)] = [
        (CGPoint(x: bx0, y: by1 - bracketLen), CGPoint(x: bx0, y: by1), CGPoint(x: bx0 + bracketLen, y: by1)),
        (CGPoint(x: bx1 - bracketLen, y: by1), CGPoint(x: bx1, y: by1), CGPoint(x: bx1, y: by1 - bracketLen)),
        (CGPoint(x: bx0, y: by0 + bracketLen), CGPoint(x: bx0, y: by0), CGPoint(x: bx0 + bracketLen, y: by0)),
        (CGPoint(x: bx1 - bracketLen, y: by0), CGPoint(x: bx1, y: by0), CGPoint(x: bx1, y: by0 + bracketLen))
    ]
    for (p1, p2, p3) in brackets {
        ctx.move(to: p1)
        ctx.addLine(to: p2)
        ctx.addLine(to: p3)
    }
    ctx.strokePath()

    // Magnifying lens centered slightly upper-left
    let center = CGPoint(x: box.midX - box.width * 0.045, y: box.midY + box.height * 0.045)
    let radius = box.width * 0.235
    let ringWidth = max(1.6, box.width * 0.068)

    // Subtle glass fill inside lens
    let lensColors = [
        CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.15),
        CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.03)
    ] as CFArray
    ctx.saveGState()
    ctx.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    ctx.clip()
    if let lg = CGGradient(colorsSpace: colorSpace, colors: lensColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            lg,
            start: CGPoint(x: center.x - radius, y: center.y + radius),
            end: CGPoint(x: center.x + radius, y: center.y - radius),
            options: []
        )
    }
    ctx.restoreGState()

    // Handle of magnifying lens (bottom-right 45 deg)
    let angle = -CGFloat.pi / 4.0
    let handleStart = CGPoint(
        x: center.x + cos(angle) * (radius + ringWidth * 0.32),
        y: center.y + sin(angle) * (radius + ringWidth * 0.32)
    )
    let handleEnd = CGPoint(
        x: center.x + cos(angle) * (radius + box.width * 0.215),
        y: center.y + sin(angle) * (radius + box.width * 0.215)
    )
    ctx.setStrokeColor(CGColor(red: 0.94, green: 0.95, blue: 0.97, alpha: 0.95))
    ctx.setLineWidth(max(2.0, box.width * 0.082))
    ctx.setLineCap(.round)
    ctx.move(to: handleStart)
    ctx.addLine(to: handleEnd)
    ctx.strokePath()

    // Crisp off-white lens ring
    ctx.setStrokeColor(CGColor(red: 0.97, green: 0.98, blue: 0.99, alpha: 1.0))
    ctx.setLineWidth(ringWidth)
    ctx.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    ctx.strokePath()

    // Minimalist '+' zoom reticle inside lens
    let crossArm = radius * 0.44
    ctx.setStrokeColor(CGColor(red: 0.97, green: 0.98, blue: 0.99, alpha: 0.95))
    ctx.setLineWidth(max(1.4, box.width * 0.044))
    ctx.setLineCap(.round)
    ctx.move(to: CGPoint(x: center.x - crossArm, y: center.y))
    ctx.addLine(to: CGPoint(x: center.x + crossArm, y: center.y))
    ctx.move(to: CGPoint(x: center.x, y: center.y - crossArm))
    ctx.addLine(to: CGPoint(x: center.x, y: center.y + crossArm))
    ctx.strokePath()

    ctx.restoreGState()

    guard let cgImg = ctx.makeImage() else {
        fatalError("Failed to make CGImage")
    }
    let rep = NSBitmapImageRep(cgImage: cgImg)
    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        fatalError("Failed to encode PNG")
    }
    try! pngData.write(to: URL(fileURLWithPath: outPath))
}

let args = CommandLine.arguments
if args.count < 4 {
    fatalError("Usage: gen <size> <outPath> <pad:0|1>")
}
let sz = Int(args[1])!
let out = args[2]
let pad = args[3] == "1"
renderIcon(size: sz, outPath: out, withSquirclePadding: pad)
'''

swift_path = os.path.join(BASE, "scripts", "_render_icon.swift")
with open(swift_path, "w", encoding="utf-8") as f:
    f.write(SWIFT_RENDERER)

bin_path = os.path.join(BASE, "scripts", "_render_icon")
subprocess.run(["swiftc", "-O", swift_path, "-o", bin_path], check=True)

# Browser extension icons (no extra macOS drop-shadow padding)
for sz in [16, 32, 48, 96, 128, 256, 512]:
    out = os.path.join(EXT_ICONS, f"icon-{sz}.png")
    subprocess.run([bin_path, str(sz), out, "0"], check=True)

# macOS AppIcon iconset (with macOS squircle padding)
iconset_dir = os.path.join(APP_ICON_DIR, "AppIcon.iconset")
os.makedirs(iconset_dir, exist_ok=True)
mac_sizes = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]
for fname, sz in mac_sizes:
    out = os.path.join(iconset_dir, fname)
    subprocess.run([bin_path, str(sz), out, "1"], check=True)

icns_path = os.path.join(APP_ICON_DIR, "AppIcon.icns")
subprocess.run(["iconutil", "-c", "icns", iconset_dir, "-o", icns_path], check=True)
print("Generated all icons and AppIcon.icns successfully.")
