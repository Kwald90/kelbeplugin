import simd

/// Where the centre dot lands when ARKit has no flat surface to offer: dark steel, bare block, a wall
/// with only a few details on it. Plain maths with no ARKit in it, so mobile/scripts/measure-aim-test.sh
/// can check it on the Mac without a phone.
enum MeasureAim {
    /// Metres from the camera a reading is believed.
    static let near: Float = 0.1
    static let far: Float = 5

    private static func median(_ sorted: [Float]) -> Float { sorted[sorted.count / 2] }

    /// One distance from the LiDAR readings around the dot. nil with too few of them, or when they
    /// disagree (half on a pipe and half on the wall behind it): no length is better than a wrong one.
    static func steadyDepth(_ readings: [Float], least: Int = 8) -> Float? {
        let good = readings.filter { $0.isFinite && $0 > near && $0 < far }.sorted()
        guard good.count >= least else { return nil }
        let middle = median(good)
        let spread = good[good.count * 3 / 4] - good[good.count / 4]
        return spread <= max(0.03, middle * 0.1) ? middle : nil
    }

    /// The point `depth` metres in front of the camera along the ray. LiDAR depth is measured straight
    /// ahead of the camera, not along the ray, so a ray off to the side goes further.
    static func point(origin: SIMD3<Float>, direction: SIMD3<Float>, depth: Float, forward: SIMD3<Float>) -> SIMD3<Float>? {
        guard simd_length(direction) > 0, simd_length(forward) > 0 else { return nil }
        let ray = simd_normalize(direction)
        let ahead = simd_dot(ray, simd_normalize(forward))
        guard ahead > 0.5 else { return nil }
        return origin + ray * (depth / ahead)
    }

    /// The point on the ray at the distance of the details ARKit tracks close around it (within about
    /// 3 degrees). Needs a handful that agree.
    static func point(origin: SIMD3<Float>, direction: SIMD3<Float>, details: [SIMD3<Float>]) -> SIMD3<Float>? {
        guard simd_length(direction) > 0 else { return nil }
        let ray = simd_normalize(direction)
        var distances: [Float] = []
        for p in details {
            let v = p - origin
            let along = simd_dot(v, ray)
            guard along > near, along < far, simd_length(v - ray * along) < along * 0.05 else { continue }
            distances.append(along)
        }
        guard distances.count >= 4 else { return nil }
        distances.sort()
        let middle = median(distances)
        let agree = distances.filter { abs($0 - middle) <= max(0.04, middle * 0.06) }
        guard agree.count >= 4, agree.count * 10 >= distances.count * 7 else { return nil }
        return origin + ray * middle
    }

    /// Is a hit on a wall's endless plane close enough to the part ARKit has really seen? Further out
    /// the wall may have ended.
    static func nearPlane(hit: SIMD3<Float>, centre: SIMD3<Float>, extent: SIMD3<Float>, margin: Float = 1) -> Bool {
        let half = simd_length(SIMD2<Float>(extent.x, extent.z)) / 2
        return simd_distance(hit, centre) <= half + margin
    }

    /// A pose at `position` whose Y axis points back along the ray, for the ring when the surface's own
    /// tilt is not known.
    static func facing(position: SIMD3<Float>, direction: SIMD3<Float>) -> simd_float4x4 {
        let y = -simd_normalize(direction)
        let helper: SIMD3<Float> = abs(y.y) < 0.9 ? SIMD3<Float>(0, 1, 0) : SIMD3<Float>(1, 0, 0)
        let x = simd_normalize(simd_cross(helper, y))
        let z = simd_cross(x, y)
        return simd_float4x4(columns: (SIMD4<Float>(x, 0), SIMD4<Float>(y, 0), SIMD4<Float>(z, 0), SIMD4<Float>(position, 1)))
    }
}
