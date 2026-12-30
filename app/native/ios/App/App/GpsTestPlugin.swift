import Capacitor
import CoreLocation
import UIKit

/// Step 3 of ADR-088 (ADR-106): does the GPS go on with the screen locked, and is the page awake to hear of it?
/// Every position is written to a file here and also sent to the page, which answers; the answers go in the same file.
/// One JSON object a line, times in ms UTC. A test, not the app's recorder.
@objc(GpsTestPlugin)
class GpsTestPlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    let identifier = "GpsTestPlugin"
    let jsName = "GpsTest"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "heard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]

    private var manager: CLLocationManager! // made and used on the main thread
    private var file: FileHandle?
    private var running = false
    private var batteryAt = Date.distantPast
    private let path = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("gps-test.jsonl")

    override func load() {
        DispatchQueue.main.async { [self] in
            UIDevice.current.isBatteryMonitoringEnabled = true
            manager = CLLocationManager()
            manager.delegate = self
            manager.desiredAccuracy = kCLLocationAccuracyBest
            manager.distanceFilter = kCLDistanceFilterNone
            manager.activityType = .otherNavigation
            manager.pausesLocationUpdatesAutomatically = false
            let center = NotificationCenter.default
            for (name, text) in [
                (UIApplication.didEnterBackgroundNotification, "background"),
                (UIApplication.willEnterForegroundNotification, "foreground"),
                (UIApplication.protectedDataWillBecomeUnavailableNotification, "locked"),
                (UIApplication.protectedDataDidBecomeAvailableNotification, "unlocked"),
                (UIApplication.didReceiveMemoryWarningNotification, "memory warning"),
                (UIApplication.willTerminateNotification, "terminated")
            ] {
                center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.event(text) }
            }
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            guard !running else { return call.resolve() }
            do {
                // Writable while the phone is locked.
                try Data().write(to: path, options: .completeFileProtectionUntilFirstUserAuthentication)
                file = try FileHandle(forWritingTo: path)
            } catch {
                return call.reject("Can't write the log: \(error.localizedDescription)")
            }
            running = true
            batteryAt = .distantPast
            event("start")
            if manager.authorizationStatus == .notDetermined {
                manager.requestWhenInUseAuthorization() // goes on in locationManagerDidChangeAuthorization
            } else {
                follow()
            }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            finish("stop")
            call.resolve()
        }
    }

    /// The page got a position: `t`, the position's time, and `js`, the page's clock.
    @objc func heard(_ call: CAPPluginCall) {
        let t = call.getDouble("t") ?? 0
        let js = call.getDouble("js") ?? 0
        DispatchQueue.main.async { [self] in
            write(["k": "js", "t": t, "js": js, "at": ms(Date())])
            call.resolve()
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            call.resolve(["running": running, "log": (try? String(contentsOf: path, encoding: .utf8)) ?? ""])
        }
    }

    private func follow() {
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            // "While using the app" is enough if it starts with the app in front.
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
            manager.startUpdatingLocation()
            event(manager.accuracyAuthorization == .fullAccuracy ? "following" : "following, precise location is off")
        case .notDetermined:
            break
        default:
            finish("location not allowed")
        }
    }

    private func finish(_ why: String) {
        guard running else { return }
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        event(why)
        running = false
        try? file?.close()
        file = nil
        notifyListeners("ended", data: ["why": why])
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if running { follow() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard running else { return }
        if Date().timeIntervalSince(batteryAt) > 300 {
            batteryAt = Date()
            event("battery")
        }
        let app = UIApplication.shared
        for l in locations {
            let fix: [String: Any] = [
                "k": "fix", "t": ms(l.timestamp), "at": ms(Date()),
                "lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "accuracy": l.horizontalAccuracy,
                "speed": l.speed, "course": l.course, // -1: unknown
                "front": app.applicationState == .active, "locked": !app.isProtectedDataAvailable
            ]
            write(fix)
            notifyListeners("fix", data: fix)
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        event("error: \(error.localizedDescription)")
    }

    private func ms(_ d: Date) -> Double { (d.timeIntervalSince1970 * 1000).rounded() }

    private func event(_ name: String) {
        write(["k": "event", "at": ms(Date()), "name": name, "battery": Double(UIDevice.current.batteryLevel)])
    }

    private func write(_ line: [String: Any]) {
        guard let file, var data = try? JSONSerialization.data(withJSONObject: line, options: .sortedKeys) else { return }
        data.append(0x0A)
        do {
            try file.write(contentsOf: data)
        } catch {
            CAPLog.print("GpsTest: can't write", error)
        }
    }
}

class ShellViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(GpsTestPlugin())
    }
}
