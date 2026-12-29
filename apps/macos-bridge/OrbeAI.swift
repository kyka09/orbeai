import Cocoa
import WebKit
import Security

private let ORBE_START_URL = URL(string: "https://orbeai-pro.vercel.app/")!
private let ORBE_ALLOWED_HOSTS: Set<String> = ["orbeai-pro.vercel.app", "orbe-gateway.vercel.app"]

// Embedded root session helper launched ONLY when the user explicitly activates Admin Mode
// via macOS's native administrator authentication prompt.
// - Never writes passwords to disk or modifies /etc/sudoers
// - Reads a random 256-bit per-session token from a 0600 file and unlinks it immediately
// - Listens on a 0600 Unix domain socket owned by the launching user
// - Automatically terminates and removes its socket when the parent Orbe AI process exits or Mac shuts down
private let ADMIN_HELPER_PY = #"""
import hmac, json, os, shutil, signal, socket, struct, subprocess, sys, threading, time

sock_path = sys.argv[1]
key_path = sys.argv[2]
parent_pid = int(sys.argv[3])
owner_uid = int(sys.argv[4])
owner_gid = int(sys.argv[5])
script_path = os.path.abspath(__file__)
sock_dir = os.path.dirname(sock_path)

with open(key_path, "r", encoding="utf-8") as f:
    secret = f.read().strip()

for p in (key_path, script_path):
    try:
        os.unlink(p)
    except OSError:
        pass

running = True

def cleanup_and_exit(_signum=None, _frame=None):
    global running
    running = False
    try:
        os.unlink(sock_path)
    except OSError:
        pass
    try:
        shutil.rmtree(sock_dir, ignore_errors=True)
    except OSError:
        pass
    os._exit(0)

signal.signal(signal.SIGTERM, cleanup_and_exit)
signal.signal(signal.SIGINT, cleanup_and_exit)
signal.signal(signal.SIGHUP, cleanup_and_exit)

def watchdog():
    while running:
        time.sleep(1.0)
        try:
            os.kill(parent_pid, 0)
        except OSError:
            cleanup_and_exit()

threading.Thread(target=watchdog, daemon=True).start()

if os.path.exists(sock_path):
    try:
        os.unlink(sock_path)
    except OSError:
        pass

srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(sock_path)
os.chown(sock_path, owner_uid, owner_gid)
os.chmod(sock_path, 0o600)
srv.listen(8)

def recv_exact(conn, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)

def send_msg(conn, obj):
    raw = json.dumps(obj).encode("utf-8")
    conn.sendall(struct.pack("!I", len(raw)) + raw)

