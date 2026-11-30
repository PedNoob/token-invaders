// PNG frames → a small, smooth GIF, with macOS's own frameworks (no installs).
//   swiftc -O gif.swift -o gif && ./gif <frames-dir> <out.gif> <fps> <width>
// One shared palette built from the frames' own colours, and each frame
// stores only the rectangle of pixels that changed, so a mostly-still game
// screen stays small. Used by make_demo.js.
import CoreGraphics
import Foundation
import ImageIO

let a = CommandLine.arguments
let dir = URL(fileURLWithPath: a[1])
let fps = Double(a[3])!, W = Int(a[4])!
let files = try! FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
  .filter { $0.pathExtension == "png" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
let n = files.count
func image(_ i: Int) -> CGImage {
  CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithURL(files[i] as CFURL, nil)!, 0, nil)!
}
let first = image(0)
let H = Int((Double(first.height) * Double(W) / Double(first.width)).rounded())
let space = CGColorSpace(name: CGColorSpace.sRGB)!

// RGBX pixels of frame i, scaled to W×H.
func frameAt(_ i: Int) -> [UInt8] {
  var buf = [UInt8](repeating: 0, count: W * H * 4)
  buf.withUnsafeMutableBytes { p in
    let ctx = CGContext(data: p.baseAddress, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
                        space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.interpolationQuality = .high
    ctx.draw(image(i), in: CGRect(x: 0, y: 0, width: W, height: H))
  }
  return buf
}
@inline(__always) func bucket(_ r: UInt8, _ g: UInt8, _ b: UInt8) -> Int {
  (Int(r) >> 3) << 10 | (Int(g) >> 3) << 5 | Int(b) >> 3
}

// Palette: colours by how common they are (5 bits per channel, each the
// average of the real colours in it), skipping ones too close to a colour
// already picked, so rare but important ones (magenta text, a red outline)
// get in and dark greys don't use it all up. Index 255 = transparent.
var count = [Int](repeating: 0, count: 32768), sum = [(Int, Int, Int)](repeating: (0, 0, 0), count: 32768)
for f in stride(from: 0, to: n, by: 3) {
  let px = frameAt(f)
  for i in stride(from: 0, to: px.count, by: 4) {
    let k = bucket(px[i], px[i + 1], px[i + 2]); count[k] += 1
    sum[k].0 += Int(px[i]); sum[k].1 += Int(px[i + 1]); sum[k].2 += Int(px[i + 2])
  }
}
let order = (0..<32768).filter { count[$0] > 0 }.sorted { count[$0] > count[$1] }
func avg(_ k: Int) -> (Int, Int, Int) { (sum[k].0 / count[k], sum[k].1 / count[k], sum[k].2 / count[k]) }
var pal: [(Int, Int, Int)] = []
var minD = 40
while pal.count < 255 && minD >= 0 {
  for k in order where pal.count < 255 {
    let c = avg(k)
    if pal.allSatisfy({ max(abs($0.0 - c.0), abs($0.1 - c.1), abs($0.2 - c.2)) > minD }) { pal.append(c) }
  }
  minD = minD / 2 - (minD == 1 ? 1 : 0)
}
var lut = [UInt8](repeating: 0, count: 32768)
for k in 0..<32768 {
  let r = (k >> 10) << 3 | 4, g = ((k >> 5) & 31) << 3 | 4, b = (k & 31) << 3 | 4
  var best = 0, bd = Int.max
  for (j, c) in pal.enumerated() {
    let d = 3 * (c.0 - r) * (c.0 - r) + 4 * (c.1 - g) * (c.1 - g) + 2 * (c.2 - b) * (c.2 - b)
    if d < bd { bd = d; best = j }
  }
  lut[k] = UInt8(best)
}

// ---------- GIF ----------
var out = [UInt8]()
func u16(_ v: Int) { out.append(UInt8(v & 255)); out.append(UInt8(v >> 8)) }
out += Array("GIF89a".utf8); u16(W); u16(H); out += [0xF7, 0, 0]
for j in 0..<256 { let c = j < pal.count ? pal[j] : (0, 0, 0); out += [UInt8(c.0), UInt8(c.1), UInt8(c.2)] }
out += [0x21, 0xFF, 0x0B] + Array("NETSCAPE2.0".utf8) + [3, 1, 0, 0, 0] // loop forever

func lzw(_ idx: [UInt8]) {
  let clear = 256, eoi = 257
  var dict = [Int: Int](); dict.reserveCapacity(8192)
  var next = 258, size = 9, bits = 0, nbits = 0
  var data = [UInt8]()
  func emit(_ code: Int) {
    bits |= code << nbits; nbits += size
    while nbits >= 8 { data.append(UInt8(bits & 255)); bits >>= 8; nbits -= 8 }
  }
  emit(clear)
  var prefix = Int(idx[0])
  for i in 1..<idx.count {
    let c = Int(idx[i]), key = prefix << 8 | c
    if let code = dict[key] { prefix = code; continue }
    emit(prefix)
    if next < 4096 { dict[key] = next; next += 1; if next > (1 << size) && size < 12 { size += 1 } }
    else { emit(clear); dict.removeAll(keepingCapacity: true); next = 258; size = 9 }
    prefix = c
  }
  emit(prefix); emit(eoi)
  if nbits > 0 { data.append(UInt8(bits & 255)) }
  out.append(8)
  var i = 0
  while i < data.count { let m = min(255, data.count - i); out.append(UInt8(m)); out += data[i..<i + m]; i += m }
  out.append(0)
}

var shown = [UInt8](repeating: 0, count: W * H) // palette index on screen
var time = 0.0
for f in 0..<n {
  let px = frameAt(f)
  var idx = [UInt8](repeating: 255, count: W * H)
  var x0 = W, y0 = H, x1 = -1, y1 = -1
  for p in 0..<(W * H) {
    let v = lut[bucket(px[p * 4], px[p * 4 + 1], px[p * 4 + 2])]
    if f > 0 && shown[p] == v { continue }
    idx[p] = v; shown[p] = v
    let x = p % W, y = p / W
    if x < x0 { x0 = x }; if x > x1 { x1 = x }; if y < y0 { y0 = y }; if y > y1 { y1 = y }
  }
  if x1 < 0 { x0 = 0; y0 = 0; x1 = 0; y1 = 0 } // nothing changed: one transparent pixel
  // Delays are in 1/100 s; spread the rounding so the total stays right.
  let delay = Int((Double(f + 1) / fps * 100 - time).rounded()); time += Double(delay)
  out += [0x21, 0xF9, 4, 0b0000_0101]; u16(delay); out += [255, 0] // keep the last frame; 255 = transparent
  let cw = x1 - x0 + 1, ch = y1 - y0 + 1
  var sub = [UInt8](repeating: 255, count: cw * ch)
  for y in 0..<ch { for x in 0..<cw { sub[y * cw + x] = idx[(y + y0) * W + x + x0] } }
  out.append(0x2C); u16(x0); u16(y0); u16(cw); u16(ch); out.append(0)
  lzw(sub)
}
out.append(0x3B)
try! Data(out).write(to: URL(fileURLWithPath: a[2]))
print("\(W)x\(H), \(n) frames, \(pal.count) colours")
