import Capacitor
import CoreLocation
import Foundation
import UserNotifications

/// FishtapeGeofence: notices arrivals at and departures from job sites, with the app in the
/// background or closed, without draining the battery. Two modes (electrical-app/js/lib/location.js
/// and lib/auto-day-device.js are the JS side; docs/compliance/privacy.md says what is kept):
///
/// Shift mode (everyone who allowed location): only while a shift is open.
///     start({ shiftId, regions: [{ id, lat, lng, radiusM }] }) -> { tracking, authorization }
///     stop() -> {}
///     events() -> { events: [{ at, type: "enter"|"exit"|"significant", siteId?, lat?, lng?, accuracyM? }] }   (drained)
///     status() -> { tracking, shiftId?, authorization, armed, onClock, moving, odoM, employeeId? }
///   - start() refuses without a shift id: the web app calls it only for an open time entry.
///   - stop() is called at clock-out. It clears the regions, stops significant changes and drops
///     any events not yet read.
///   - A shift older than 18 hours stops itself, so a forgotten clock-out can't track overnight.
///
/// Armed mode ("Automatic day", a worker's own opt-in on this phone):
///     arm({ employeeId, home: { lat, lng, radiusM }, days: [0-6], start: "HH:MM", end: "HH:MM", dwellMin, capHours,
///           candidates: [{ id, kind: "job"|"supplier", name, lat, lng, radiusM }], notify }) -> { armed, authorization }
///     disarm() -> {}                       everything below stops; its events are dropped
///     setClock({ onClock, kind })          the worker clocked in or out by hand
///     requestNotifications() -> { granted }
///     events() also returns { at, type: "homeExit"|"homeEnter"|"siteEnter"|"siteExit"|"supplierEnter"|"supplierExit"|"capped",
///                             siteId?, odoM }: never coordinates.
///   - Off the clock it monitors one region, home, and acts on it only on the worker's work days
///     inside their hours: leaving home then puts the phone "on the clock" (paid travel). Nothing
///     else is watched off the clock: no significant changes, no GPS, no other regions. (iOS keeps
///     the home region registered all week; on other days a crossing is dropped unrecorded.)
///   - On the clock it monitors home, the nearest job sites and suppliers (re-picked as the worker
///     moves; iOS allows 20 regions per app) and significant changes. From leaving a place until
///     arriving somewhere (staying `dwellMin`) it runs standard location updates at modest accuracy
///     and adds up the distance: only the running total is kept, never a point of the route.
///   - Arriving home (and staying) is off the clock again. A day still on after `capHours` (18)
///     is closed at the last moment the phone saw anything.
///   - Home and the settings live in UserDefaults on this phone. Home is never put in an event.
///   - A local notification says what changed ("Left home 7:12 · travelling, clocked in"), when the
///     worker allowed notifications.
@objc(FishtapeGeofencePlugin)
public class FishtapeGeofencePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FishtapeGeofencePlugin"
    public let jsName = "FishtapeGeofence"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "events", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "arm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setClock", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestNotifications", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        FishtapeLocationMonitor.shared.onEvent = { [weak self] event in
            self?.notifyListeners("geofence", data: event)
        }
    }

    fileprivate static func number(_ v: Any?) -> Double? {
        if let n = v as? NSNumber { return n.doubleValue }
        if let d = v as? Double { return d }
        if let i = v as? Int { return Double(i) }
        return nil
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let shiftId = call.getString("shiftId"), !shiftId.isEmpty else {
            call.reject("No open shift: location is only watched while you are clocked in.", "no_shift")
            return
        }
        let raw = call.getArray("regions", JSObject.self) ?? []
        let regions: [FishtapeLocationMonitor.Site] = raw.compactMap { r in
            guard let id = r["id"] as? String, let lat = Self.number(r["lat"]), let lng = Self.number(r["lng"]) else { return nil }
            let radius = Self.number(r["radiusM"]) ?? 150
            return FishtapeLocationMonitor.Site(id: id, lat: lat, lng: lng, radiusM: radius)
        }
        DispatchQueue.main.async {
            FishtapeLocationMonitor.shared.start(shiftId: shiftId, sites: regions)
            call.resolve(["tracking": true, "authorization": FishtapeLocationMonitor.shared.authorization])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            FishtapeLocationMonitor.shared.stop()
            call.resolve()
        }
    }

    @objc func events(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let m = FishtapeLocationMonitor.shared
            m.autoTick()
            call.resolve(["events": m.drain() + m.drainAuto()])
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let m = FishtapeLocationMonitor.shared
            m.autoTick()
            var out: [String: Any] = ["tracking": m.shiftId != nil, "authorization": m.authorization]
            if let id = m.shiftId { out["shiftId"] = id }
            for (k, v) in m.autoStatus() { out[k] = v }
            call.resolve(out)
        }
    }

    @objc func arm(_ call: CAPPluginCall) {
        guard let employeeId = call.getString("employeeId"), !employeeId.isEmpty,
              let home = call.getObject("home"), let lat = Self.number(home["lat"]), let lng = Self.number(home["lng"]),
              abs(lat) <= 90, abs(lng) <= 180 else {
            call.reject("Automatic day needs the worker and their home.", "bad_config")
            return
        }
        let minutes: (String?, Int) -> Int = { s, fallback in
            let parts = (s ?? "").split(separator: ":").compactMap { Int($0) }
            guard parts.count == 2, (0...23).contains(parts[0]), (0...59).contains(parts[1]) else { return fallback }
            return parts[0] * 60 + parts[1]
        }
        let rawDays = call.getArray("days") ?? []
        let days = rawDays.compactMap { v -> Int? in Self.number(v).map { Int($0) } }.filter { (0...6).contains($0) }
        let raw = call.getArray("candidates", JSObject.self) ?? []
        let places: [FishtapeLocationMonitor.AutoPlace] = raw.prefix(400).compactMap { r in
            guard let id = r["id"] as? String, !id.isEmpty, let kind = r["kind"] as? String, kind == "job" || kind == "supplier",
                  let lat = Self.number(r["lat"]), let lng = Self.number(r["lng"]) else { return nil }
            let name = String((r["name"] as? String ?? "").prefix(80))
            return FishtapeLocationMonitor.AutoPlace(id: id, kind: kind, name: name, lat: lat, lng: lng, radiusM: Self.number(r["radiusM"]) ?? 150)
        }
        let config = FishtapeLocationMonitor.AutoConfig(
            employeeId: employeeId, homeLat: lat, homeLng: lng, homeRadiusM: min(max(Self.number(home["radiusM"]) ?? 120, 50), 2000),
            days: days.isEmpty ? [1, 2, 3, 4, 5] : days,
            startMin: minutes(call.getString("start"), 5 * 60), endMin: minutes(call.getString("end"), 15 * 60),
            dwellSec: min(max((call.getDouble("dwellMin") ?? 4) * 60, 0), 3600),
            capSec: min(max((call.getDouble("capHours") ?? 18) * 3600, 3600), 24 * 3600),
            notify: call.getBool("notify") ?? true, candidates: places)
        DispatchQueue.main.async {
            let m = FishtapeLocationMonitor.shared
            m.arm(config)
            call.resolve(["armed": true, "authorization": m.authorization])
        }
    }

    @objc func disarm(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            FishtapeLocationMonitor.shared.disarm()
            call.resolve()
        }
    }

    @objc func setClock(_ call: CAPPluginCall) {
        let onClock = call.getBool("onClock") ?? false
        let kind = call.getString("kind")
        DispatchQueue.main.async {
            FishtapeLocationMonitor.shared.setClock(onClock: onClock, kind: kind)
            call.resolve()
        }
    }

    @objc func requestNotifications(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            call.resolve(["granted": granted])
        }
    }
}

