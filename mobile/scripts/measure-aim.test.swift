// Checks for the AR tape's fallback maths (MeasureAim.swift). Run on the Mac: mobile/scripts/measure-aim-test.sh
import simd

var failed = 0
func check(_ ok: Bool, _ what: String) {
    print(ok ? "ok   \(what)" : "FAIL \(what)")
    if !ok { failed += 1 }
}
func close(_ a: SIMD3<Float>?, _ b: SIMD3<Float>, _ within: Float = 0.001) -> Bool { a.map { simd_distance($0, b) <= within } ?? false }

let eye = SIMD3<Float>(0, 1.5, 0), ahead = SIMD3<Float>(0, 0, -1)

// LiDAR readings
check(MeasureAim.steadyDepth(Array(repeating: 1.2, count: 25)) == 1.2, "a flat wall gives its distance")
check(MeasureAim.steadyDepth(Array(repeating: 1.2, count: 7)) == nil, "too few sure readings give nothing")
check(MeasureAim.steadyDepth(Array(repeating: 0.6, count: 12) + Array(repeating: 1.4, count: 13)) == nil, "half pipe, half wall gives nothing")
check(MeasureAim.steadyDepth(Array(repeating: 1.2, count: 22) + [0, .nan, 9]) == 1.2, "bad readings are left out")

// Depth is straight ahead of the camera, not along the ray
check(close(MeasureAim.point(origin: eye, direction: ahead, depth: 2, forward: ahead), SIMD3<Float>(0, 1.5, -2)), "straight ahead")
check(close(MeasureAim.point(origin: eye, direction: SIMD3<Float>(1, 0, -2), depth: 2, forward: ahead), SIMD3<Float>(1, 1.5, -2)), "a slanted ray lands on the same wall")
check(MeasureAim.point(origin: eye, direction: -ahead, depth: 2, forward: ahead) == nil, "never behind the camera")
check(MeasureAim.point(origin: eye, direction: .zero, depth: 2, forward: ahead) == nil, "no direction, no point")

// Two ends of a run, measured from two places: the length must come out right
let a = MeasureAim.point(origin: SIMD3<Float>(0, 1.5, 0), direction: ahead, depth: 1, forward: ahead)!
let b = MeasureAim.point(origin: SIMD3<Float>(3, 1.5, 0.5), direction: ahead, depth: 1.5, forward: ahead)!
check(abs(simd_distance(a, b) - 3) < 0.001, "3 m between two points on one wall")

// Tracked details
let wall = (0..<6).map { SIMD3<Float>(Float($0) * 0.01 - 0.025, 1.51, -1.5) }
check(close(MeasureAim.point(origin: eye, direction: ahead, details: wall), SIMD3<Float>(0, 1.5, -1.5)), "bolts on a wall give the wall")
check(MeasureAim.point(origin: eye, direction: ahead, details: Array(wall.prefix(3))) == nil, "three details are not enough")
check(MeasureAim.point(origin: eye, direction: ahead, details: wall.map { $0 + SIMD3<Float>(1, 0, 0) }) == nil, "details off to the side do not count")
let mixed = wall.prefix(4) + wall.prefix(4).map { SIMD3<Float>($0.x, $0.y, -3) }
check(MeasureAim.point(origin: eye, direction: ahead, details: Array(mixed)) == nil, "details at two distances give nothing")

// The rest of a wall
let extent = SIMD3<Float>(0.6, 0, 0.8) // half its diagonal is 0.5
check(MeasureAim.nearPlane(hit: SIMD3<Float>(1.4, 0, 0), centre: .zero, extent: extent), "just past the seen part counts")
check(!MeasureAim.nearPlane(hit: SIMD3<Float>(1.6, 0, 0), centre: .zero, extent: extent), "far past it does not")

// The ring
for direction in [ahead, SIMD3<Float>(0, -1, 0), SIMD3<Float>(0.3, 0.8, -0.5)] {
    let m = MeasureAim.facing(position: eye, direction: direction)
    let y = SIMD3<Float>(m.columns.1.x, m.columns.1.y, m.columns.1.z)
    check(abs(m.determinant - 1) < 0.001 && close(y, -simd_normalize(direction)) && m.columns.3.y == 1.5, "the ring faces the phone, aimed \(direction)")
}

if failed > 0 { fatalError("\(failed) failed") }
print("all passed")