def handle_client(conn):
    try:
        conn.settimeout(130.0)
        hdr = recv_exact(conn, 4)
        if not hdr:
            return
        length = struct.unpack("!I", hdr)[0]
        if length > 4 * 1024 * 1024:
            send_msg(conn, {"ok": False, "error": "Payload trop grand"})
            return
        payload = recv_exact(conn, length)
        if not payload:
            return
        req = json.loads(payload.decode("utf-8"))
        tok = str(req.get("token", ""))
        if not hmac.compare_digest(tok, secret):
            send_msg(conn, {"ok": False, "error": "Jeton de session invalide"})
            return

        action = req.get("action", "")
        if action == "ping":
            send_msg(conn, {"ok": True, "uid": os.geteuid(), "pid": os.getpid()})
            return
        if action == "shutdown":
            send_msg(conn, {"ok": True})
            conn.close()
            cleanup_and_exit()
            return
        if action == "write_file":
            path = os.path.expanduser(str(req.get("path", "")))
            content = str(req.get("content", ""))
            parent = os.path.dirname(path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(path, "w", encoding="utf-8") as wf:
                wf.write(content)
            send_msg(conn, {"ok": True, "path": path, "bytes": len(content.encode("utf-8"))})
            return
        if action == "exec":
            cmd = str(req.get("cmd", ""))
            if not cmd.strip():
                send_msg(conn, {"ok": False, "error": "Commande vide"})
                return
            try:
                p = subprocess.run(
                    ["/bin/zsh", "-c", cmd],
                    capture_output=True,
                    text=True,
                    timeout=120,
                )
                send_msg(conn, {
                    "ok": p.returncode == 0,
                    "exitCode": p.returncode,
                    "stdout": (p.stdout or "")[:24000],
                    "stderr": (p.stderr or "")[:8000],
                })
            except subprocess.TimeoutExpired:
                send_msg(conn, {"ok": False, "error": "Délai d'exécution dépassé (120s)"})
            return

        send_msg(conn, {"ok": False, "error": f"Action inconnue : {action}"})
    except Exception as exc:
        try:
            send_msg(conn, {"ok": False, "error": str(exc)})
        except Exception:
            pass
    finally:
        try:
            conn.close()
        except Exception:
            pass

while running:
    try:
        c, _ = srv.accept()
        threading.Thread(target=handle_client, args=(c,), daemon=True).start()
    except OSError:
        break
"""#

final class OrbeBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    private let workQueue = DispatchQueue(label: "com.orbeai.mac.bridge", qos: .userInitiated)
    private let sessionLock = NSLock()
    private var adminSocketPath: String?
    private var adminSessionToken: String?
    private var adminTempDir: String?

    static let injectionScript: String = """
    (() => {
      if (!['orbeai-pro.vercel.app', 'orbe-gateway.vercel.app'].includes(location.hostname)) return;
      const pending = new Map();
      let seq = 1;
      window.__orbeMacResolve = (id, payload) => {
        const cb = pending.get(id);
        if (!cb) return;
        pending.delete(id);
        cb(payload);
      };
      window.orbeMac = {
        isMacApp: true,
        call(action, params = {}) {
          return new Promise((resolve) => {
            const id = String(seq++);
            pending.set(id, resolve);
            window.webkit.messageHandlers.orbeMac.postMessage({ id, action, params });
          });
        }
      };
    })();
    """

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let id = body["id"] as? String,
              let action = body["action"] as? String else { return }
        let params = (body["params"] as? [String: Any]) ?? [:]
        workQueue.async { [weak self] in
            guard let self else { return }
            let result = self.handleAction(action, params: params)
            self.resolveJS(id: id, payload: result)
        }
    }

    private func resolveJS(id: String, payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let escapedId = id.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        let js = "window.__orbeMacResolve && window.__orbeMacResolve('\(escapedId)', \(json));"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func hasFullDiskAccess() -> Bool {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let probePaths = [
            "\(home)/Library/Application Support/com.apple.TCC/TCC.db",
            "\(home)/Library/Safari/Bookmarks.plist",
            "\(home)/Library/Mail"
        ]
        for p in probePaths {
            if FileManager.default.isReadableFile(atPath: p) { return true }
        }
        return (try? FileManager.default.contentsOfDirectory(atPath: "\(home)/Desktop")) != nil
    }

    private func expandPath(_ raw: String) -> String {
        return (raw as NSString).expandingTildeInPath
    }

    private func randomHexToken(bytes count: Int = 32) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private func sendToAdminHelper(_ payload: [String: Any]) -> [String: Any]? {
        sessionLock.lock()
        let sockPath = adminSocketPath
        let token = adminSessionToken
        sessionLock.unlock()

        guard let sockPath, let token else { return nil }
        var req = payload
        req["token"] = token
        guard let body = try? JSONSerialization.data(withJSONObject: req) else { return nil }

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }

        var tv = timeval(tv_sec: 125, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(sockPath.utf8CString)
        guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
            for (i, b) in pathBytes.enumerated() {
                rawBuf[i] = UInt8(bitPattern: b)
            }
        }

        let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
        let connRes = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                connect(fd, sockPtr, addrLen)
            }
        }
        guard connRes == 0 else { return nil }

        var lenBE = UInt32(body.count).bigEndian
        let hdrWritten = withUnsafeBytes(of: &lenBE) { ptr in
            send(fd, ptr.baseAddress, 4, 0)
        }
        guard hdrWritten == 4 else { return nil }

        let sentAll: Bool = body.withUnsafeBytes { ptr in
            guard let base = ptr.baseAddress else { return false }
            var off = 0
            while off < body.count {
                let n = send(fd, base.advanced(by: off), body.count - off, 0)
                if n <= 0 { return false }
                off += n
            }
            return true
        }
        guard sentAll else { return nil }

        func readExact(_ n: Int) -> Data? {
            var out = Data(count: n)
            var off = 0
            while off < n {
                let r = out.withUnsafeMutableBytes { ptr in
                    recv(fd, ptr.baseAddress!.advanced(by: off), n - off, 0)
                }
                if r <= 0 { return nil }
                off += r
            }
            return out
        }

        guard let respHdr = readExact(4) else { return nil }
        let respLen = respHdr.withUnsafeBytes { $0.load(as: UInt32.self).bigEndian }
        guard respLen > 0, respLen < 8 * 1024 * 1024,
              let respData = readExact(Int(respLen)),
              let parsed = try? JSONSerialization.jsonObject(with: respData) as? [String: Any] else {
            return nil
        }
        return parsed
    }

    private func isAdminSessionAlive() -> Bool {
        guard let resp = sendToAdminHelper(["action": "ping"]),
              (resp["ok"] as? Bool) == true else {
            sessionLock.lock()
            adminSocketPath = nil
            adminSessionToken = nil
            sessionLock.unlock()
            return false
        }
        return true
    }

    private func enableAdminSession() -> [String: Any] {
        if isAdminSessionAlive() {
            return ["ok": true, "data": ["adminSessionActive": true, "uid": 0]]
        }

        let token = randomHexToken(bytes: 32)
        let pid = getpid()
        let uid = getuid()
        let gid = getgid()
        let dir = "/tmp/orbe-admin-\(pid)-\(randomHexToken(bytes: 6))"
        let sockPath = "\(dir)/s.sock"
        let keyPath = "\(dir)/k.key"
        let scriptPath = "\(dir)/h.py"

        do {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try token.write(toFile: keyPath, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: keyPath)
            try ADMIN_HELPER_PY.write(toFile: scriptPath, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: scriptPath)
        } catch {
            try? FileManager.default.removeItem(atPath: dir)
            return ["ok": false, "error": "Impossible de préparer la session admin : \(error.localizedDescription)"]
        }

        let launchShell = "/usr/bin/python3 '\(scriptPath)' '\(sockPath)' '\(keyPath)' \(pid) \(uid) \(gid) >/dev/null 2>&1 &"
        let escapedShell = launchShell.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let appleScript = "do shell script \"\(escapedShell)\" with administrator privileges with prompt \"Orbe AI demande votre mot de passe administrateur une seule fois pour activer le Mode Admin jusqu'à la fermeture de l'application.\""

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", appleScript]
        let errPipe = Pipe()
        proc.standardError = errPipe
        proc.standardOutput = Pipe()

        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            try? FileManager.default.removeItem(atPath: dir)
            return ["ok": false, "error": error.localizedDescription]
        }

        if proc.terminationStatus != 0 {
            let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Authentification annulée"
            try? FileManager.default.removeItem(atPath: dir)
            return ["ok": false, "error": errText]
        }

        sessionLock.lock()
        adminSocketPath = sockPath
        adminSessionToken = token
        adminTempDir = dir
        sessionLock.unlock()

        for _ in 0..<40 {
            if isAdminSessionAlive() {
                return ["ok": true, "data": ["adminSessionActive": true, "uid": 0]]
            }
            Thread.sleep(forTimeInterval: 0.12)
        }

        disableAdminSessionSync()
        return ["ok": false, "error": "Le service admin de session n'a pas démarré à temps."]
    }

    func disableAdminSessionSync() {
        _ = sendToAdminHelper(["action": "shutdown"])
        sessionLock.lock()
        let dir = adminTempDir
        adminSocketPath = nil
        adminSessionToken = nil
        adminTempDir = nil
        sessionLock.unlock()
        if let dir {
            try? FileManager.default.removeItem(atPath: dir)
        }
    }

    private func runOneShotAdmin(cmd: String) -> [String: Any] {
        let escaped = cmd.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let script = "do shell script \"\(escaped)\" with administrator privileges"
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", script]
        let outPipe = Pipe(), errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe
        do {
            try proc.run()
            proc.waitUntilExit()
            let stdout = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            let stderr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            if proc.terminationStatus == 0 {
                return ["ok": true, "data": ["exitCode": 0, "stdout": String(stdout.prefix(24000)), "stderr": String(stderr.prefix(8000))]]
            }
            return ["ok": false, "error": stderr.isEmpty ? "Commande admin annulée (code \(proc.terminationStatus))" : stderr]
        } catch {
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    private func runZsh(cmd: String) -> [String: Any] {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
        proc.arguments = ["-c", cmd]
        let outPipe = Pipe(), errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe
        do {
            try proc.run()
            proc.waitUntilExit()
            let stdout = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            let stderr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            return [
                "ok": proc.terminationStatus == 0,
                "data": [
                    "exitCode": Int(proc.terminationStatus),
                    "stdout": String(stdout.prefix(24000)),
                    "stderr": String(stderr.prefix(8000))
                ]
            ]
        } catch {
            return ["ok": false, "error": error.localizedDescription]
        }
    }

    private func handleAction(_ action: String, params: [String: Any]) -> [String: Any] {
        switch action {
        case "ping":
            return [
                "ok": true,
                "data": [
                    "host": Host.current().localizedName ?? ProcessInfo.processInfo.hostName,
                    "user": NSUserName(),
                    "home": FileManager.default.homeDirectoryForCurrentUser.path,
                    "fullDiskAccess": hasFullDiskAccess(),
                    "adminSessionActive": isAdminSessionAlive(),
                    "version": "2.6.0"
                ]
            ]

        case "admin_status":
            return ["ok": true, "data": ["adminSessionActive": isAdminSessionAlive()]]

        case "enable_admin_session":
            return enableAdminSession()

        case "disable_admin_session":
            disableAdminSessionSync()
            return ["ok": true, "data": ["adminSessionActive": false]]

        case "open_fda_settings":
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") {
                DispatchQueue.main.async { NSWorkspace.shared.open(url) }
            }
            return ["ok": true, "data": ["opened": true]]

        case "list_dir":
            let path = expandPath((params["path"] as? String) ?? "~")
            do {
                let items = try FileManager.default.contentsOfDirectory(atPath: path).sorted().prefix(200)
                let entries: [[String: Any]] = items.map { name in
                    let full = (path as NSString).appendingPathComponent(name)
                    var isDir: ObjCBool = false
                    FileManager.default.fileExists(atPath: full, isDirectory: &isDir)
                    let attrs = try? FileManager.default.attributesOfItem(atPath: full)
                    let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
                    return ["name": name, "isDir": isDir.boolValue, "size": size]
                }
                return ["ok": true, "data": ["path": path, "entries": entries]]
            } catch {
                return ["ok": false, "error": error.localizedDescription]
            }

        case "read_file":
            let path = expandPath((params["path"] as? String) ?? "")
            guard !path.isEmpty else { return ["ok": false, "error": "Chemin requis"] }
            do {
                let data = try Data(contentsOf: URL(fileURLWithPath: path))
                let slice = data.prefix(200_000)
                let text = String(data: slice, encoding: .utf8) ?? String(decoding: slice, as: UTF8.self)
                return ["ok": true, "data": ["path": path, "size": data.count, "content": text]]
            } catch {
                return ["ok": false, "error": error.localizedDescription]
            }

        case "search_files":
            let root = expandPath((params["root"] as? String) ?? "~")
            let query = ((params["query"] as? String) ?? "").lowercased()
            guard !query.isEmpty else { return ["ok": false, "error": "Mot-clé requis"] }
            var matches: [String] = []
            if let enumerator = FileManager.default.enumerator(atPath: root) {
                var scanned = 0
                while let rel = enumerator.nextObject() as? String {
                    scanned += 1
                    if scanned > 25_000 { break }
                    if rel.hasPrefix("Library/Caches") || rel.contains("/.git/") || rel.contains("/node_modules/") {
                        enumerator.skipDescendants()
                        continue
                    }
                    if (rel as NSString).lastPathComponent.lowercased().contains(query) {
                        matches.append((root as NSString).appendingPathComponent(rel))
                        if matches.count >= 60 { break }
                    }
                }
            }
            return ["ok": true, "data": ["root": root, "query": query, "matches": matches]]

        case "write_file":
            let path = expandPath((params["path"] as? String) ?? "")
            let content = (params["content"] as? String) ?? ""
            guard !path.isEmpty else { return ["ok": false, "error": "Chemin requis"] }
            do {
                let parent = (path as NSString).deletingLastPathComponent
                if !parent.isEmpty {
                    try FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)
                }
                try content.write(toFile: path, atomically: true, encoding: .utf8)
                return ["ok": true, "data": ["path": path, "bytes": content.utf8.count]]
            } catch {
                if let elevated = sendToAdminHelper(["action": "write_file", "path": path, "content": content]),
                   (elevated["ok"] as? Bool) == true {
                    return ["ok": true, "data": ["path": path, "bytes": content.utf8.count, "elevated": true]]
                }
                return ["ok": false, "error": error.localizedDescription]
            }

        case "run_shell":
            let cmd = (params["cmd"] as? String) ?? ""
            guard !cmd.isEmpty else { return ["ok": false, "error": "Commande vide"] }
            let asAdmin = (params["asAdmin"] as? Bool) ?? false
            if asAdmin, let elevated = sendToAdminHelper(["action": "exec", "cmd": cmd]) {
                let ok = (elevated["ok"] as? Bool) ?? false
                return [
                    "ok": ok,
                    "data": [
                        "elevated": true,
                        "exitCode": elevated["exitCode"] ?? (ok ? 0 : 1),
                        "stdout": elevated["stdout"] ?? "",
                        "stderr": elevated["stderr"] ?? (elevated["error"] ?? "")
                    ]
                ]
            }
            return runZsh(cmd: cmd)

        case "run_admin":
            let cmd = (params["cmd"] as? String) ?? ""
            guard !cmd.isEmpty else { return ["ok": false, "error": "Commande admin vide"] }
            if let elevated = sendToAdminHelper(["action": "exec", "cmd": cmd]) {
                let ok = (elevated["ok"] as? Bool) ?? false
                return [
                    "ok": ok,
                    "data": [
                        "elevated": true,
                        "sessionAdmin": true,
                        "exitCode": elevated["exitCode"] ?? (ok ? 0 : 1),
                        "stdout": elevated["stdout"] ?? "",
                        "stderr": elevated["stderr"] ?? (elevated["error"] ?? "")
                    ]
                ]
            }
            return runOneShotAdmin(cmd: cmd)

        default:
            return ["ok": false, "error": "Action inconnue : \(action)"]
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private let bridge = OrbeBridge()
    private var activeDownloads: [WKDownload: URL] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.mediaTypesRequiringUserActionForPlayback = []
        let ucc = WKUserContentController()
        ucc.add(bridge, name: "orbeMac")
        ucc.addUserScript(WKUserScript(source: OrbeBridge.injectionScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = ucc

        let rect = NSRect(x: 0, y: 0, width: 1280, height: 820)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "Orbe AI"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 820, height: 560)
        window.backgroundColor = NSColor(calibratedRed: 250.0/255.0, green: 249.0/255.0, blue: 245.0/255.0, alpha: 1.0)
        window.center()

        webView = WKWebView(frame: rect, configuration: cfg)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 OrbeMac/2.6"
        bridge.webView = webView

        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        webView.load(URLRequest(url: ORBE_START_URL))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        bridge.disableAdminSessionSync()
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: "Recharger Orbe AI", action: #selector(reloadOrbe), keyEquivalent: "")
        return menu
    }

    @objc private func reloadOrbe() {
        webView?.reload()
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "Orbe AI")
        appMenu.addItem(withTitle: "Recharger Orbe AI", action: #selector(reloadOrbe), keyEquivalent: "r")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Masquer Orbe AI", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quitter Orbe AI", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Édition")
        editMenu.addItem(withTitle: "Annuler", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Rétablir", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Couper", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copier", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Coller", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Tout sélectionner", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - WKNavigationDelegate
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        if let host = url.host?.lowercased(), ORBE_ALLOWED_HOSTS.contains(host) {
            if url.path.hasPrefix("/api/downloads/") && url.path != "/api/downloads/index.html" {
                decisionHandler(.download)
                return
            }
            decisionHandler(.allow)
            return
        }
        if url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    // MARK: - WKDownloadDelegate
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dlDir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        var dest = dlDir.appendingPathComponent(suggestedFilename)
        if FileManager.default.fileExists(atPath: dest.path) {
            let base = (suggestedFilename as NSString).deletingPathExtension
            let ext = (suggestedFilename as NSString).pathExtension
            let stamp = Int(Date().timeIntervalSince1970)
            dest = dlDir.appendingPathComponent(ext.isEmpty ? "\(base)-\(stamp)" : "\(base)-\(stamp).\(ext)")
        }
        activeDownloads[download] = dest
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let dest = activeDownloads.removeValue(forKey: download) {
            NSWorkspace.shared.activateFileViewerSelecting([dest])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        activeDownloads.removeValue(forKey: download)
    }

    // MARK: - WKUIDelegate
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { resp in
            completionHandler(resp == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Orbe AI"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Orbe AI"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Annuler")
        alert.beginSheetModal(for: window) { resp in completionHandler(resp == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Annuler")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }

    @available(macOS 12.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        if ORBE_ALLOWED_HOSTS.contains(origin.host.lowercased()) {
            decisionHandler(.grant)
        } else {
            decisionHandler(.prompt)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