/// Owns the CLLocationManager. Created at launch (AppDelegate), because iOS relaunches the app in the
/// background for region and significant-change events before any web view or plugin exists; events
/// are kept in UserDefaults until the web app reads them.
final class FishtapeLocationMonitor: NSObject, CLLocationManagerDelegate {
    struct Site { let id: String; let lat: Double; let lng: Double; let radiusM: Double }

    /// A job site or supplier Automatic day may watch.
    struct AutoPlace: Codable { let id: String; let kind: String; let name: String; let lat: Double; let lng: Double; let radiusM: Double }

    /// The worker's Automatic day settings (this phone only).
    struct AutoConfig: Codable {
        var employeeId: String
        var homeLat: Double
        var homeLng: Double
        var homeRadiusM: Double
        var days: [Int]          // 0 = Sunday
        var startMin: Int        // the window for starting the day, minutes after midnight
        var endMin: Int
        var dwellSec: Double     // staying this long makes an arrival
        var capSec: Double       // a day still on after this long is closed
        var notify: Bool
        var candidates: [AutoPlace]
    }

    /// Where the day stands. No coordinates.
    struct AutoState: Codable {
        var onClock = false
        var shiftStartedAt: Double = 0
        var moving = false
        var odoM: Double = 0
        var lastSeenAt: Double = 0
        var pendingKey: String?       // "home", "job:<id>" or "supplier:<id>": entered, not stayed long enough yet
        var pendingAt: Double = 0
        var currentKey: String?       // the place they arrived at
    }

    static let shared = FishtapeLocationMonitor()
    private let manager = CLLocationManager()
    private let defaults = UserDefaults.standard
    private static let shiftKey = "ft.geofence.shift"
    private static let startedKey = "ft.geofence.startedAt"
    private static let eventsKey = "ft.geofence.events"
    private static let regionPrefix = "ft-site-"
    private static let maxEvents = 500
    private static let maxShiftSeconds: TimeInterval = 18 * 3600
    // Armed mode
    private static let autoConfigKey = "ft.auto.config"
    private static let autoStateKey = "ft.auto.state"
    private static let autoEventsKey = "ft.auto.events"
    private static let homeRegion = "ft-home"
    private static let pauseRegion = "ft-pause"
    private static let jobPrefix = "ft-job-"
    private static let supplierPrefix = "ft-sup-"
    private static let maxAutoPlaces = 16     // + home + pause = 18 of iOS's 20
    private static let alwaysSuppliers = 4    // the nearest suppliers always make the cut
    private static let maxAutoEvents = 1000
    private static let repickMeters: CLLocationDistance = 3000
    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .none
        f.timeStyle = .short
        return f
    }()

    var onEvent: (([String: Any]) -> Void)?

    // In memory only, never written anywhere: the last drive fix (for the km) and where the
    // regions were last picked.
    private var lastLocation: CLLocation?
    private var lastPickLocation: CLLocation?
    private var updating = false

    private override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.pausesLocationUpdatesAutomatically = true
    }

    var shiftId: String? { defaults.string(forKey: Self.shiftKey) }

    var authorization: String {
        switch manager.authorizationStatus {
        case .authorizedAlways: return "always"
        case .authorizedWhenInUse: return "whenInUse"
        case .denied: return "denied"
        case .restricted: return "restricted"
        default: return "notDetermined"
        }
    }

    /// Called from AppDelegate on every launch: stop a shift that is too old, and pick armed mode up
    /// where it was (iOS may have relaunched the app in the background for a region event).
    func resume() {
        resumeShift()
        guard autoConfig != nil else { return }
        autoTick()
        applyAutoRegions()
        if autoState.onClock && autoState.moving { startMoving() }
    }

    private func resumeShift() {
        guard shiftId != nil else { return }
        let started = defaults.double(forKey: Self.startedKey)
        if started > 0, Date().timeIntervalSince1970 - started > Self.maxShiftSeconds { stop() }
    }

    // MARK: - Shift mode

    func start(shiftId: String, sites: [Site]) {
        let isNewShift = self.shiftId != shiftId
        if isNewShift {
            defaults.removeObject(forKey: Self.eventsKey)
            defaults.set(Date().timeIntervalSince1970, forKey: Self.startedKey)
        }
        defaults.set(shiftId, forKey: Self.shiftKey)
        askForAlways()
        for region in manager.monitoredRegions where region.identifier.hasPrefix(Self.regionPrefix) {
            manager.stopMonitoring(for: region)
        }
        if CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) {
            for site in sites.prefix(18) {
                let radius = min(max(site.radiusM, 30), manager.maximumRegionMonitoringDistance)
                let region = CLCircularRegion(center: CLLocationCoordinate2D(latitude: site.lat, longitude: site.lng), radius: radius, identifier: Self.regionPrefix + site.id)
                region.notifyOnEntry = true
                region.notifyOnExit = true
                manager.startMonitoring(for: region)
            }
        }
        updateSignificantChanges()
    }

    func stop() {
        for region in manager.monitoredRegions where region.identifier.hasPrefix(Self.regionPrefix) {
            manager.stopMonitoring(for: region)
        }
        defaults.removeObject(forKey: Self.shiftKey)
        defaults.removeObject(forKey: Self.startedKey)
        defaults.removeObject(forKey: Self.eventsKey)
        updateSignificantChanges()
    }

    func drain() -> [[String: Any]] {
        let list = (defaults.array(forKey: Self.eventsKey) as? [[String: Any]]) ?? []
        defaults.removeObject(forKey: Self.eventsKey)
        return list
    }

    private func record(_ type: String, siteId: String?, location: CLLocation?) {
        guard shiftId != nil else { return } // never off the clock
        resumeShift()
        guard shiftId != nil else { return }
        var event: [String: Any] = ["at": Self.iso.string(from: location?.timestamp ?? Date()), "type": type]
        if let siteId { event["siteId"] = siteId }
        if let loc = location, loc.horizontalAccuracy >= 0 {
            event["lat"] = (loc.coordinate.latitude * 1e6).rounded() / 1e6
            event["lng"] = (loc.coordinate.longitude * 1e6).rounded() / 1e6
            event["accuracyM"] = Int(loc.horizontalAccuracy.rounded())
        }
        var list = (defaults.array(forKey: Self.eventsKey) as? [[String: Any]]) ?? []
        list.append(event)
        if list.count > Self.maxEvents { list.removeFirst(list.count - Self.maxEvents) }
        defaults.set(list, forKey: Self.eventsKey)
        onEvent?(event)
    }

    private func siteId(_ region: CLRegion) -> String? {
        region.identifier.hasPrefix(Self.regionPrefix) ? String(region.identifier.dropFirst(Self.regionPrefix.count)) : nil
    }

    /// Region monitoring needs "Always". iOS asks "While Using" first, then offers the upgrade.
    private func askForAlways() {
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse: manager.requestAlwaysAuthorization()
        default: break
        }
    }

    /// Significant changes run for an open shift (shift mode) or a day on the clock (armed mode), never otherwise.
    private func updateSignificantChanges() {
        guard CLLocationManager.significantLocationChangeMonitoringAvailable() else { return }
        if shiftId != nil || (autoConfig != nil && autoState.onClock) {
            manager.startMonitoringSignificantLocationChanges()
        } else {
            manager.stopMonitoringSignificantLocationChanges()
        }
    }

    // MARK: - Armed mode (Automatic day)

    private var autoConfig: AutoConfig? {
        get { defaults.data(forKey: Self.autoConfigKey).flatMap { try? JSONDecoder().decode(AutoConfig.self, from: $0) } }
        set {
            if let v = newValue, let data = try? JSONEncoder().encode(v) {
                defaults.set(data, forKey: Self.autoConfigKey)
            } else {
                defaults.removeObject(forKey: Self.autoConfigKey)
            }
        }
    }

    private var autoState: AutoState {
        get { defaults.data(forKey: Self.autoStateKey).flatMap { try? JSONDecoder().decode(AutoState.self, from: $0) } ?? AutoState() }
        set { if let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: Self.autoStateKey) } }
    }

    func arm(_ config: AutoConfig) {
        let previous = autoConfig
        if previous?.employeeId != config.employeeId {
            // Someone else on this phone now: nothing of the last person's day carries over.
            defaults.removeObject(forKey: Self.autoStateKey)
            defaults.removeObject(forKey: Self.autoEventsKey)
        }
        if let p = previous, p.homeLat != config.homeLat || p.homeLng != config.homeLng || p.homeRadiusM != config.homeRadiusM {
            manager.monitoredRegions.filter { $0.identifier == Self.homeRegion }.forEach { manager.stopMonitoring(for: $0) }
        }
        autoConfig = config
        askForAlways()
        applyAutoRegions()
        if autoState.onClock && autoState.moving { startMoving() }
    }

    func disarm() {
        for region in manager.monitoredRegions where isAutoRegion(region.identifier) {
            manager.stopMonitoring(for: region)
        }
        stopMoving()
        autoConfig = nil
        defaults.removeObject(forKey: Self.autoStateKey)
        defaults.removeObject(forKey: Self.autoEventsKey)
        updateSignificantChanges()
    }

    /// The worker clocked in or out (or switched) by hand: follow the clock.
    func setClock(onClock: Bool, kind: String?) {
        guard autoConfig != nil else { return }
        var s = autoState
        let now = Date().timeIntervalSince1970
        if onClock && !s.onClock {
            s = AutoState(onClock: true, shiftStartedAt: now, moving: kind == "travel", odoM: 0, lastSeenAt: now)
            autoState = s
            lastLocation = nil
            applyAutoRegions()
            if s.moving { startMoving() }
        } else if !onClock && s.onClock {
            goOff()
        } else if onClock && kind == "travel" && !s.moving {
            s.moving = true
            s.currentKey = nil
            autoState = s
            startMoving()
        } else if onClock && kind == "work" && s.moving {
            s.moving = false
            s.pendingKey = nil
            autoState = s
            stopMoving()
        }
    }

    func drainAuto() -> [[String: Any]] {
        let list = (defaults.array(forKey: Self.autoEventsKey) as? [[String: Any]]) ?? []
        defaults.removeObject(forKey: Self.autoEventsKey)
        return list
    }

    func autoStatus() -> [String: Any] {
        let s = autoState
        var out: [String: Any] = ["armed": autoConfig != nil, "onClock": s.onClock, "moving": s.moving, "odoM": Int(s.odoM.rounded())]
        if let c = autoConfig { out["employeeId"] = c.employeeId }
        return out
    }

    /// Time-based checks: an arrival that has now lasted long enough, and the 18-hour cap.
    func autoTick() {
        guard autoConfig != nil else { return }
        confirmPending(force: false)
        checkCap()
    }

    private func isAutoRegion(_ id: String) -> Bool {
        id == Self.homeRegion || id == Self.pauseRegion || id.hasPrefix(Self.jobPrefix) || id.hasPrefix(Self.supplierPrefix)
    }

    private func placeKey(_ id: String) -> String? {
        if id == Self.homeRegion { return "home" }
        if id.hasPrefix(Self.jobPrefix) { return "job:" + String(id.dropFirst(Self.jobPrefix.count)) }
        if id.hasPrefix(Self.supplierPrefix) { return "supplier:" + String(id.dropFirst(Self.supplierPrefix.count)) }
        return nil
    }

    private func regionId(_ p: AutoPlace) -> String { (p.kind == "supplier" ? Self.supplierPrefix : Self.jobPrefix) + p.id }

    private func place(_ key: String) -> AutoPlace? {
        let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return nil }
        return autoConfig?.candidates.first { $0.kind == parts[0] && $0.id == parts[1] }
    }

    /// Home always; on the clock also the nearest places (and the ones they are at or arriving at).
    private func applyAutoRegions() {
        guard let c = autoConfig, CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) else { return }
        let s = autoState
        let maxR = manager.maximumRegionMonitoringDistance
        var wanted: [String: CLCircularRegion] = [:]
        let home = CLCircularRegion(center: CLLocationCoordinate2D(latitude: c.homeLat, longitude: c.homeLng), radius: min(c.homeRadiusM, maxR), identifier: Self.homeRegion)
        wanted[home.identifier] = home
        if s.onClock {
            let here = lastLocation ?? manager.location
            let keep = Set([s.currentKey, s.pendingKey].compactMap { $0 })
            let dist: (AutoPlace) -> CLLocationDistance = { p in here.map { $0.distance(from: CLLocation(latitude: p.lat, longitude: p.lng)) } ?? 0 }
            let sorted = c.candidates.sorted { a, b in
                let ka = keep.contains("\(a.kind):\(a.id)")
                let kb = keep.contains("\(b.kind):\(b.id)")
                if ka != kb { return ka }
                return dist(a) < dist(b)
            }
            var picked: [AutoPlace] = sorted.filter { keep.contains("\($0.kind):\($0.id)") }
            for p in sorted where p.kind == "supplier" && picked.filter({ $0.kind == "supplier" }).count < Self.alwaysSuppliers && !picked.contains(where: { $0.kind == p.kind && $0.id == p.id }) {
                picked.append(p)
            }
            for p in sorted where picked.count < Self.maxAutoPlaces && !picked.contains(where: { $0.kind == p.kind && $0.id == p.id }) {
                picked.append(p)
            }
            for p in picked {
                let r = CLCircularRegion(center: CLLocationCoordinate2D(latitude: p.lat, longitude: p.lng), radius: min(max(p.radiusM, 50), maxR), identifier: regionId(p))
                wanted[r.identifier] = r
            }
            lastPickLocation = here
        }
        for r in manager.monitoredRegions where isAutoRegion(r.identifier) && r.identifier != Self.pauseRegion && wanted[r.identifier] == nil {
            manager.stopMonitoring(for: r)
        }
        if !s.onClock {
            manager.monitoredRegions.filter { $0.identifier == Self.pauseRegion }.forEach { manager.stopMonitoring(for: $0) }
        }
        let have = Set(manager.monitoredRegions.map { $0.identifier })
        for (id, r) in wanted where !have.contains(id) {
            r.notifyOnEntry = true
            r.notifyOnExit = true
            manager.startMonitoring(for: r)
        }
        updateSignificantChanges()
    }

    /// Is this moment on a work day, inside the window for starting the day (the phone's time zone)?
    private func inWindow(_ date: Date) -> Bool {
        guard let c = autoConfig else { return false }
        let cal = Calendar.current
        let day = cal.component(.weekday, from: date) - 1
        guard c.days.contains(day) else { return false }
        let m = cal.component(.hour, from: date) * 60 + cal.component(.minute, from: date)
        return c.startMin <= c.endMin ? (m >= c.startMin && m < c.endMin) : (m >= c.startMin || m < c.endMin)
    }

    private func recordAuto(_ type: String, key: String?, at: Date) {
        var event: [String: Any] = ["at": Self.iso.string(from: at), "type": type, "odoM": Int(autoState.odoM.rounded())]
        if let key, key != "home", let id = key.split(separator: ":", maxSplits: 1).last { event["siteId"] = String(id) }
        var list = (defaults.array(forKey: Self.autoEventsKey) as? [[String: Any]]) ?? []
        list.append(event)
        if list.count > Self.maxAutoEvents { list.removeFirst(list.count - Self.maxAutoEvents) }
        defaults.set(list, forKey: Self.autoEventsKey)
        onEvent?(event)
    }

    private func handleAuto(enter: Bool, regionId: String) {
        guard autoConfig != nil else { return }
        let now = Date()
        autoTick()
        if regionId == Self.pauseRegion {
            // Moving again after a stop somewhere that is not a watched place.
            guard !enter else { return }
            manager.monitoredRegions.filter { $0.identifier == Self.pauseRegion }.forEach { manager.stopMonitoring(for: $0) }
            if autoState.onClock && autoState.moving { startMoving() }
            return
        }
        guard let key = placeKey(regionId) else { return }
        var s = autoState
        if key == "home" {
            if enter {
                guard s.onClock else { return } // arriving home off the clock means nothing
                recordAuto("homeEnter", key: key, at: now)
                s.pendingKey = "home"
                s.pendingAt = now.timeIntervalSince1970
                s.lastSeenAt = now.timeIntervalSince1970
                autoState = s
                scheduleConfirm()
            } else if !s.onClock {
                // Leaving home: only on a work day, inside the hours, does anything happen.
                guard inWindow(now) else { return }
                autoState = AutoState(onClock: true, shiftStartedAt: now.timeIntervalSince1970, moving: true, odoM: 0, lastSeenAt: now.timeIntervalSince1970)
                lastLocation = nil
                recordAuto("homeExit", key: key, at: now)
                applyAutoRegions()
                startMoving()
                notify("Left home \(Self.clock.string(from: now)) · travelling, clocked in")
            } else {
                recordAuto("homeExit", key: key, at: now)
                if s.pendingKey == "home" { s.pendingKey = nil } // only passing home
                s.moving = true
                s.lastSeenAt = now.timeIntervalSince1970
                autoState = s
                startMoving()
            }
            return
        }
        guard s.onClock else { return } // off the clock only home counts
        let isSupplier = key.hasPrefix("supplier:")
        if enter {
            recordAuto(isSupplier ? "supplierEnter" : "siteEnter", key: key, at: now)
            s.pendingKey = key
            s.pendingAt = now.timeIntervalSince1970
            s.lastSeenAt = now.timeIntervalSince1970
            autoState = s
            scheduleConfirm()
        } else {
            recordAuto(isSupplier ? "supplierExit" : "siteExit", key: key, at: now)
            if s.pendingKey == key { s.pendingKey = nil } // drove past
            if s.currentKey == key {
                s.currentKey = nil
                if let p = place(key) { notify("Left \(p.name) \(Self.clock.string(from: now)) · travelling") }
            }
            s.moving = true
            s.lastSeenAt = now.timeIntervalSince1970
            autoState = s
            startMoving()
        }
    }

    private func scheduleConfirm() {
        guard let c = autoConfig else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + c.dwellSec + 1) { [weak self] in self?.confirmPending(force: false) }
    }

    /// An arrival counts once they stayed `dwellSec` (or the phone stopped moving inside the circle).
    private func confirmPending(force: Bool) {
        guard let c = autoConfig else { return }
        var s = autoState
        guard s.onClock, let key = s.pendingKey else { return }
        let at = Date(timeIntervalSince1970: s.pendingAt)
        guard force || Date().timeIntervalSince1970 - s.pendingAt >= c.dwellSec else { return }
        if key == "home" {
            goOff()
            notify("Home \(Self.clock.string(from: at)) · clocked out")
            return
        }
        s.pendingKey = nil
        s.currentKey = key
        s.moving = false
        autoState = s
        stopMoving()
        if let p = place(key) {
            notify(p.kind == "supplier" ? "At \(p.name) \(Self.clock.string(from: at)) · the time goes to your next job" : "Arrived at \(p.name) \(Self.clock.string(from: at)) · working")
        }
    }

    private func checkCap() {
        guard let c = autoConfig else { return }
        let s = autoState
        guard s.onClock, s.shiftStartedAt > 0, Date().timeIntervalSince1970 - s.shiftStartedAt > c.capSec else { return }
        recordAuto("capped", key: nil, at: Date(timeIntervalSince1970: max(s.lastSeenAt, s.shiftStartedAt)))
        goOff()
        notify("Your day was closed after \(Int(c.capSec / 3600)) hours. Check the end of your day in Fishtape.")
    }

    /// Off the clock: home is the only thing watched again.
    private func goOff() {
        var s = autoState
        s.onClock = false
        s.moving = false
        s.pendingKey = nil
        s.currentKey = nil
        autoState = s
        stopMoving()
        applyAutoRegions()
    }

    private var backgroundLocationAllowed: Bool {
        ((Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]) ?? []).contains("location")
    }

    /// Driving: standard updates at modest accuracy, for the km. Only the total is kept.
    private func startMoving() {
        guard autoConfig != nil, autoState.onClock else { return }
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.distanceFilter = 100
        manager.activityType = .automotiveNavigation
        manager.pausesLocationUpdatesAutomatically = true
        if backgroundLocationAllowed {
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
        }
        manager.monitoredRegions.filter { $0.identifier == Self.pauseRegion }.forEach { manager.stopMonitoring(for: $0) }
        if !updating {
            updating = true
            manager.startUpdatingLocation()
        }
    }

    private func stopMoving() {
        if updating { manager.stopUpdatingLocation() }
        updating = false
        if backgroundLocationAllowed { manager.allowsBackgroundLocationUpdates = false }
        lastLocation = nil
    }

    private func notify(_ text: String) {
        guard autoConfig?.notify == true else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
            let content = UNMutableNotificationContent()
            content.title = "Fishtape"
            content.body = text
            center.add(UNNotificationRequest(identifier: "ft-auto-\(UUID().uuidString)", content: content, trigger: nil))
        }
    }

    // MARK: - CLLocationManagerDelegate

    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        if let id = siteId(region) { record("enter", siteId: id, location: manager.location); return }
        if isAutoRegion(region.identifier) { handleAuto(enter: true, regionId: region.identifier) }
    }

    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        if let id = siteId(region) { record("exit", siteId: id, location: manager.location); return }
        if isAutoRegion(region.identifier) { handleAuto(enter: false, regionId: region.identifier) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        if autoConfig != nil && autoState.onClock {
            var s = autoState
            for loc in locations where loc.horizontalAccuracy >= 0 && loc.horizontalAccuracy <= 165 {
                if s.moving && updating, let prev = lastLocation {
                    let d = loc.distance(from: prev)
                    let dt = loc.timestamp.timeIntervalSince(prev.timestamp)
                    // A jump faster than 250 km/h is a bad fix, not a drive.
                    if dt > 0 && d / dt < 70 { s.odoM += d }
                }
                lastLocation = loc
                s.lastSeenAt = max(s.lastSeenAt, loc.timestamp.timeIntervalSince1970)
            }
            autoState = s
            let farFromPick = lastPickLocation.map { last.distance(from: $0) >= Self.repickMeters } ?? true
            if farFromPick { applyAutoRegions() }
            autoTick()
        }
        // Shift mode keeps its record of significant changes (it has no use for drive updates).
        if shiftId != nil && !updating { record("significant", siteId: nil, location: last) }
    }

    func locationManagerDidPauseLocationUpdates(_ manager: CLLocationManager) {
        guard autoConfig != nil && autoState.onClock else { return }
        if autoState.pendingKey != nil {
            // Stopped inside the circle they just entered: that is the arrival.
            confirmPending(force: true)
            return
        }
        // Stopped somewhere else (traffic, a coffee): drive updates start again when they leave this spot.
        updating = false
        if let here = lastLocation ?? manager.location, CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) {
            let r = CLCircularRegion(center: here.coordinate, radius: 150, identifier: Self.pauseRegion)
            r.notifyOnEntry = false
            r.notifyOnExit = true
            manager.startMonitoring(for: r)
        }
    }

    func locationManagerDidResumeLocationUpdates(_ manager: CLLocationManager) {
        updating = true
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        // "While Using" was just granted for an open shift or Automatic day: ask for the background upgrade once.
        if (shiftId != nil || autoConfig != nil) && manager.authorizationStatus == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}

    func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {}
}
